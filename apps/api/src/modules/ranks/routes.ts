import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireWriter } from "../../core/auth.js";
import { getDataSource } from "../../core/datasources.js";
import { conflict, notFound } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { paginate, parseJson } from "../../db/helpers.js";
import { csvEscape } from "../keywords/service.js";
import { bucketFor, RANK_BUCKETS } from "./logic.js";
import { computeMovements, rankDistribution, rankSourcesStatus, runRankCheck, snapshotToDto, SOURCE_INFO } from "./service.js";

const running = new Set<number>();

const listQuery = z.object({
  product: z.string().optional(),
  bucket: z.string().optional(),
  q: z.string().optional(),
  sort: z.string().optional(),
  page: z.coerce.number().optional(),
  pageSize: z.coerce.number().optional(),
});

const movementQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).optional(),
  source: z.enum(["gsc", "dataforseo"]).optional(),
  device: z.enum(["desktop", "mobile", "all"]).optional(),
  threshold: z.coerce.number().min(0.1).max(50).optional(),
});

const SORTS: Record<string, string> = {
  keyword: "k.keyword",
  position: "k.current_position",
  previous: "k.previous_position",
  volume: "k.volume",
  score: "k.opportunity_score",
  checked: "k.last_rank_check_at",
};

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/ranks", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = parseWith(listQuery, request.query ?? {});
    const where = ["k.project_id = ?", "k.is_tracked = 1"];
    const params: unknown[] = [projectId];
    if (q.product) {
      where.push("k.product = ?");
      params.push(q.product);
    }
    if (q.q) {
      where.push("LOWER(k.keyword) LIKE ?");
      params.push(`%${q.q.toLowerCase()}%`);
    }
    if (q.bucket) {
      const b = RANK_BUCKETS.find((x) => x.key === q.bucket);
      if (b?.key === "not_ranking") where.push("k.position_source IS NOT NULL AND (k.current_position IS NULL OR k.current_position > 100)");
      else if (b && b.min !== null) {
        where.push("k.current_position >= ? AND k.current_position < ?");
        params.push(b.min - 0.5, (b.max as number) + 0.5);
      } else if (q.bucket === "unchecked") where.push("k.position_source IS NULL");
    }
    let order = "ORDER BY (k.current_position IS NULL), k.current_position ASC, k.keyword";
    if (q.sort) {
      const desc = q.sort.startsWith("-");
      const col = SORTS[desc ? q.sort.slice(1) : q.sort];
      if (col) order = `ORDER BY (${col} IS NULL), ${col} ${desc ? "DESC" : "ASC"}, k.keyword`;
    }
    const { page, pageSize } = paging(q as Record<string, unknown>);
    const res = await paginate<Record<string, any>>(
      db,
      "SELECT k.id, k.keyword, k.product, k.volume, k.opportunity_score, k.priority, k.current_position, k.previous_position, k.current_url, k.position_source, k.last_rank_check_at, k.gsc_position, k.gsc_clicks, k.gsc_impressions, k.recommended_url, k.target_url, c.name AS cluster_name FROM keywords k LEFT JOIN keyword_clusters c ON c.id = k.cluster_id WHERE " + where.join(" AND "),
      `SELECT COUNT(*) AS c FROM keywords k WHERE ${where.join(" AND ")}`,
      params,
      page,
      pageSize,
      order,
    );
    const items = [];
    for (const r of res.items) {
      const spark = await db.all<{ check_date: string; position: number | null }>(
        "SELECT check_date, position FROM rank_snapshots WHERE keyword_id = ? AND source = ? AND device = ? ORDER BY check_date DESC LIMIT 12",
        [r.id, r.position_source ?? "dataforseo", r.position_source === "gsc" ? "all" : "desktop"],
      );
      const change = r.current_position !== null && r.previous_position !== null ? Math.round((r.previous_position - r.current_position) * 10) / 10 : null;
      items.push({
        keywordId: r.id,
        keyword: r.keyword,
        cluster: r.cluster_name,
        product: r.product,
        volume: r.volume,
        opportunityScore: r.opportunity_score,
        priority: r.priority,
        currentPosition: r.current_position,
        previousPosition: r.previous_position,
        change,
        bucket: r.position_source ? bucketFor(r.current_position) : "unchecked",
        rankingUrl: r.current_url,
        targetUrl: r.target_url ?? r.recommended_url,
        urlMismatch: !!(r.current_url && (r.target_url ?? r.recommended_url) && !String(r.current_url).startsWith(String(r.target_url ?? r.recommended_url))),
        positionSource: r.position_source,
        positionLabel: r.position_source ? SOURCE_INFO[r.position_source as "gsc" | "dataforseo"]?.label : "Not checked yet",
        lastCheckedAt: r.last_rank_check_at,
        gsc: r.gsc_impressions !== null ? { position: r.gsc_position, clicks: r.gsc_clicks, impressions: r.gsc_impressions } : null,
        history: spark.reverse(),
      });
    }
    return { ...res, items, sources: await rankSourcesStatus(db, projectId), dataSource: await getDataSource(db, projectId, "ranks") };
  });

  app.get("/projects/:id/ranks/summary", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const m = await computeMovements(db, projectId, {});
    return {
      distribution: await rankDistribution(db, projectId),
      movements: { improved: m.gainers.length, declined: m.losers.length, new: m.new.length, lost: m.lost.length, stable: m.stable, noComparison: m.noComparison },
      topGainers: m.gainers.slice(0, 5),
      topLosers: m.losers.slice(0, 5),
      sources: await rankSourcesStatus(db, projectId),
      dataSource: await getDataSource(db, projectId, "ranks"),
      running: running.has(projectId),
    };
  });

  app.get("/projects/:id/ranks/movements", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = parseWith(movementQuery, request.query ?? {});
    const m = await computeMovements(db, projectId, q);
    return { ...m, items: undefined, criteria: { ...q, threshold: q.threshold ?? 1, comparedWith: q.days ? `latest snapshot at least ${q.days} days earlier` : "previous check" } };
  });

  app.get("/projects/:id/ranks/distribution", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    return rankDistribution(db, projectId);
  });

  app.get("/projects/:id/ranks/keywords/:keywordId/history", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const keywordId = idParam(request, "keywordId");
    const kw = await db.get<Record<string, unknown>>("SELECT id, keyword, current_position, position_source FROM keywords WHERE id = ? AND project_id = ?", [keywordId, projectId]);
    if (!kw) throw notFound("Keyword");
    const q = request.query as Record<string, string | undefined>;
    const days = Math.min(Math.max(Number(q.days ?? 180) || 180, 1), 730);
    const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const where = ["keyword_id = ?", "check_date >= ?"];
    const params: unknown[] = [keywordId, since];
    if (q.source) {
      where.push("source = ?");
      params.push(q.source);
    }
    if (q.device) {
      where.push("device = ?");
      params.push(q.device);
    }
    const rows = await db.all<any>(`SELECT * FROM rank_snapshots WHERE ${where.join(" AND ")} ORDER BY check_date ASC`, params);
    const series: Record<string, unknown[]> = {};
    for (const r of rows) (series[`${r.source}:${r.device}`] ??= []).push({ date: r.check_date, position: r.position, url: r.url });
    return { keyword: kw, days, snapshots: rows.map(snapshotToDto), series, sources: SOURCE_INFO };
  });

  app.post("/projects/:id/ranks/check", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(
      z.object({
        source: z.enum(["auto", "gsc", "dataforseo"]).optional(),
        devices: z.array(z.enum(["desktop", "mobile"])).max(2).optional(),
        keywordIds: z.array(z.number().int()).max(1000).optional(),
        maxSerpCalls: z.number().int().min(1).max(500).optional(),
      }),
      request.body ?? {},
    );
    if (running.has(projectId)) throw conflict("A rank check is already running for this project");
    running.add(projectId);
    try {
      const res = await runRankCheck(db, project, body);
      await auditFromRequest(db, request, { action: "ranks.checked", entity: "rank_snapshot", projectId, details: { ...body, result: res } });
      return res;
    } finally {
      running.delete(projectId);
    }
  });

  app.get("/projects/:id/ranks/export.csv", { preHandler: requireAuth }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const rows = await db.all<any>(
      "SELECT k.keyword, k.product, k.volume, k.current_position, k.previous_position, k.current_url, k.position_source, k.last_rank_check_at, k.gsc_position, k.gsc_clicks, k.gsc_impressions FROM keywords k WHERE k.project_id = ? AND k.is_tracked = 1 ORDER BY (k.current_position IS NULL), k.current_position, k.keyword",
      [projectId],
    );
    const header = ["Keyword", "Product", "Volume (PK)", "Current position", "Previous position", "Change", "Bucket", "Ranking URL", "Position source", "Last checked", "GSC avg position", "GSC clicks (28d)", "GSC impressions (28d)"];
    const lines = rows.map((r) =>
      [
        r.keyword,
        r.product,
        r.volume ?? "unavailable",
        r.current_position ?? (r.position_source ? "not in top 100" : "not checked"),
        r.previous_position ?? "",
        r.current_position !== null && r.previous_position !== null ? Math.round((r.previous_position - r.current_position) * 10) / 10 : "",
        r.position_source ? RANK_BUCKETS.find((b) => b.key === bucketFor(r.current_position))?.label : "Not checked",
        r.current_url ?? "",
        r.position_source ? SOURCE_INFO[r.position_source as "gsc" | "dataforseo"]?.label : "",
        r.last_rank_check_at ?? "",
        r.gsc_position ?? "",
        r.gsc_clicks ?? "",
        r.gsc_impressions ?? "",
      ]
        .map(csvEscape)
        .join(","),
    );
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="rank-tracker-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send("﻿" + [header.map(csvEscape).join(","), ...lines].join("\r\n"));
  });

  // SERP features seen across the latest DataForSEO checks.
  app.get("/projects/:id/ranks/serp-features", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const rows = await db.all<{ serp_features: string }>(
      `SELECT s.serp_features FROM rank_snapshots s WHERE s.project_id = ? AND s.source = 'dataforseo'
         AND s.check_date = (SELECT MAX(s2.check_date) FROM rank_snapshots s2 WHERE s2.keyword_id = s.keyword_id AND s2.source = 'dataforseo')`,
      [projectId],
    );
    const counts = new Map<string, number>();
    for (const r of rows) for (const f of parseJson<string[]>(r.serp_features, [])) counts.set(f, (counts.get(f) ?? 0) + 1);
    return { keywordsChecked: rows.length, features: [...counts.entries()].map(([feature, count]) => ({ feature, count })).sort((a, b) => b.count - a.count) };
  });
};

export default routes;
