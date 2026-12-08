import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireManager, requireWriter } from "../../core/auth.js";
import { getDataSource } from "../../core/datasources.js";
import { badRequest, conflict, notFound } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { nowIso, orderClause, paginate } from "../../db/helpers.js";
import { isConfigured } from "../../integrations/store.js";
import { addKeywords, csvEscape } from "../keywords/service.js";
import { rootDomain } from "../ranks/logic.js";
import { GAP_LABELS } from "./logic.js";
import { comparison, competitorToDto, discoverCompetitors, refreshCompetitorRecommendations, refreshCompetitors, TYPE_LABELS, type CompetitorRow } from "./service.js";

const TYPES = ["commercial", "organic", "both"] as const;
const domainSchema = z
  .string()
  .trim()
  .min(3)
  .max(253)
  .transform((d) => rootDomain(d))
  .refine((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d), "Enter a domain such as example.com");

const createBody = z.object({ domain: domainSchema, name: z.string().trim().min(1).max(120), type: z.enum(TYPES).default("commercial"), notes: z.string().max(4000).nullable().optional(), verified: z.boolean().optional() });
const patchBody = z.object({
  domain: domainSchema.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  type: z.enum(TYPES).optional(),
  notes: z.string().max(4000).nullable().optional(),
  isActive: z.boolean().optional(),
  verified: z.boolean().optional(),
});

