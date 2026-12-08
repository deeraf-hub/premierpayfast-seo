import ExcelJS from "exceljs";
import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireWriter } from "../../core/auth.js";
import { getDataSource } from "../../core/datasources.js";
import { badRequest, conflict, notFound } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import type { Db } from "../../db/index.js";
import { nowIso, orderClause, paginate } from "../../db/helpers.js";
import { isConfigured } from "../../integrations/store.js";
import { CLUSTER_RULES, parseKeywordList } from "./scoring.js";
import {
  addKeywords,
  autoCluster,
  csvEscape,
  discoverKeywords,
  enrichKeywords,
  EXPORT_COLUMNS,
  getKeyword,
  gscQueryWindow,
  importGscQueries,
  KEYWORD_SELECT,
  keywordToDto,
  productUrl,
  refreshKeywordRecommendations,
  rescoreKeywords,
  SCORING_METHOD,
  SOURCE_LABELS,
  type KeywordRow,
} from "./service.js";

const scoredProjects = new Set<number>();
const PRODUCTS = ["onecheckout","paypos", "paylink", "1bill", "raastpay"] as const;
const INTENTS = ["informational", "commercial", "transactional", "navigational"] as const;

const listQuery = z.object({
  clusterId: z.string().optional(),
  product: z.string().optional(),
  intent: z.string().optional(),
  tracked: z.enum(["true", "false"]).optional(),
  branded: z.enum(["true", "false"]).optional(),
  source: z.string().optional(),
  hasVolume: z.enum(["true", "false"]).optional(),
  priority: z.string().optional(),
  q: z.string().optional(),
  sort: z.string().optional(),
  page: z.coerce.number().optional(),
  pageSize: z.coerce.number().optional(),
});

