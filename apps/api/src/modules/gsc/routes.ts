import { z } from "zod";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { background } from "../../core/background.js";
import { requireAuth, requireWriter } from "../../core/auth.js";
import { AppError, badRequest } from "../../core/errors.js";
import { getDataSource } from "../../core/datasources.js";
import { dateRangeSchema, idParam, loadProject, paging, parseWith, type ProjectRow } from "../../core/request.js";
import { dateInTz, paginate, parseJson } from "../../db/helpers.js";
import type { Db } from "../../db/index.js";
import { requireIntegration } from "../../integrations/store.js";
import { deltas, previousPeriod, reportingRange, round, toCsv } from "./analysis.js";
import {
  computeOpportunities,
  coverage,
  groupedAll,
  groupedPage,
  gscStatus,
  gscSyncState,
  inspectProjectUrl,
  latestDate,
  siteTotals,
  syncGsc,
  timeseries,
  type GroupedQuery,
} from "./service.js";

const listQuery = dateRangeSchema.extend({
  q: z.string().max(200).optional(),
  sort: z.string().max(40).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(500).optional(),
  pageUrl: z.string().max(2000).optional(),
});

const COUNTRY_NAMES: Record<string, string> = {
  pak: "Pakistan", are: "United Arab Emirates", sau: "Saudi Arabia", usa: "United States", gbr: "United Kingdom", ind: "India",
  can: "Canada", aus: "Australia", qat: "Qatar", omn: "Oman", kwt: "Kuwait", bhr: "Bahrain", deu: "Germany", chn: "China",
  bgd: "Bangladesh", afg: "Afghanistan", mys: "Malaysia", tur: "Turkey", nld: "Netherlands", fra: "France", sgp: "Singapore", zzz: "Unknown region",
};
const DEVICE_LABELS: Record<string, string> = { MOBILE: "Mobile", DESKTOP: "Desktop", TABLET: "Tablet" };

const UNITS = { clicks: "count", impressions: "count", ctr: "ratio (0-1)", position: "average position (impression-weighted, lower is better)" };

async function context(db: Db, projectId: number) {
  const project = await loadProject(db, projectId);
  const latest = await latestDate(db, projectId, "date");
  const ds = await getDataSource(db, projectId, "gsc");
  const today = dateInTz(new Date(), project.timezone || "Asia/Karachi");
  return { project, latest, ds, today };
}

function unavailable(project: ProjectRow, ds: Awaited<ReturnType<typeof getDataSource>>) {
  return {
    available: false,
    reason: ds.lastError
      ? `No Search Console data stored. Last sync error: ${ds.lastError}`
      : "No Search Console data yet. Connect Search Console on the Integrations page and run a sync.",
    projectId: project.id,
    freshness: { lastSyncAt: ds.lastSyncAt, source: ds.source, lastError: ds.lastError },
  };
}

function freshness(ds: Awaited<ReturnType<typeof getDataSource>>, latest: string | null) {
  return { lastSyncAt: ds.lastSyncAt, latestDataDate: latest, source: ds.source, lastError: ds.lastError, note: "Search Console data usually lags 2-3 days." };
}