let refreshing = new Set<number>();

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/competitors", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = request.query as Record<string, string | undefined>;
    const where = ["project_id = ?"];
    const params: unknown[] = [projectId];
    if (q.active !== "all") where.push("is_active = 1");
    if (q.type) {
      where.push("type = ?");
      params.push(q.type);
    }
    const rows = await db.all<CompetitorRow>(`SELECT * FROM competitors WHERE ${where.join(" AND ")} ORDER BY verified DESC, name`, params);
    const counts = await db.all<{ competitor_id: number; total: number; missing: number; weaker: number; stronger: number }>(
      `SELECT competitor_id, COUNT(*) AS total, SUM(CASE WHEN gap_type = 'missing' THEN 1 ELSE 0 END) AS missing,
         SUM(CASE WHEN gap_type = 'weaker' THEN 1 ELSE 0 END) AS weaker, SUM(CASE WHEN gap_type = 'stronger' THEN 1 ELSE 0 END) AS stronger
       FROM competitor_keywords WHERE project_id = ? GROUP BY competitor_id`,
      [projectId],
    );
    const cMap = new Map(counts.map((c) => [c.competitor_id, c]));
    return {
      items: rows.map((r) => {
        const c = cMap.get(r.id);
        return competitorToDto(r, { keywords: c ? { ranked: Number(c.total), missing: Number(c.missing), weaker: Number(c.weaker), stronger: Number(c.stronger) } : null });
      }),
      types: TYPE_LABELS,
      dataforseoConfigured: await isConfigured(db, projectId, "dataforseo"),
      dataSource: await getDataSource(db, projectId, "competitors"),
      refreshing: refreshing.has(projectId),
    };
  });

  app.post("/projects/:id/competitors", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const body = parseWith(createBody, request.body);
    if (await db.get("SELECT id FROM competitors WHERE project_id = ? AND domain = ?", [projectId, body.domain])) throw conflict(`${body.domain} is already tracked`);
    const now = nowIso();
    const res = await db.run(
      "INSERT INTO competitors (project_id, domain, name, type, notes, metrics, metrics_source, is_active, created_at, verified, verified_at, verified_by) VALUES (?, ?, ?, ?, ?, '{}', NULL, 1, ?, ?, ?, ?)",
      [projectId, body.domain, body.name, body.type, body.notes ?? null, now, body.verified ? 1 : 0, body.verified ? now : null, body.verified ? request.user?.id ?? null : null],
    );
    await auditFromRequest(db, request, { action: "competitor.created", entity: "competitor", entityId: res.lastId ?? undefined, projectId, details: body });
    await refreshCompetitorRecommendations(db, projectId);
    return reply.status(201).send(competitorToDto((await db.get<CompetitorRow>("SELECT * FROM competitors WHERE id = ?", [res.lastId]))!));
  });

  app.get("/projects/:id/competitors/comparison", { preHandler: requireAuth }, async (request) => {
    const project = await loadProject(db, idParam(request));
    return comparison(db, project);
  });

  app.get("/projects/:id/competitors/discover", { preHandler: requireAuth }, async (request) => {
    const project = await loadProject(db, idParam(request));
    const q = parseWith(z.object({ topN: z.coerce.number().int().min(3).max(100).optional(), minOverlap: z.coerce.number().int().min(1).max(50).optional(), includePlatforms: z.enum(["true", "false"]).optional() }), request.query ?? {});
    return discoverCompetitors(db, project, { topN: q.topN, minOverlap: q.minOverlap, includePlatforms: q.includePlatforms === "true" });
  });

  app.post("/projects/:id/competitors/refresh", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(
      z.object({ competitorIds: z.array(z.number().int()).optional(), includeUnverified: z.boolean().optional(), includeOwnDomain: z.boolean().optional(), rankedLimit: z.number().int().min(10).max(1000).optional() }),
      request.body ?? {},
    );
    if (refreshing.has(projectId)) throw conflict("A competitor refresh is already running");
    refreshing.add(projectId);
    try {
      const res = await refreshCompetitors(db, project, body);
      await auditFromRequest(db, request, { action: "competitors.refreshed", entity: "competitor", projectId, details: { ...body, analysed: (res.analysed as unknown[]).length } });
      return res;
    } finally {
      refreshing.delete(projectId);
    }
  });

  app.get("/projects/:id/competitors/gaps", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = parseWith(
      z.object({
        competitorId: z.coerce.number().int().optional(),
        gapType: z.string().optional(),
        minVolume: z.coerce.number().int().min(0).optional(),
        q: z.string().optional(),
        sort: z.string().optional(),
        page: z.coerce.number().optional(),
        pageSize: z.coerce.number().optional(),
      }),
      request.query ?? {},
    );
    const where = ["ck.project_id = ?"];
    const params: unknown[] = [projectId];
    if (q.competitorId) {
      where.push("ck.competitor_id = ?");
      params.push(q.competitorId);
    }
    const types = (q.gapType ?? "missing,weaker").split(",").filter((t) => t in GAP_LABELS);
    if (q.gapType !== "all" && types.length) {
      where.push(`ck.gap_type IN (${types.map(() => "?").join(",")})`);
      params.push(...types);
    }
    if (q.minVolume !== undefined) {
      where.push("ck.volume >= ?");
      params.push(q.minVolume);
    }
    if (q.q) {
      where.push("LOWER(ck.keyword) LIKE ?");
      params.push(`%${q.q.toLowerCase()}%`);
    }
    const { page, pageSize } = paging(q as Record<string, unknown>);
    const order = orderClause(q.sort, ["volume", "position", "our_position", "keyword"], "(ck.volume IS NULL), ck.volume DESC, ck.position ASC");
    const res = await paginate<Record<string, any>>(
      db,
      `SELECT ck.*, c.name AS competitor_name, c.domain AS competitor_domain, (SELECT id FROM keywords k WHERE k.project_id = ck.project_id AND LOWER(k.keyword) = LOWER(ck.keyword)) AS keyword_id FROM competitor_keywords ck JOIN competitors c ON c.id = ck.competitor_id WHERE ${where.join(" AND ")}`,
      `SELECT COUNT(*) AS c FROM competitor_keywords ck WHERE ${where.join(" AND ")}`,
      params,
      page,
      pageSize,
      order.replace("ORDER BY volume", "ORDER BY ck.volume").replace("ORDER BY position", "ORDER BY ck.position").replace("ORDER BY our_position", "ORDER BY ck.our_position").replace("ORDER BY keyword", "ORDER BY ck.keyword"),
    );
    return {
      ...res,
      items: res.items.map((r) => ({
        id: r.id,
        keyword: r.keyword,
        competitorId: r.competitor_id,
        competitor: r.competitor_name,
        competitorDomain: r.competitor_domain,
        competitorPosition: r.position,
        competitorUrl: r.url,
        volume: r.volume,
        volumeSource: r.volume !== null ? "dataforseo" : null,
        ourPosition: r.our_position,
        ourUrl: r.our_url,
        gapType: r.gap_type,
        gapLabel: r.gap_type ? GAP_LABELS[r.gap_type as keyof typeof GAP_LABELS] : null,
        inKeywordList: r.keyword_id !== null,
        keywordId: r.keyword_id,
        checkedAt: r.checked_at,
      })),
      gapTypes: GAP_LABELS,
    };
  });

  app.get("/projects/:id/competitors/gaps/export.csv", { preHandler: requireAuth }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const rows = await db.all<any>(
      "SELECT ck.keyword, c.name, c.domain, ck.position, ck.url, ck.volume, ck.our_position, ck.our_url, ck.gap_type, ck.checked_at FROM competitor_keywords ck JOIN competitors c ON c.id = ck.competitor_id WHERE ck.project_id = ? AND ck.gap_type IN ('missing','weaker') ORDER BY (ck.volume IS NULL), ck.volume DESC",
      [projectId],
    );
    const header = ["Keyword", "Competitor", "Domain", "Competitor position", "Competitor URL", "Volume (PK, DataForSEO)", "Our position", "Our URL", "Gap", "Checked"];
    const lines = rows.map((r) => [r.keyword, r.name, r.domain, r.position, r.url, r.volume ?? "unavailable", r.our_position ?? "not ranking", r.our_url, GAP_LABELS[r.gap_type as keyof typeof GAP_LABELS] ?? r.gap_type, r.checked_at].map(csvEscape).join(","));
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="keyword-gaps-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send("﻿" + [header.join(","), ...lines].join("\r\n"));
  });

  app.post("/projects/:id/competitors/gaps/add-keywords", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(z.object({ gapIds: z.array(z.number().int()).min(1).max(500), track: z.boolean().optional() }), request.body);
    const rows = await db.all<{ keyword: string; volume: number | null }>(`SELECT keyword, volume FROM competitor_keywords WHERE project_id = ? AND id IN (${body.gapIds.map(() => "?").join(",")})`, [projectId, ...body.gapIds]);
    if (!rows.length) throw badRequest("No matching gap keywords");
    const res = await addKeywords(db, project, rows.map((r) => ({ keyword: r.keyword, source: "competitor_gap", volume: r.volume, volumeSource: r.volume !== null ? "dataforseo" : null, isTracked: body.track ?? false })));
    await auditFromRequest(db, request, { action: "keywords.added_from_gaps", entity: "keyword", projectId, details: { gapIds: body.gapIds, created: res.created.length } });
    return { added: res.created.length, existing: res.existing };
  });

  app.get("/projects/:id/competitors/:competitorId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const competitorId = idParam(request, "competitorId");
    const row = await db.get<CompetitorRow>("SELECT * FROM competitors WHERE id = ? AND project_id = ?", [competitorId, projectId]);
    if (!row) throw notFound("Competitor");
    const history = await db.all<{ metrics: string; checked_at: string }>("SELECT metrics, checked_at FROM domain_snapshots WHERE competitor_id = ? ORDER BY checked_at DESC LIMIT 24", [competitorId]);
    return competitorToDto(row, { history: history.map((h) => ({ checkedAt: h.checked_at, metrics: JSON.parse(h.metrics) })) });
  });

  app.get("/projects/:id/competitors/:competitorId/keywords", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const competitorId = idParam(request, "competitorId");
    const q = request.query as Record<string, unknown>;
    const { page, pageSize } = paging(q);
    const res = await paginate<Record<string, unknown>>(
      db,
      "SELECT * FROM competitor_keywords WHERE project_id = ? AND competitor_id = ?",
      "SELECT COUNT(*) AS c FROM competitor_keywords WHERE project_id = ? AND competitor_id = ?",
      [projectId, competitorId],
      page,
      pageSize,
      orderClause(typeof q.sort === "string" ? q.sort : undefined, ["volume", "position", "our_position", "keyword"], "(volume IS NULL), volume DESC, position ASC"),
    );
    return { ...res, items: res.items.map((r) => ({ ...r, gapLabel: r.gap_type ? GAP_LABELS[r.gap_type as keyof typeof GAP_LABELS] : null })) };
  });

  app.patch("/projects/:id/competitors/:competitorId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const competitorId = idParam(request, "competitorId");
    const row = await db.get<CompetitorRow>("SELECT * FROM competitors WHERE id = ? AND project_id = ?", [competitorId, projectId]);
    if (!row) throw notFound("Competitor");
    const body = parseWith(patchBody, request.body ?? {});
    const data: Record<string, unknown> = {};
    if (body.domain !== undefined && body.domain !== row.domain) {
      if (await db.get("SELECT id FROM competitors WHERE project_id = ? AND domain = ? AND id <> ?", [projectId, body.domain, competitorId])) throw conflict(`${body.domain} is already tracked`);
      // Metrics belonged to the old domain.
      Object.assign(data, { domain: body.domain, metrics: "{}", metrics_source: null, last_analyzed_at: null });
      await db.run("DELETE FROM competitor_keywords WHERE competitor_id = ?", [competitorId]);
    }
    if (body.name !== undefined) data.name = body.name;
    if (body.type !== undefined) data.type = body.type;
    if (body.notes !== undefined) data.notes = body.notes;
    if (body.isActive !== undefined) data.is_active = body.isActive ? 1 : 0;
    if (body.verified !== undefined) Object.assign(data, { verified: body.verified ? 1 : 0, verified_at: body.verified ? nowIso() : null, verified_by: body.verified ? request.user?.id ?? null : null });
    const keys = Object.keys(data);
    if (keys.length) await db.run(`UPDATE competitors SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...keys.map((k) => data[k]), competitorId]);
    await auditFromRequest(db, request, { action: body.verified !== undefined ? "competitor.verification_changed" : "competitor.updated", entity: "competitor", entityId: competitorId, projectId, details: body });
    await refreshCompetitorRecommendations(db, projectId);
    return competitorToDto((await db.get<CompetitorRow>("SELECT * FROM competitors WHERE id = ?", [competitorId]))!);
  });

  app.delete("/projects/:id/competitors/:competitorId", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const competitorId = idParam(request, "competitorId");
    const row = await db.get<CompetitorRow>("SELECT * FROM competitors WHERE id = ? AND project_id = ?", [competitorId, projectId]);
    if (!row) throw notFound("Competitor");
    await db.run("DELETE FROM competitor_keywords WHERE competitor_id = ?", [competitorId]);
    await db.run("DELETE FROM competitors WHERE id = ?", [competitorId]);
    await auditFromRequest(db, request, { action: "competitor.deleted", entity: "competitor", entityId: competitorId, projectId, details: { domain: row.domain } });
    await refreshCompetitorRecommendations(db, projectId);
    return { ok: true };
  });
};

export default routes;
