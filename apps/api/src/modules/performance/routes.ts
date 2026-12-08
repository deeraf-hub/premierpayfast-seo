import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireWriter } from "../../core/auth.js";
import { getDataSource } from "../../core/datasources.js";
import { badRequest, conflict, notFound } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { paginate } from "../../db/helpers.js";
import { getIntegrationConfig } from "../../integrations/store.js";
import type { PsiStrategy } from "../../integrations/psi.js";
import { THRESHOLDS } from "./cwv.js";
import {
  aggregateOpportunities,
  getPerformanceStatus,
  isProjectUrl,
  keyPageUrls,
  latestRuns,
  runPerformanceChecks,
  runToDto,
  STRATEGIES,
  type PerformanceRunRow,
} from "./service.js";

const runSchema = z.object({
  url: z.string().url().optional(),
  urls: z.array(z.string().url()).max(25).optional(),
  strategy: z.enum(["mobile", "desktop", "both"]).default("both"),
});

const historyQuery = z.object({
  url: z.string().url(),
  strategy: z.enum(["mobile", "desktop"]).optional(),
  days: z.coerce.number().int().min(1).max(730).default(90),
});

const routes: RouteModule = async (app, { db }) => {
  app.get("/performance/thresholds", { preHandler: requireAuth }, async () => ({
    thresholds: Object.values(THRESHOLDS),
    notes: {
      field: "Field data comes from the Chrome UX Report (real Chrome users, 75th percentile, rolling 28 days). It is what Google uses for Core Web Vitals.",
      lab: "Lab data comes from a single simulated Lighthouse load. It is diagnostic and varies between runs. TBT and Speed Index are lab-only.",
    },
  }));

  app.get("/projects/:id/performance/status", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const cfg = await getIntegrationConfig(db, projectId, "psi");
    return {
      ...getPerformanceStatus(projectId),
      apiKeyConfigured: !!cfg?.api_key,
      keyPages: keyPageUrls(project),
      dataSource: await getDataSource(db, projectId, "performance"),
    };
  });

  app.get("/projects/:id/performance/latest", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const rows = await latestRuns(db, projectId);
    const items = rows.map((r) => runToDto(r));
    const tested = new Set(rows.map((r) => r.url));
    return {
      items,
      keyPages: keyPageUrls(project).map((url) => ({ url, tested: tested.has(url) })),
      available: items.some((i) => !i.error),
      dataSource: await getDataSource(db, projectId, "performance"),
      message: items.length ? null : "No PageSpeed tests have run yet. Use 'Run test' or wait for the daily 09:30 check.",
    };
  });

  app.get("/projects/:id/performance/history", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const q = parseWith(historyQuery, request.query);
    const since = new Date(Date.now() - q.days * 86400000).toISOString();
    const params: unknown[] = [projectId, q.url, since];
    let sql = "SELECT * FROM performance_runs WHERE project_id = ? AND url = ? AND checked_at >= ?";
    if (q.strategy) {
      sql += " AND strategy = ?";
      params.push(q.strategy);
    }
    const rows = await db.all<PerformanceRunRow>(sql + " ORDER BY checked_at ASC LIMIT 1000", params);
    return {
      url: q.url,
      points: rows.map((r) => {
        const d = runToDto(r);
        return {
          id: d.id,
          strategy: d.strategy,
          checkedAt: d.checkedAt,
          error: d.error,
          performanceScore: d.scores.performance,
          lab: d.lab ? { lcpMs: d.lab.lcpMs, cls: d.lab.cls, tbtMs: d.lab.tbtMs, fcpMs: d.lab.fcpMs } : null,
          field: d.field?.available
            ? { scope: d.field.scope, lcp: d.field.lcp?.percentile ?? null, inp: d.field.inp?.percentile ?? null, cls: d.field.cls ? d.field.cls.percentile / 100 : null }
            : null,
        };
      }),
    };
  });

  app.get("/projects/:id/performance/runs", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const where = ["project_id = ?"];
    const params: unknown[] = [projectId];
    if (q.url) {
      where.push("url = ?");
      params.push(q.url);
    }
    if (q.strategy === "mobile" || q.strategy === "desktop") {
      where.push("strategy = ?");
      params.push(q.strategy);
    }
    if (q.errors === "true") where.push("error IS NOT NULL");
    const w = where.join(" AND ");
    const res = await paginate<PerformanceRunRow>(db, `SELECT * FROM performance_runs WHERE ${w}`, `SELECT COUNT(*) AS c FROM performance_runs WHERE ${w}`, params, page, pageSize, "ORDER BY checked_at DESC, id DESC");
    return { ...res, items: res.items.map((r) => runToDto(r)) };
  });

  app.get("/projects/:id/performance/runs/:runId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const runId = idParam(request, "runId");
    const row = await db.get<PerformanceRunRow>("SELECT * FROM performance_runs WHERE id = ? AND project_id = ?", [runId, projectId]);
    if (!row) throw notFound("Performance run");
    return runToDto(row, { includeDetails: true });
  });

  app.post("/projects/:id/performance/run", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(runSchema, request.body ?? {});
    const wait = (request.query as Record<string, string | undefined>).wait === "true";
    let urls = body.urls ?? (body.url ? [body.url] : keyPageUrls(project));
    const outside = urls.filter((u) => !isProjectUrl(project, u));
    if (outside.length) throw badRequest(`Only URLs on ${project.domain} can be tested.`, { outside });
    urls = Array.from(new Set(urls)).slice(0, 25);
    const strategies: PsiStrategy[] = body.strategy === "both" ? STRATEGIES : [body.strategy];
    if (getPerformanceStatus(projectId).running) throw conflict("A performance check is already running for this project.");
    await auditFromRequest(db, request, { projectId, action: "performance.run", entity: "project", entityId: projectId, details: { urls, strategies } });

    const job = runPerformanceChecks(db, project, { urls, strategies, spacingMs: 1500, log: (m) => request.log.debug(m) });
    if (wait) {
      const res = await job;
      const ids = res.results.map((r) => r.id);
      const rows = ids.length
        ? await db.all<PerformanceRunRow>(`SELECT * FROM performance_runs WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY id`, ids)
        : [];
      return { checked: res.checked, ok: res.ok, failed: res.failed, items: rows.map((r) => runToDto(r)) };
    }
    job.catch((err) => request.log.error({ err }, "performance run failed"));
    reply.code(202);
    return { queued: true, urls, strategies, total: urls.length * strategies.length };
  });

  app.get("/projects/:id/performance/cwv", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const rows = await latestRuns(db, projectId, { successfulOnly: true });
    const items = rows.map((r) => runToDto(r));
    const summarize = (strategy: string) => {
      const s = items.filter((i) => i.strategy === strategy);
      const counts = { pass: 0, fail: 0, unavailable: 0 };
      const lab = { good: 0, needs_improvement: 0, poor: 0, unavailable: 0 };
      const metrics: Record<string, { good: number; needs_improvement: number; poor: number; unavailable: number }> = {};
      for (const i of s) {
        const a = i.assessment!;
        counts[a.fieldStatus]++;
        lab[a.labStatus]++;
        for (const m of a.metrics) {
          const field = m.field?.rating ?? "unavailable";
          const labR = m.lab?.rating ?? "unavailable";
          const fk = `${m.key}.field`;
          const lk = `${m.key}.lab`;
          if (m.key !== "tbt" && m.key !== "si") {
            metrics[fk] ??= { good: 0, needs_improvement: 0, poor: 0, unavailable: 0 };
            metrics[fk][field]++;
          }
          if (m.key !== "inp" && m.key !== "ttfb") {
            metrics[lk] ??= { good: 0, needs_improvement: 0, poor: 0, unavailable: 0 };
            metrics[lk][labR]++;
          }
        }
      }
      const scores = s.map((i) => i.scores.performance).filter((v): v is number => v !== null);
      return {
        strategy,
        pagesTested: s.length,
        field: counts,
        labStatus: lab,
        metrics,
        avgPerformanceScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
        originFieldOnly: s.filter((i) => i.field?.scope === "origin").length,
      };
    };
    return {
      mobile: summarize("mobile"),
      desktop: summarize("desktop"),
      pages: items.map((i) => ({ url: i.url, strategy: i.strategy, checkedAt: i.checkedAt, fieldStatus: i.assessment?.fieldStatus, fieldScope: i.assessment?.fieldScope, labStatus: i.assessment?.labStatus, performanceScore: i.scores.performance, metrics: i.assessment?.metrics })),
      thresholds: Object.values(THRESHOLDS),
      note: "Pass/fail uses field data only (LCP, INP and CLS at the 75th percentile all 'good'). Lab ratings are indicative. TBT is a lab-only proxy for responsiveness.",
      available: items.length > 0,
    };
  });

  app.get("/projects/:id/performance/opportunities", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const q = request.query as Record<string, string | undefined>;
    let rows = await latestRuns(db, projectId, { successfulOnly: true });
    if (q.strategy === "mobile" || q.strategy === "desktop") rows = rows.filter((r) => r.strategy === q.strategy);
    return { items: aggregateOpportunities(rows), runsConsidered: rows.length, note: "Savings are Lighthouse lab estimates per page; they are not additive across pages." };
  });

  app.get("/projects/:id/performance/export.csv", { preHandler: requireAuth }, async (request, reply) => {
    const projectId = idParam(request);
    const q = request.query as Record<string, string | undefined>;
    const rows = q.all === "true"
      ? await db.all<PerformanceRunRow>("SELECT * FROM performance_runs WHERE project_id = ? ORDER BY checked_at DESC LIMIT 5000", [projectId])
      : await latestRuns(db, projectId);
    const header = [
      "url", "strategy", "checked_at", "error", "performance_score", "accessibility_score", "best_practices_score", "seo_score",
      "lab_lcp_ms", "lab_fcp_ms", "lab_cls", "lab_tbt_ms", "lab_speed_index_ms",
      "field_available", "field_scope", "field_lcp_p75_ms", "field_inp_p75_ms", "field_cls_p75", "field_status", "lab_status", "top_opportunities",
    ];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = rows.map((r) => {
      const d = runToDto(r, { includeDetails: true });
      const f = d.field;
      return [
        d.url, d.strategy, d.checkedAt, d.error, d.scores.performance, d.scores.accessibility, d.scores.bestPractices, d.scores.seo,
        d.lab?.lcpMs != null ? Math.round(d.lab.lcpMs) : "", d.lab?.fcpMs != null ? Math.round(d.lab.fcpMs) : "", d.lab?.cls ?? "", d.lab?.tbtMs != null ? Math.round(d.lab.tbtMs) : "", d.lab?.speedIndexMs != null ? Math.round(d.lab.speedIndexMs) : "",
        f ? (f.available ? "yes" : "no") : "", f?.scope ?? "", f?.lcp?.percentile ?? "", f?.inp?.percentile ?? "", f?.cls ? f.cls.percentile / 100 : "", d.assessment?.fieldStatus ?? "", d.assessment?.labStatus ?? "",
        (d.opportunities as Array<{ title: string }> | undefined)?.slice(0, 5).map((o) => o.title).join("; ") ?? "",
      ].map(esc).join(",");
    });
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="website-performance-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send("﻿" + [header.join(","), ...lines].join("\r\n"));
  });
};

export default routes;