function sendCsv(reply: FastifyReply, name: string, csv: string) {
  reply.header("Content-Type", "text/csv; charset=utf-8");
  reply.header("Content-Disposition", `attachment; filename="${name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  return reply.send(csv);
}

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/gsc/status", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    return gscStatus(db, projectId);
  });

  app.get("/projects/:id/gsc/summary", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const { project, latest, ds, today } = await context(db, projectId);
    if (!latest) return unavailable(project, ds);
    const q = parseWith(dateRangeSchema, request.query ?? {});
    const range = reportingRange(q, latest, today);
    const prev = previousPeriod(range.startDate, range.endDate);
    const curr = await siteTotals(db, projectId, range.startDate, range.endDate);
    const before = await siteTotals(db, projectId, prev.startDate, prev.endDate);
    const cov = await coverage(db, projectId, "date");
    const fmt = (t: Awaited<ReturnType<typeof siteTotals>>) =>
      t ? { clicks: t.clicks, impressions: t.impressions, ctr: round(t.ctr, 4), position: round(t.position, 1), daysWithData: t.days } : null;
    return {
      available: !!curr,
      reason: curr ? null : "No Search Console data stored for the selected period.",
      period: range,
      previousPeriod: prev,
      current: fmt(curr),
      previous: before ? fmt(before) : null,
      previousAvailable: !!before && before.days >= Math.floor(((Date.parse(prev.endDate) - Date.parse(prev.startDate)) / 86400000 + 1) * 0.8),
      deltas: curr ? deltas(curr, before) : null,
      deltaUnits: { clicks: "%", impressions: "%", ctrPts: "percentage points", position: "positions (positive = improved)" },
      units: UNITS,
      metricLabels: { clicks: "Clicks", impressions: "Impressions", ctr: "CTR", position: "Avg. position" },
      coverage: cov,
      freshness: freshness(ds, latest),
    };
  });

  app.get("/projects/:id/gsc/timeseries", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const { project, latest, ds, today } = await context(db, projectId);
    if (!latest) return unavailable(project, ds);
    const q = parseWith(dateRangeSchema.extend({ compare: z.enum(["true", "false"]).optional() }), request.query ?? {});
    const range = reportingRange(q, latest, today, 90);
    const points = await timeseries(db, projectId, range.startDate, range.endDate);
    let previous: Awaited<ReturnType<typeof timeseries>> | null = null;
    if (q.compare === "true") {
      const prev = previousPeriod(range.startDate, range.endDate);
      previous = await timeseries(db, projectId, prev.startDate, prev.endDate);
    }
    return { available: points.length > 0, period: range, points, previous, units: UNITS, freshness: freshness(ds, latest) };
  });

  // ---------------------------------------------------------------- grouped lists
  async function list(request: FastifyRequest, dimensionType: GroupedQuery["dimensionType"], opts: { groupKey?: "key1" | "key2"; filterKey?: GroupedQuery["filterKey"]; label: string }) {
    const projectId = idParam(request);
    const { project, latest, ds, today } = await context(db, projectId);
    if (!latest) return unavailable(project, ds);
    const q = parseWith(listQuery, request.query ?? {});
    const range = reportingRange(q, latest, today);
    let filterKey = opts.filterKey;
    let dim = dimensionType;
    if (q.pageUrl && dimensionType === "query") {
      dim = "query_page";
      filterKey = { column: "key2", value: q.pageUrl };
    }
    const res = await groupedPage(db, projectId, { dimensionType: dim, groupKey: opts.groupKey, startDate: range.startDate, endDate: range.endDate, search: q.q, filterKey, sort: q.sort, page: q.page, pageSize: q.pageSize });
    const cov = await coverage(db, projectId, dim);
    const labelled = res.items.map((i) => ({
      ...i,
      label: dimensionType === "country" ? COUNTRY_NAMES[i.key] ?? i.key.toUpperCase() : dimensionType === "device" ? DEVICE_LABELS[i.key] ?? i.key : i.key,
    }));
    return {
      available: true,
      dimension: opts.label,
      ...res,
      items: labelled,
      coverage: cov,
      coverageNote: dim === "query_page" ? "Query/page pairs are stored for the most recent 28 days only." : cov.startDate && cov.startDate > range.startDate ? `Breakdown data starts ${cov.startDate}; earlier days are not stored.` : null,
      notes: ["Search Console omits anonymised queries, so query totals are lower than site totals.", "Rows are capped per sync; the long tail may be incomplete."],
      units: UNITS,
      freshness: freshness(ds, latest),
    };
  }

  app.get("/projects/:id/gsc/queries", { preHandler: requireAuth }, (request) => list(request, "query", { label: "query" }));
  app.get("/projects/:id/gsc/pages", { preHandler: requireAuth }, (request) => list(request, "page", { label: "page" }));
  app.get("/projects/:id/gsc/countries", { preHandler: requireAuth }, (request) => list(request, "country", { label: "country" }));
  app.get("/projects/:id/gsc/devices", { preHandler: requireAuth }, (request) => list(request, "device", { label: "device" }));

  /** Drill-down: queries that sent traffic to one page. */
  app.get("/projects/:id/gsc/pages/queries", { preHandler: requireAuth }, async (request) => {
    const url = (request.query as Record<string, string | undefined>).url;
    if (!url) throw badRequest("url is required");
    return list(request, "query_page", { groupKey: "key1", filterKey: { column: "key2", value: url }, label: "query" });
  });

  /** Drill-down: pages ranking for one query. */
  app.get("/projects/:id/gsc/queries/pages", { preHandler: requireAuth }, async (request) => {
    const query = (request.query as Record<string, string | undefined>).query;
    if (!query) throw badRequest("query is required");
    return list(request, "query_page", { groupKey: "key2", filterKey: { column: "key1", value: query }, label: "page" });
  });

  // ---------------------------------------------------------------- sitemaps & inspection
  app.get("/projects/:id/gsc/sitemaps", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const rows = await db.all<Record<string, unknown>>("SELECT * FROM gsc_sitemaps WHERE project_id = ? ORDER BY path", [projectId]);
    const ds = await getDataSource(db, projectId, "gsc");
    return {
      available: rows.length > 0,
      reason: rows.length ? null : "No sitemap data from Search Console yet (not connected, not synced, or no sitemaps submitted).",
      items: rows.map((r) => ({ ...r, is_pending: Number(r.is_pending) === 1, contents: parseJson(r.contents, []) })),
      freshness: { lastSyncAt: ds.lastSyncAt, source: ds.source },
    };
  });

  app.get("/projects/:id/gsc/inspections", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const { page, pageSize } = paging(request.query as Record<string, unknown>);
    const q = request.query as Record<string, string | undefined>;
    const where = ["project_id = ?"];
    const params: unknown[] = [projectId];
    if (q.verdict) {
      where.push("verdict = ?");
      params.push(q.verdict);
    }
    const res = await paginate<Record<string, unknown>>(
      db,
      `SELECT id, url, verdict, coverage_state, indexing_state, robots_state, last_crawl_time, google_canonical, user_canonical, mobile_verdict, rich_results, inspected_at FROM gsc_url_inspections WHERE ${where.join(" AND ")}`,
      `SELECT COUNT(*) AS c FROM gsc_url_inspections WHERE ${where.join(" AND ")}`,
      params,
      page,
      pageSize,
      "ORDER BY CASE WHEN verdict = 'PASS' THEN 1 ELSE 0 END, url",
    );
    return {
      ...res,
      available: res.total > 0,
      reason: res.total ? null : "No URL Inspection results yet. Key pages are inspected on each Search Console sync.",
      items: res.items.map((r) => ({
        ...r,
        rich_results: parseJson(r.rich_results, {}),
        canonicalMismatch: !!r.google_canonical && !!r.user_canonical && r.google_canonical !== r.user_canonical,
        indexed: r.verdict === "PASS",
      })),
    };
  });

  app.post("/projects/:id/gsc/inspect", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const body = parseWith(z.object({ url: z.string().min(1).max(2000) }), request.body ?? {});
    const result = await inspectProjectUrl(db, projectId, body.url);
    await auditFromRequest(db, request, { action: "gsc.url_inspected", entity: "gsc_url_inspection", entityId: result.url, projectId, details: { url: result.url, verdict: result.verdict } });
    return result;
  });

  // ---------------------------------------------------------------- opportunities
  app.get("/projects/:id/gsc/opportunities", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const { project, latest, ds, today } = await context(db, projectId);
    if (!latest) return unavailable(project, ds);
    const q = parseWith(dateRangeSchema, request.query ?? {});
    const range = reportingRange(q, latest, today);
    const opp = await computeOpportunities(db, projectId, range);
    return {
      available: !!opp,
      ...opp,
      definitions: {
        strikingDistance: "Queries with impression-weighted average position 4-20 and at least 100 impressions in the period.",
        lowCtr: "At least 500 impressions and CTR below half of this site's own CTR for the same position bucket.",
        pageDrops: "Pages whose clicks fell 40% or more versus the previous period (from at least 30 clicks).",
      },
      freshness: freshness(ds, latest),
    };
  });

  // ---------------------------------------------------------------- sync
  app.post("/projects/:id/gsc/sync", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const body = parseWith(z.object({ days: z.number().int().min(1).max(486).optional(), full: z.boolean().optional() }), request.body ?? {});
    const wait = (request.query as Record<string, string | undefined>).wait === "true";
    await requireIntegration(db, projectId, "gsc"); // 409 integration_not_configured before anything starts
    if (gscSyncState(projectId).running) throw new AppError(409, "sync_running", "A Search Console sync is already running for this project.");
    await auditFromRequest(db, request, { action: "gsc.sync_started", entity: "gsc", projectId, details: { ...body, wait } });
    const opts = { ...body, trigger: `user:${request.user?.id ?? 0}`, log: (m: string) => app.log.info({ projectId, module: "gsc" }, m) };
    if (wait) {
      const stats = await syncGsc(db, projectId, opts);
      return { status: "completed", stats };
    }
    void background(syncGsc(db, projectId, opts)).catch((err) => app.log.warn({ projectId, err: (err as Error).message }, "GSC sync failed"));
    return reply.status(202).send({ status: "started", state: gscSyncState(projectId) });
  });

  app.get("/projects/:id/gsc/sync", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    return { ...gscSyncState(projectId), dataSource: await getDataSource(db, projectId, "gsc") };
  });

  // ---------------------------------------------------------------- CSV exports
  async function exportCsv(request: FastifyRequest, reply: FastifyReply, dimensionType: "query" | "page") {
    const projectId = idParam(request);
    const { latest, today } = await context(db, projectId);
    const q = parseWith(listQuery, request.query ?? {});
    const header = [dimensionType, "clicks", "impressions", "ctr", "position", "start_date", "end_date", "source"];
    if (!latest) return sendCsv(reply, `gsc-${dimensionType}s`, toCsv(header, []));
    const range = reportingRange(q, latest, today);
    const rows = await groupedAll(db, projectId, { dimensionType, startDate: range.startDate, endDate: range.endDate, search: q.q });
    rows.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions);
    const out = rows.map((r) => ({ [dimensionType]: r.key, clicks: r.clicks, impressions: r.impressions, ctr: round(r.ctr, 4), position: round(r.position, 1), start_date: range.startDate, end_date: range.endDate, source: "Google Search Console" }));
    return sendCsv(reply, `gsc-${dimensionType}s`, toCsv(header, out));
  }

  app.get("/projects/:id/gsc/queries/export.csv", { preHandler: requireAuth }, (request, reply) => exportCsv(request, reply, "query"));
  app.get("/projects/:id/gsc/pages/export.csv", { preHandler: requireAuth }, (request, reply) => exportCsv(request, reply, "page"));
};

export default routes;