const keywordBody = z.object({
  keyword: z.string().trim().min(1).max(200),
  intent: z.enum(INTENTS).nullable().optional(),
  clusterId: z.number().int().nullable().optional(),
  product: z.enum(PRODUCTS).nullable().optional(),
  targetUrl: z.string().url().nullable().optional(),
  businessRelevance: z.number().int().min(1).max(5).nullable().optional(),
  isTracked: z.boolean().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

const patchBody = keywordBody.partial().extend({ isBranded: z.boolean().optional() });

const bulkBody = z.object({
  text: z.string().max(200000).optional(),
  keywords: z.array(z.string()).max(5000).optional(),
  clusterId: z.number().int().nullable().optional(),
  product: z.enum(PRODUCTS).nullable().optional(),
  businessRelevance: z.number().int().min(1).max(5).nullable().optional(),
  isTracked: z.boolean().optional(),
  autoCluster: z.boolean().optional(),
});

const bulkUpdateBody = z.object({
  ids: z.array(z.number().int()).min(1).max(5000),
  isTracked: z.boolean().optional(),
  clusterId: z.number().int().nullable().optional(),
  product: z.enum(PRODUCTS).nullable().optional(),
  businessRelevance: z.number().int().min(1).max(5).nullable().optional(),
  delete: z.boolean().optional(),
});

const clusterBody = z.object({
  name: z.string().trim().min(1).max(120),
  product: z.enum(PRODUCTS).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
});

function buildFilters(projectId: number, q: z.infer<typeof listQuery>) {
  const where: string[] = ["k.project_id = ?"];
  const params: unknown[] = [projectId];
  if (q.clusterId === "none") where.push("k.cluster_id IS NULL");
  else if (q.clusterId) {
    where.push("k.cluster_id = ?");
    params.push(Number(q.clusterId));
  }
  if (q.product === "none") where.push("k.product IS NULL");
  else if (q.product) {
    where.push("k.product = ?");
    params.push(q.product);
  }
  if (q.intent === "none") where.push("k.intent IS NULL");
  else if (q.intent) {
    where.push("k.intent = ?");
    params.push(q.intent);
  }
  if (q.tracked) where.push(`k.is_tracked = ${q.tracked === "true" ? 1 : 0}`);
  if (q.branded) where.push(`k.is_branded = ${q.branded === "true" ? 1 : 0}`);
  if (q.source) {
    where.push("k.source = ?");
    params.push(q.source);
  }
  if (q.hasVolume) where.push(q.hasVolume === "true" ? "k.volume IS NOT NULL" : "k.volume IS NULL");
  if (q.priority) {
    where.push("k.priority = ?");
    params.push(q.priority);
  }
  if (q.q) {
    where.push("LOWER(k.keyword) LIKE ?");
    params.push(`%${q.q.toLowerCase()}%`);
  }
  return { where: where.join(" AND "), params };
}

const SORTABLE = ["keyword", "volume", "difficulty", "cpc", "opportunity_score", "current_position", "previous_position", "gsc_impressions", "gsc_clicks", "business_relevance", "created_at", "updated_at"];

function sortClause(sort?: string) {
  // NULLs last for numeric sorts so "unavailable" never outranks real data.
  if (!sort) return "ORDER BY (k.opportunity_score IS NULL), k.opportunity_score DESC, k.keyword ASC";
  const desc = sort.startsWith("-");
  const col = desc ? sort.slice(1) : sort;
  if (!SORTABLE.includes(col)) return orderClause(undefined, [], "k.keyword ASC");
  return `ORDER BY (k.${col} IS NULL), k.${col} ${desc ? "DESC" : "ASC"}, k.keyword ASC`;
}

async function summary(db: Db, projectId: number) {
  const r = await db.get<Record<string, number | null>>(
    `SELECT COUNT(*) AS total,
       SUM(CASE WHEN is_tracked = 1 THEN 1 ELSE 0 END) AS tracked,
       SUM(CASE WHEN volume IS NOT NULL THEN 1 ELSE 0 END) AS with_volume,
       SUM(CASE WHEN difficulty IS NOT NULL THEN 1 ELSE 0 END) AS with_difficulty,
       SUM(CASE WHEN current_position IS NOT NULL AND current_position <= 10 THEN 1 ELSE 0 END) AS top10,
       SUM(CASE WHEN current_position IS NOT NULL AND current_position <= 3 THEN 1 ELSE 0 END) AS top3,
       SUM(CASE WHEN priority = 'high' THEN 1 ELSE 0 END) AS high_priority,
       SUM(CASE WHEN cluster_id IS NULL THEN 1 ELSE 0 END) AS unclustered,
       SUM(CASE WHEN volume IS NOT NULL THEN volume ELSE 0 END) AS total_volume
     FROM keywords WHERE project_id = ?`,
    [projectId],
  );
  const bySource = await db.all<{ source: string; c: number }>("SELECT source, COUNT(*) AS c FROM keywords WHERE project_id = ? GROUP BY source", [projectId]);
  const byProduct = await db.all<{ product: string | null; c: number }>("SELECT product, COUNT(*) AS c FROM keywords WHERE project_id = ? GROUP BY product", [projectId]);
  const byIntent = await db.all<{ intent: string | null; c: number }>("SELECT intent, COUNT(*) AS c FROM keywords WHERE project_id = ? GROUP BY intent", [projectId]);
  const total = Number(r?.total ?? 0);
  const withVolume = Number(r?.with_volume ?? 0);
  return {
    total,
    tracked: Number(r?.tracked ?? 0),
    withVolume,
    withDifficulty: Number(r?.with_difficulty ?? 0),
    top3: Number(r?.top3 ?? 0),
    top10: Number(r?.top10 ?? 0),
    highPriority: Number(r?.high_priority ?? 0),
    unclustered: Number(r?.unclustered ?? 0),
    totalVolume: withVolume ? Number(r?.total_volume ?? 0) : null,
    totalVolumeNote: withVolume < total ? `Sum covers ${withVolume} of ${total} keywords; the rest have no volume data.` : null,
    bySource: bySource.map((s) => ({ source: s.source, label: SOURCE_LABELS[s.source] ?? s.source, count: Number(s.c) })),
    byProduct: byProduct.map((s) => ({ product: s.product, count: Number(s.c) })),
    byIntent: byIntent.map((s) => ({ intent: s.intent, count: Number(s.c) })),
  };
}

async function exportRows(db: Db, projectId: number, q: z.infer<typeof listQuery>) {
  const f = buildFilters(projectId, q);
  const rows = await db.all<KeywordRow>(`${KEYWORD_SELECT} WHERE ${f.where} ${sortClause(q.sort)} LIMIT 20000`, f.params);
  return rows.map(keywordToDto);
}

const routes: RouteModule = async (app, { db }) => {
  app.get("/keywords/scoring", { preHandler: requireAuth }, async () => ({ method: SCORING_METHOD, clusterRules: CLUSTER_RULES.map((r) => ({ cluster: r.cluster, product: r.product, pattern: r.pattern.source })), sources: SOURCE_LABELS }));

  // ---------------------------------------------------------------- list & summary
  app.get("/projects/:id/keywords", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    // Seeded or imported rows may never have been scored; score once per process.
    if (!scoredProjects.has(projectId)) {
      scoredProjects.add(projectId);
      await rescoreKeywords(db, projectId);
    }
    const q = parseWith(listQuery, request.query ?? {});
    const f = buildFilters(projectId, q);
    const { page, pageSize } = paging(q as Record<string, unknown>);
    const res = await paginate<KeywordRow>(db, `${KEYWORD_SELECT} WHERE ${f.where}`, `SELECT COUNT(*) AS c FROM keywords k WHERE ${f.where}`, f.params, page, pageSize, sortClause(q.sort));
    return {
      ...res,
      items: res.items.map(keywordToDto),
      dataSource: await getDataSource(db, projectId, "keywords"),
      integrations: { dataforseo: await isConfigured(db, projectId, "dataforseo"), gscData: !!(await gscQueryWindow(db, projectId)) },
      scoringMethod: SCORING_METHOD.formula,
    };
  });

  app.get("/projects/:id/keywords/summary", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    return { ...(await summary(db, projectId)), dataSource: await getDataSource(db, projectId, "keywords") };
  });

  // ---------------------------------------------------------------- exports
  app.get("/projects/:id/keywords/export.csv", { preHandler: requireAuth }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const items = await exportRows(db, projectId, parseWith(listQuery, request.query ?? {}));
    const csv = [EXPORT_COLUMNS.map((c) => csvEscape(c.header)).join(","), ...items.map((d) => EXPORT_COLUMNS.map((c) => csvEscape(c.get(d))).join(","))].join("\r\n");
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="keywords-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send("﻿" + csv);
  });

  app.get("/projects/:id/keywords/export.xlsx", { preHandler: requireAuth }, async (request, reply) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const items = await exportRows(db, projectId, parseWith(listQuery, request.query ?? {}));
    const wb = new ExcelJS.Workbook();
    wb.creator = "Premier PayFast SEO Intelligence";
    wb.created = new Date();
    const ws = wb.addWorksheet("Keywords", { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = EXPORT_COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.key === "keyword" ? 42 : c.key.endsWith("Url") ? 40 : 16 }));
    ws.getRow(1).font = { bold: true };
    for (const d of items) ws.addRow(Object.fromEntries(EXPORT_COLUMNS.map((c) => [c.key, c.get(d)])));
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: EXPORT_COLUMNS.length } };
    const about = wb.addWorksheet("About");
    about.addRows([
      ["Project", project.name],
      ["Exported", new Date().toISOString()],
      ["Location", "Pakistan (DataForSEO location 2586), language en"],
      ["Data honesty", "'unavailable' means no data source has provided the value. Nothing is estimated or filled in."],
      ["Positions", "GSC positions are impression-weighted averages; DataForSEO positions are live SERP ranks."],
      ["Opportunity score", SCORING_METHOD.formula],
      ["Priority", SCORING_METHOD.priority],
    ]);
    about.getColumn(1).width = 20;
    about.getColumn(2).width = 120;
    const buf = await wb.xlsx.writeBuffer();
    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", `attachment; filename="keywords-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    return reply.send(Buffer.from(buf as ArrayBuffer));
  });

  // ---------------------------------------------------------------- clusters
  app.get("/projects/:id/keywords/clusters", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const rows = await db.all<Record<string, unknown>>(
      `SELECT c.id, c.name, c.product, c.description, c.created_at,
         COUNT(k.id) AS keywords, SUM(CASE WHEN k.is_tracked = 1 THEN 1 ELSE 0 END) AS tracked,
         SUM(CASE WHEN k.volume IS NOT NULL THEN 1 ELSE 0 END) AS with_volume,
         SUM(CASE WHEN k.volume IS NOT NULL THEN k.volume ELSE 0 END) AS volume,
         AVG(k.opportunity_score) AS avg_score, AVG(k.current_position) AS avg_position
       FROM keyword_clusters c LEFT JOIN keywords k ON k.cluster_id = c.id
       WHERE c.project_id = ? GROUP BY c.id, c.name, c.product, c.description, c.created_at ORDER BY c.name`,
      [projectId],
    );
    const unclustered = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM keywords WHERE project_id = ? AND cluster_id IS NULL", [projectId]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        product: r.product,
        description: r.description,
        createdAt: r.created_at,
        keywords: Number(r.keywords ?? 0),
        tracked: Number(r.tracked ?? 0),
        withVolume: Number(r.with_volume ?? 0),
        totalVolume: Number(r.with_volume ?? 0) ? Number(r.volume ?? 0) : null,
        avgOpportunityScore: r.avg_score === null ? null : Math.round(Number(r.avg_score) * 10) / 10,
        avgPosition: r.avg_position === null ? null : Math.round(Number(r.avg_position) * 10) / 10,
      })),
      unclustered: Number(unclustered?.c ?? 0),
    };
  });

  app.post("/projects/:id/keywords/clusters", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const body = parseWith(clusterBody, request.body);
    const dup = await db.get("SELECT id FROM keyword_clusters WHERE project_id = ? AND LOWER(name) = LOWER(?)", [projectId, body.name]);
    if (dup) throw conflict("A cluster with this name already exists");
    const res = await db.run("INSERT INTO keyword_clusters (project_id, name, product, description, created_at) VALUES (?, ?, ?, ?, ?)", [projectId, body.name, body.product ?? null, body.description ?? null, nowIso()]);
    await auditFromRequest(db, request, { action: "keyword_cluster.created", entity: "keyword_cluster", entityId: res.lastId ?? undefined, projectId, details: body });
    return reply.status(201).send(await db.get("SELECT * FROM keyword_clusters WHERE id = ?", [res.lastId]));
  });

  app.patch("/projects/:id/keywords/clusters/:clusterId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const clusterId = idParam(request, "clusterId");
    const body = parseWith(clusterBody.partial(), request.body ?? {});
    const row = await db.get("SELECT id FROM keyword_clusters WHERE id = ? AND project_id = ?", [clusterId, projectId]);
    if (!row) throw notFound("Cluster");
    if (body.name) {
      const dup = await db.get("SELECT id FROM keyword_clusters WHERE project_id = ? AND LOWER(name) = LOWER(?) AND id <> ?", [projectId, body.name, clusterId]);
      if (dup) throw conflict("A cluster with this name already exists");
    }
    const data: Record<string, unknown> = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.product !== undefined) data.product = body.product;
    if (body.description !== undefined) data.description = body.description;
    const keys = Object.keys(data);
    if (keys.length) await db.run(`UPDATE keyword_clusters SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...keys.map((k) => data[k]), clusterId]);
    await auditFromRequest(db, request, { action: "keyword_cluster.updated", entity: "keyword_cluster", entityId: clusterId, projectId, details: body });
    return db.get("SELECT * FROM keyword_clusters WHERE id = ?", [clusterId]);
  });

  app.delete("/projects/:id/keywords/clusters/:clusterId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const clusterId = idParam(request, "clusterId");
    const row = await db.get("SELECT id FROM keyword_clusters WHERE id = ? AND project_id = ?", [clusterId, projectId]);
    if (!row) throw notFound("Cluster");
    const moved = await db.run("UPDATE keywords SET cluster_id = NULL WHERE cluster_id = ? AND project_id = ?", [clusterId, projectId]);
    await db.run("DELETE FROM keyword_clusters WHERE id = ?", [clusterId]);
    await auditFromRequest(db, request, { action: "keyword_cluster.deleted", entity: "keyword_cluster", entityId: clusterId, projectId, details: { keywordsUnassigned: moved.changes } });
    return { ok: true, keywordsUnassigned: moved.changes };
  });

  app.post("/projects/:id/keywords/auto-cluster", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(z.object({ onlyUnclustered: z.boolean().optional(), useAi: z.boolean().optional(), ids: z.array(z.number().int()).optional() }), request.body ?? {});
    const res = await autoCluster(db, project, body);
    await auditFromRequest(db, request, { action: "keywords.auto_clustered", entity: "keyword", projectId, details: { ...body, assigned: res.assigned, ai: res.ai } });
    return res;
  });

  // ---------------------------------------------------------------- data operations
  app.post("/projects/:id/keywords/enrich", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(z.object({ ids: z.array(z.number().int()).optional(), limit: z.number().int().min(1).max(700).optional(), onlyMissing: z.boolean().optional() }), request.body ?? {});
    const res = await enrichKeywords(db, project, body);
    await auditFromRequest(db, request, { action: "keywords.enriched", entity: "keyword", projectId, details: { requested: res.requested, updated: res.updated } });
    await refreshKeywordRecommendations(db, projectId);
    return res;
  });

  app.post("/projects/:id/keywords/discover", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(
      z.object({
        seeds: z.array(z.string().trim().min(1)).max(200).optional(),
        method: z.enum(["suggestions", "ideas"]).optional(),
        limitPerSeed: z.number().int().min(1).max(1000).optional(),
        maxNew: z.number().int().min(1).max(500).optional(),
        minVolume: z.number().int().min(0).optional(),
      }),
      request.body ?? {},
    );
    const res = await discoverKeywords(db, project, body);
    await auditFromRequest(db, request, { action: "keywords.discovered", entity: "keyword", projectId, details: { ...body, added: res.added } });
    return res;
  });

  app.post("/projects/:id/keywords/import-gsc", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(z.object({ days: z.number().int().min(1).max(480).optional(), minImpressions: z.number().int().min(0).optional(), maxNew: z.number().int().min(0).max(1000).optional() }), request.body ?? {});
    const res = await importGscQueries(db, project, body);
    await auditFromRequest(db, request, { action: "keywords.gsc_imported", entity: "keyword", projectId, details: { ...body, added: res.added } });
    await refreshKeywordRecommendations(db, projectId);
    return res;
  });

  app.post("/projects/:id/keywords/rescore", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const changed = await rescoreKeywords(db, projectId);
    const recommendations = await refreshKeywordRecommendations(db, projectId);
    await auditFromRequest(db, request, { action: "keywords.rescored", entity: "keyword", projectId, details: { changed } });
    return { changed, recommendations, method: SCORING_METHOD };
  });

  // ---------------------------------------------------------------- CRUD
  app.post("/projects/:id/keywords", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(keywordBody, request.body);
    const res = await addKeywords(db, project, [{ ...body, source: "manual" }]);
    if (!res.created.length) throw conflict(`"${body.keyword}" is already in the keyword list`);
    await auditFromRequest(db, request, { action: "keyword.created", entity: "keyword", entityId: res.created[0], projectId, details: body });
    return reply.status(201).send(keywordToDto((await getKeyword(db, projectId, res.created[0]))!));
  });

  app.post("/projects/:id/keywords/bulk", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(bulkBody, request.body);
    const list = [...(body.keywords ?? []).flatMap((k) => parseKeywordList(k)), ...(body.text ? parseKeywordList(body.text) : [])];
    if (!list.length) throw badRequest("No keywords found. Paste one keyword per line (commas and tabs also work).");
    const res = await addKeywords(
      db,
      project,
      [...new Map(list.map((k) => [k.toLowerCase(), k])).values()].map((keyword) => ({
        keyword,
        clusterId: body.clusterId ?? null,
        product: body.product ?? null,
        businessRelevance: body.businessRelevance ?? null,
        isTracked: body.isTracked ?? false,
        source: "bulk",
        autoCluster: body.autoCluster ?? true,
      })),
    );
    await auditFromRequest(db, request, { action: "keywords.bulk_added", entity: "keyword", projectId, details: { submitted: list.length, created: res.created.length } });
    return reply.status(201).send({ submitted: list.length, created: res.created.length, existing: res.existing, ids: res.created });
  });

  app.post("/projects/:id/keywords/bulk-update", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(bulkUpdateBody, request.body);
    const inList = body.ids.map(() => "?").join(",");
    if (body.delete) {
      const res = await db.run(`DELETE FROM keywords WHERE project_id = ? AND id IN (${inList})`, [projectId, ...body.ids]);
      await db.run(`DELETE FROM rank_snapshots WHERE project_id = ? AND keyword_id IN (${inList})`, [projectId, ...body.ids]);
      await auditFromRequest(db, request, { action: "keywords.bulk_deleted", entity: "keyword", projectId, details: { ids: body.ids, deleted: res.changes } });
      return { deleted: res.changes };
    }
    const data: Record<string, unknown> = { updated_at: nowIso() };
    if (body.isTracked !== undefined) data.is_tracked = body.isTracked ? 1 : 0;
    if (body.clusterId !== undefined) {
      if (body.clusterId !== null && !(await db.get("SELECT id FROM keyword_clusters WHERE id = ? AND project_id = ?", [body.clusterId, projectId]))) throw notFound("Cluster");
      data.cluster_id = body.clusterId;
    }
    if (body.product !== undefined) {
      data.product = body.product;
      data.recommended_url = productUrl(project, body.product);
    }
    if (body.businessRelevance !== undefined) data.business_relevance = body.businessRelevance;
    const keys = Object.keys(data);
    const res = await db.run(`UPDATE keywords SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE project_id = ? AND id IN (${inList})`, [...keys.map((k) => data[k]), projectId, ...body.ids]);
    await rescoreKeywords(db, projectId, body.ids);
    await auditFromRequest(db, request, { action: "keywords.bulk_updated", entity: "keyword", projectId, details: body });
    return { updated: res.changes };
  });

  app.get("/projects/:id/keywords/:keywordId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const keywordId = idParam(request, "keywordId");
    const row = await getKeyword(db, projectId, keywordId);
    if (!row) throw notFound("Keyword");
    const history = await db.all<Record<string, unknown>>("SELECT check_date, checked_at, position, url, source, device, serp_features, competitors FROM rank_snapshots WHERE keyword_id = ? ORDER BY check_date DESC LIMIT 60", [keywordId]);
    const competitorPositions = await db.all<Record<string, unknown>>(
      "SELECT c.name, c.domain, ck.position, ck.url, ck.volume, ck.checked_at FROM competitor_keywords ck JOIN competitors c ON c.id = ck.competitor_id WHERE ck.project_id = ? AND LOWER(ck.keyword) = LOWER(?) ORDER BY ck.position",
      [projectId, row.keyword],
    );
    return {
      ...keywordToDto(row),
      history: history.map((h) => ({ ...h, serp_features: JSON.parse(String(h.serp_features ?? "[]")), competitors: JSON.parse(String(h.competitors ?? "[]")) })),
      competitorPositions,
    };
  });

  app.patch("/projects/:id/keywords/:keywordId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const keywordId = idParam(request, "keywordId");
    const row = await getKeyword(db, projectId, keywordId);
    if (!row) throw notFound("Keyword");
    const body = parseWith(patchBody, request.body ?? {});
    const data: Record<string, unknown> = { updated_at: nowIso() };
    if (body.keyword !== undefined && body.keyword.toLowerCase() !== row.keyword.toLowerCase()) {
      if (await db.get("SELECT id FROM keywords WHERE project_id = ? AND LOWER(keyword) = LOWER(?) AND id <> ?", [projectId, body.keyword, keywordId])) throw conflict("Keyword already exists");
      data.keyword = body.keyword;
      // Metrics belonged to the old wording; clear them rather than mislabel.
      Object.assign(data, { volume: null, difficulty: null, cpc: null, competition: null, volume_source: null, last_enriched_at: null });
    }
    if (body.intent !== undefined) {
      data.intent = body.intent;
      data.intent_source = body.intent ? "manual" : null;
    }
    if (body.clusterId !== undefined) {
      if (body.clusterId !== null && !(await db.get("SELECT id FROM keyword_clusters WHERE id = ? AND project_id = ?", [body.clusterId, projectId]))) throw notFound("Cluster");
      data.cluster_id = body.clusterId;
    }
    if (body.product !== undefined) {
      data.product = body.product;
      data.recommended_url = productUrl(project, body.product);
    }
    if (body.targetUrl !== undefined) data.target_url = body.targetUrl;
    if (body.businessRelevance !== undefined) data.business_relevance = body.businessRelevance;
    if (body.isTracked !== undefined) data.is_tracked = body.isTracked ? 1 : 0;
    if (body.isBranded !== undefined) data.is_branded = body.isBranded ? 1 : 0;
    if (body.notes !== undefined) data.notes = body.notes;
    const keys = Object.keys(data);
    await db.run(`UPDATE keywords SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...keys.map((k) => data[k]), keywordId]);
    await rescoreKeywords(db, projectId, [keywordId]);
    await auditFromRequest(db, request, { action: "keyword.updated", entity: "keyword", entityId: keywordId, projectId, details: body });
    return keywordToDto((await getKeyword(db, projectId, keywordId))!);
  });

  app.delete("/projects/:id/keywords/:keywordId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const keywordId = idParam(request, "keywordId");
    const row = await getKeyword(db, projectId, keywordId);
    if (!row) throw notFound("Keyword");
    await db.run("DELETE FROM rank_snapshots WHERE keyword_id = ?", [keywordId]);
    await db.run("DELETE FROM keywords WHERE id = ?", [keywordId]);
    await auditFromRequest(db, request, { action: "keyword.deleted", entity: "keyword", entityId: keywordId, projectId, details: { keyword: row.keyword } });
    return { ok: true };
  });
};

export default routes;
