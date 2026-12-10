import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { background } from "../../core/background.js";
import { requireAuth, requireWriter } from "../../core/auth.js";
import { badRequest, conflict, notFound } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { nowIso, orderClause, paginate, parseJson, update } from "../../db/helpers.js";
import { createTaskFromIssue, syncIssuesToTasks, taskToDto } from "../tasks/service.js";
import { CATEGORY_LABELS, ISSUE_CATALOG, SEVERITY_ORDER } from "./catalog.js";
import { cancelCrawl, getActiveCrawlForProject, getActiveCrawls, latestCrawl, runCrawl } from "./crawl.js";
import { CATEGORY_WEIGHTS, SEVERITY_WEIGHTS } from "./score.js";

const startSchema = z.object({
  mode: z.enum(["full", "quick"]).default("full"),
  maxPages: z.coerce.number().int().min(1).max(5000).optional(),
  checkExternalLinks: z.boolean().optional(),
  checkImages: z.boolean().optional(),
  spellCheck: z.boolean().optional(),
});

const issueQuery = z.object({
  severity: z.string().optional(),
  category: z.string().optional(),
  status: z.string().optional(),
  type: z.string().optional(),
  q: z.string().optional(),
  crawlId: z.coerce.number().optional(),
  sort: z.string().optional(),
  page: z.coerce.number().optional(),
  pageSize: z.coerce.number().optional(),
});

const issuePatch = z.object({
  status: z.enum(["open", "in_progress", "resolved", "ignored"]).optional(),
  severity: z.enum(["critical", "high", "medium", "low"]).optional(),
});

function parseIssueRow(r: Record<string, unknown>) {
  return { ...r, evidence: parseJson(r.evidence, {}) };
}

function parsePageRow(r: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...r };
  for (const k of ["redirect_chain", "h1", "h2", "heading_outline", "images_missing_alt", "images_large", "internal_links", "external_links", "json_ld", "hreflang", "og_tags", "spelling", "flags"]) {
    if (k in out) out[k] = parseJson(out[k], null);
  }
  out.is_indexable = out.is_indexable === 1;
  out.in_sitemap = out.in_sitemap === 1;
  return out;
}

const routes: RouteModule = async (app, { db }) => {
  app.get("/crawler/catalog", { preHandler: requireAuth }, async () => ({
    issues: Object.values(ISSUE_CATALOG),
    categories: Object.entries(CATEGORY_LABELS).map(([key, label]) => ({ key, label, weight: CATEGORY_WEIGHTS[key as keyof typeof CATEGORY_WEIGHTS] })),
    severities: SEVERITY_ORDER.map((s) => ({ key: s, weight: SEVERITY_WEIGHTS[s] })),
    scoringMethod:
      "Health score = Σ category weight × (1 − penalty). Penalty per issue type = severity weight × share of crawled pages affected (site-level issues count as all pages), capped at 100% per category.",
  }));

  app.get("/crawler/active", { preHandler: requireAuth }, async () => ({ items: getActiveCrawls() }));

  // ---------------------------------------------------------------- crawls
  app.post("/projects/:id/crawls", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(startSchema, request.body ?? {});
    if (getActiveCrawlForProject(projectId)) throw conflict("A crawl is already running for this project");
    const now = nowIso();
    const crawlId = (
      await db.run("INSERT INTO crawls (project_id, status, mode, config, triggered_by, created_at) VALUES (?, 'queued', ?, '{}', ?, ?)", [projectId, body.mode, `user:${request.user?.id ?? 0}`, now])
    ).lastId as number;
    await auditFromRequest(db, request, { action: "crawl.started", entity: "crawl", entityId: crawlId, projectId, details: body });
    // Fire and forget: progress is polled via GET /crawls/:crawlId.
    void background(
      runCrawl(db, project, {
        crawlId,
        mode: body.mode,
        triggeredBy: `user:${request.user?.id ?? 0}`,
        settings: { maxPages: body.maxPages, checkExternalLinks: body.checkExternalLinks, checkImages: body.checkImages, spellCheck: body.spellCheck },
        log: (m) => app.log.info({ crawlId }, m),
      }),
    );
    return reply.status(202).send({ crawlId, status: "queued" });
  });

  app.get("/projects/:id/crawls", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const { page, pageSize } = paging(request.query as Record<string, unknown>);
    const res = await paginate<Record<string, unknown>>(
      db,
      "SELECT id, project_id, status, mode, started_at, finished_at, pages_crawled, urls_discovered, issues_count, health_score, triggered_by, error, created_at FROM crawls WHERE project_id = ?",
      "SELECT COUNT(*) AS c FROM crawls WHERE project_id = ?",
      [projectId],
      page,
      pageSize,
      "ORDER BY created_at DESC",
    );
    return res;
  });

  app.get("/projects/:id/crawls/latest", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const latest = await latestCrawl(db, projectId);
    const completed = await db.get<Record<string, unknown>>("SELECT * FROM crawls WHERE project_id = ? AND status IN ('completed', 'blocked', 'cancelled') ORDER BY created_at DESC LIMIT 1", [projectId]);
    return {
      latest,
      lastCompleted: completed ? { ...completed, config: parseJson(completed.config, {}), score_breakdown: parseJson(completed.score_breakdown, null), summary: parseJson(completed.summary, null) } : null,
      active: getActiveCrawlForProject(projectId),
    };
  });

  app.get("/projects/:id/crawls/:crawlId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const crawlId = idParam(request, "crawlId");
    const row = await db.get<Record<string, unknown>>("SELECT * FROM crawls WHERE id = ? AND project_id = ?", [crawlId, projectId]);
    if (!row) throw notFound("Crawl");
    return { ...row, config: parseJson(row.config, {}), score_breakdown: parseJson(row.score_breakdown, null), summary: parseJson(row.summary, null), active: getActiveCrawls().find((a) => a.crawlId === crawlId) ?? null };
  });

  app.post("/projects/:id/crawls/:crawlId/cancel", { preHandler: requireWriter }, async (request) => {
    const crawlId = idParam(request, "crawlId");
    const ok = cancelCrawl(crawlId);
    if (!ok) throw badRequest("Crawl is not running");
    await auditFromRequest(db, request, { action: "crawl.cancelled", entity: "crawl", entityId: crawlId, projectId: idParam(request) });
    return { ok: true };
  });

  app.get("/projects/:id/crawls/:crawlId/pages", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const crawlId = idParam(request, "crawlId");
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const where: string[] = ["crawl_id = ?", "project_id = ?"];
    const params: unknown[] = [crawlId, projectId];
    if (q.status === "non200") where.push("(status_code IS NULL OR status_code <> 200)");
    else if (q.status) {
      where.push("status_code = ?");
      params.push(Number(q.status));
    }
    if (q.indexable === "true") where.push("is_indexable = 1");
    if (q.indexable === "false") where.push("is_indexable = 0");
    if (q.q) {
      where.push("(url LIKE ? OR title LIKE ?)");
      params.push(`%${q.q}%`, `%${q.q}%`);
    }
    const order = orderClause(q.sort, ["url", "status_code", "title_length", "word_count", "inlinks_count", "depth", "response_ms", "bytes", "images_total"], "depth ASC, url ASC");
    const res = await paginate<Record<string, unknown>>(
      db,
      `SELECT id, url, final_url, status_code, content_type, title, title_length, meta_description_length, canonical, canonical_count, meta_robots, h1, word_count, images_total, inlinks_count, depth, response_ms, bytes, is_indexable, indexability_reason, in_sitemap, found_via FROM pages WHERE ${where.join(" AND ")}`,
      `SELECT COUNT(*) AS c FROM pages WHERE ${where.join(" AND ")}`,
      params,
      page,
      pageSize,
      order,
    );
    return { ...res, items: res.items.map((r) => ({ ...r, h1: parseJson(r.h1, []), is_indexable: r.is_indexable === 1, in_sitemap: r.in_sitemap === 1 })) };
  });

  app.get("/projects/:id/pages/:pageId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const pageId = idParam(request, "pageId");
    const row = await db.get<Record<string, unknown>>("SELECT * FROM pages WHERE id = ? AND project_id = ?", [pageId, projectId]);
    if (!row) throw notFound("Page");
    const issues = await db.all<Record<string, unknown>>("SELECT * FROM issues WHERE project_id = ? AND url = ? AND status <> 'resolved' ORDER BY severity, issue_type", [projectId, row.url]);
    const inlinks = await db.all<Record<string, unknown>>("SELECT from_url, anchor FROM links WHERE crawl_id = ? AND to_url = ? LIMIT 100", [row.crawl_id, row.url]);
    return { page: parsePageRow(row), issues: issues.map(parseIssueRow), inlinks };
  });

  // ---------------------------------------------------------------- issues
  app.get("/projects/:id/issues/summary", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const bySeverity = await db.all<{ severity: string; status: string; c: number }>("SELECT severity, status, COUNT(*) AS c FROM issues WHERE project_id = ? GROUP BY severity, status", [projectId]);
    const byCategory = await db.all<{ category: string; c: number }>("SELECT category, COUNT(*) AS c FROM issues WHERE project_id = ? AND status IN ('open','in_progress') GROUP BY category", [projectId]);
    const byType = await db.all<{ issue_type: string; severity: string; c: number }>("SELECT issue_type, severity, COUNT(*) AS c FROM issues WHERE project_id = ? AND status IN ('open','in_progress') GROUP BY issue_type, severity ORDER BY c DESC", [projectId]);
    const open: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0 };
    const statuses: Record<string, number> = {};
    for (const r of bySeverity) {
      statuses[r.status] = (statuses[r.status] ?? 0) + Number(r.c);
      if (r.status === "open" || r.status === "in_progress") open[r.severity] = (open[r.severity] ?? 0) + Number(r.c);
    }
    return {
      openBySeverity: open,
      byStatus: statuses,
      byCategory: byCategory.map((r) => ({ category: r.category, label: CATEGORY_LABELS[r.category as keyof typeof CATEGORY_LABELS] ?? r.category, count: Number(r.c) })),
      byType: byType.map((r) => ({ type: r.issue_type, severity: r.severity, count: Number(r.c), title: ISSUE_CATALOG[r.issue_type]?.title ?? r.issue_type, category: ISSUE_CATALOG[r.issue_type]?.category ?? null, effort: ISSUE_CATALOG[r.issue_type]?.effort ?? null })),
    };
  });

  app.get("/projects/:id/issues", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = parseWith(issueQuery, request.query ?? {});
    const where: string[] = ["project_id = ?"];
    const params: unknown[] = [projectId];
    if (q.severity) {
      const list = q.severity.split(",");
      where.push(`severity IN (${list.map(() => "?").join(",")})`);
      params.push(...list);
    }
    if (q.category) {
      where.push("category = ?");
      params.push(q.category);
    }
    if (q.type) {
      where.push("issue_type = ?");
      params.push(q.type);
    }
    if (q.status && q.status !== "all") {
      const list = q.status.split(",");
      where.push(`status IN (${list.map(() => "?").join(",")})`);
      params.push(...list);
    } else if (!q.status) where.push("status IN ('open','in_progress')");
    if (q.crawlId) {
      where.push("crawl_id = ?");
      params.push(q.crawlId);
    }
    if (q.q) {
      where.push("(url LIKE ? OR title LIKE ? OR issue_type LIKE ?)");
      params.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`);
    }
    const sevOrder = "CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END";
    const order = q.sort ? orderClause(q.sort, ["url", "issue_type", "category", "status", "first_seen_at", "last_seen_at"], `${sevOrder}, issue_type, url`) : `ORDER BY ${sevOrder}, issue_type, url`;
    const res = await paginate<Record<string, unknown>>(db, `SELECT * FROM issues WHERE ${where.join(" AND ")}`, `SELECT COUNT(*) AS c FROM issues WHERE ${where.join(" AND ")}`, params, q.page ?? 1, q.pageSize ?? 50, order);
    return { ...res, items: res.items.map(parseIssueRow) };
  });

  app.get("/projects/:id/issues/:issueId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const issueId = idParam(request, "issueId");
    const row = await db.get<Record<string, unknown>>("SELECT * FROM issues WHERE id = ? AND project_id = ?", [issueId, projectId]);
    if (!row) throw notFound("Issue");
    const task = row.task_id ? await db.get<Record<string, unknown>>("SELECT id, title, status, team, assignee_id FROM tasks WHERE id = ?", [row.task_id]) : null;
    return { ...parseIssueRow(row), definition: ISSUE_CATALOG[String(row.issue_type)] ?? null, task };
  });

  app.patch("/projects/:id/issues/:issueId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const issueId = idParam(request, "issueId");
    const body = parseWith(issuePatch, request.body);
    const row = await db.get<Record<string, unknown>>("SELECT id, status FROM issues WHERE id = ? AND project_id = ?", [issueId, projectId]);
    if (!row) throw notFound("Issue");
    const now = nowIso();
    const data: Record<string, unknown> = { updated_at: now };
    if (body.status) {
      data.status = body.status;
      data.resolved_at = body.status === "resolved" ? now : null;
    }
    if (body.severity) data.severity = body.severity;
    await update(db, "issues", data, "id = ?", [issueId]);
    await auditFromRequest(db, request, { action: "issue.updated", entity: "issue", entityId: issueId, projectId, details: body });
    return parseIssueRow((await db.get<Record<string, unknown>>("SELECT * FROM issues WHERE id = ?", [issueId])) as Record<string, unknown>);
  });

  app.post("/projects/:id/issues/:issueId/task", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    const issueId = idParam(request, "issueId");
    const body = parseWith(z.object({ assigneeId: z.number().nullable().optional(), team: z.string().nullable().optional(), dueDate: z.string().nullable().optional(), priority: z.string().optional() }), request.body ?? {});
    const res = await createTaskFromIssue(db, projectId, issueId, request.user?.id ?? null, body);
    if (res.created) await auditFromRequest(db, request, { action: "task.created_from_issue", entity: "task", entityId: res.task.id, projectId, details: { issueId } });
    return reply.status(res.created ? 201 : 200).send({ task: taskToDto(res.task), created: res.created });
  });

  app.post("/projects/:id/issues/tasks/bulk", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const body = parseWith(z.object({ issueIds: z.array(z.number()).optional(), minSeverity: z.enum(["critical", "high", "medium", "low"]).optional() }), request.body ?? {});
    if (!body.issueIds?.length && !body.minSeverity) throw badRequest("Provide issueIds or minSeverity");
    const res = await syncIssuesToTasks(db, projectId, { issueIds: body.issueIds, minSeverity: body.minSeverity, createdBy: request.user?.id ?? null });
    await auditFromRequest(db, request, { action: "task.bulk_from_issues", entity: "task", projectId, details: { ...body, created: res.created, skipped: res.skipped } });
    return res;
  });

  /** CSV export of issues (full report exports live in the Reports module). */
  app.get("/projects/:id/issues/export.csv", { preHandler: requireAuth }, async (request, reply) => {
    const projectId = idParam(request);
    const q = request.query as Record<string, string | undefined>;
    const status = q.status && q.status !== "all" ? q.status.split(",") : ["open", "in_progress"];
    const rows = await db.all<Record<string, unknown>>(
      `SELECT severity, category, issue_type, title, url, description, impact, recommendation, effort, status, first_seen_at, last_seen_at, evidence FROM issues WHERE project_id = ? AND status IN (${status.map(() => "?").join(",")}) ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, issue_type, url`,
      [projectId, ...status],
    );
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const header = ["severity", "category", "type", "title", "url", "description", "impact", "recommendation", "effort", "status", "first_seen", "last_seen", "evidence"];
    const csv = [header.join(","), ...rows.map((r) => header.map((h) => esc(h === "type" ? r.issue_type : h === "first_seen" ? r.first_seen_at : h === "last_seen" ? r.last_seen_at : r[h])).join(","))].join("\r\n");
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="technical-seo-issues-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send("﻿" + csv);
  });
};

export default routes;
