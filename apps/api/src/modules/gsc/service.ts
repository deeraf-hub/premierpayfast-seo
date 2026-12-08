import type { Db } from "../../db/index.js";
import { dateInTz, nowIso, paginate, parseJson, upsert, type Page } from "../../db/helpers.js";
import { getDataSource, setDataSource } from "../../core/datasources.js";
import { badRequest, AppError } from "../../core/errors.js";
import { loadProject, type ProjectRow } from "../../core/request.js";
import { requireIntegration, isConfigured, getIntegrationConfig } from "../../integrations/store.js";
import { inspectUrl, listSitemaps, querySearchAnalytics, type GscDimension } from "../../integrations/gsc.js";
import { resolveMissingRecommendations, upsertRecommendation, type RecommendationInput } from "../recommendations/service.js";
import type { JobContext } from "../automation/scheduler.js";
import {
  addDays,
  computeSyncWindow,
  ctrBaseline,
  deltas,
  findDrops,
  findLowCtr,
  findStrikingDistance,
  keyPageUrls,
  mapGscRows,
  mapInspection,
  previousPeriod,
  round,
  totalsFromSums,
  type GscDailyRecord,
  type KeyedTotals,
  type Totals,
} from "./analysis.js";

export const GSC_MODULE = "gsc";
export const DIMENSION_TYPES = ["date", "query", "page", "country", "device", "query_page"] as const;
export type GscDimensionType = (typeof DIMENSION_TYPES)[number];

/** Row caps per breakdown and run (Search Console returns rows sorted by clicks). */
const DETAIL_CAPS: Record<Exclude<GscDimensionType, "date">, number> = {
  query: 50000,
  page: 25000,
  country: 25000,
  device: 5000,
  query_page: 50000,
};
/** Query x page pairs are only kept for the most recent days to bound storage. */
const QUERY_PAGE_DAYS = 28;
const INSPECTION_DAILY_QUOTA = 2000;
const INSPECTIONS_PER_RUN = 25;

// ---------------------------------------------------------------- sync state
interface RunningSync {
  startedAt: string;
  trigger: string;
}
const running = new Map<number, RunningSync>();
const lastResults = new Map<number, { finishedAt: string; ok: boolean; stats?: Record<string, unknown>; error?: string }>();
const inspectionCounter = new Map<string, number>();

export function gscSyncState(projectId: number) {
  return { running: running.get(projectId) ?? null, lastResult: lastResults.get(projectId) ?? null };
}

export interface SyncOptions {
  days?: number;
  full?: boolean;
  trigger?: string;
  inspect?: boolean;
  log?: (msg: string) => void;
  step?: (name: string, status: "ok" | "skipped" | "failed", detail?: string) => void;
}

async function storeRecords(db: Db, projectId: number, dimensionType: string, start: string, end: string, records: GscDailyRecord[]) {
  // Replace the window for this breakdown so rows that fell out of the row cap do not linger.
  await db.transaction(async (tx) => {
    await tx.run("DELETE FROM gsc_daily WHERE project_id = ? AND dimension_type = ? AND date >= ? AND date <= ?", [projectId, dimensionType, start, end]);
    for (const r of records) {
      await upsert(
        tx,
        "gsc_daily",
        { project_id: projectId, date: r.date, dimension_type: r.dimension_type, key1: r.key1, key2: r.key2, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position, source: "live" },
        ["project_id", "date", "dimension_type", "key1", "key2"],
      );
    }
  });
}

async function quotaUsedToday(db: Db, projectId: number, today: string): Promise<number> {
  const key = `${projectId}:${today}`;
  if (!inspectionCounter.has(key)) {
    const row = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM gsc_url_inspections WHERE project_id = ? AND inspected_at >= ?", [projectId, `${today}T00:00:00`]);
    inspectionCounter.set(key, Number(row?.c ?? 0));
  }
  return inspectionCounter.get(key) ?? 0;
}

function bumpQuota(projectId: number, today: string) {
  const key = `${projectId}:${today}`;
  inspectionCounter.set(key, (inspectionCounter.get(key) ?? 0) + 1);
}

async function saveInspection(db: Db, projectId: number, url: string, result: Record<string, unknown> | null) {
  const rec = mapInspection(url, result);
  await upsert(db, "gsc_url_inspections", { project_id: projectId, ...rec, raw: JSON.stringify(result ?? null), inspected_at: nowIso() }, ["project_id", "url"]);
  return rec;
}

function assertUrlInProject(project: ProjectRow, url: string): string {
  let u: URL;
  try {
    u = new URL(url, project.base_url);
  } catch {
    throw badRequest("Invalid URL");
  }
  const domain = project.domain.replace(/^www\./, "").toLowerCase();
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  if (host !== domain && !host.endsWith(`.${domain}`)) throw badRequest(`URL must belong to ${project.domain}`);
  return u.toString();
}

/** Inspects one URL with the URL Inspection API (quota: 2,000 per day per property). */
export async function inspectProjectUrl(db: Db, projectId: number, rawUrl: string) {
  const project = await loadProject(db, projectId);
  const cfg = await requireIntegration(db, projectId, "gsc");
  const url = assertUrlInProject(project, rawUrl);
  const today = dateInTz(new Date(), project.timezone || "Asia/Karachi");
  if ((await quotaUsedToday(db, projectId, today)) >= INSPECTION_DAILY_QUOTA) {
    throw new AppError(429, "quota_exceeded", "URL Inspection daily quota (2,000) reached. Try again tomorrow.");
  }
  const result = (await inspectUrl(db, projectId, cfg, url)) as Record<string, unknown> | null;
  bumpQuota(projectId, today);
  const rec = await saveInspection(db, projectId, url, result);
  return { ...rec, rich_results: parseJson(rec.rich_results, {}), inspected_at: nowIso() };
}

/** Pulls Search Console data into gsc_daily, gsc_sitemaps and gsc_url_inspections. */
export async function syncGsc(db: Db, projectId: number, opts: SyncOptions = {}): Promise<Record<string, unknown>> {
  if (running.has(projectId)) throw new AppError(409, "sync_running", "A Search Console sync is already running for this project.");
  const project = await loadProject(db, projectId);
  const cfg = await requireIntegration(db, projectId, "gsc");
  running.set(projectId, { startedAt: nowIso(), trigger: opts.trigger ?? "manual" });
  const step = opts.step ?? (() => undefined);
  const log = opts.log ?? (() => undefined);
  const stats: Record<string, unknown> = { property: cfg.site_url };
  try {
    const tz = project.timezone || "Asia/Karachi";
    const today = dateInTz(new Date(), tz);
    const last = await db.get<{ d: string | null }>("SELECT MAX(date) AS d FROM gsc_daily WHERE project_id = ? AND dimension_type = 'date' AND source = 'live'", [projectId]);
    const win = computeSyncWindow({ today, lastStoredDate: last?.d ?? null, full: opts.full, days: opts.days });
    stats.window = win;
    log(`GSC sync ${win.mode}: ${win.startDate}..${win.endDate} (detail from ${win.detailStartDate})`);

    // ---- site totals per day
    const dateRows = await querySearchAnalytics(db, projectId, cfg, { startDate: win.startDate, endDate: win.endDate, dimensions: ["date"], maxRows: 1000 });
    const dateRecords = mapGscRows(dateRows, "date");
    await storeRecords(db, projectId, "date", win.startDate, win.endDate, dateRecords);
    step("site totals", "ok", `${dateRecords.length} days`);
    const rowsByDim: Record<string, number> = { date: dateRecords.length };
    const truncated: string[] = [];

    // ---- per-day breakdowns
    const breakdowns: Array<{ type: Exclude<GscDimensionType, "date">; dims: GscDimension[]; start: string }> = [
      { type: "query", dims: ["date", "query"], start: win.detailStartDate },
      { type: "page", dims: ["date", "page"], start: win.detailStartDate },
      { type: "country", dims: ["date", "country"], start: win.detailStartDate },
      { type: "device", dims: ["date", "device"], start: win.detailStartDate },
      {
        type: "query_page",
        dims: ["date", "query", "page"],
        start: win.detailStartDate > addDays(win.endDate, -(QUERY_PAGE_DAYS - 1)) ? win.detailStartDate : addDays(win.endDate, -(QUERY_PAGE_DAYS - 1)),
      },
    ];
    for (const b of breakdowns) {
      const cap = DETAIL_CAPS[b.type];
      const rows = await querySearchAnalytics(db, projectId, cfg, { startDate: b.start, endDate: win.endDate, dimensions: b.dims, maxRows: cap });
      const recs = mapGscRows(rows, b.type);
      await storeRecords(db, projectId, b.type, b.start, win.endDate, recs);
      rowsByDim[b.type] = recs.length;
      if (rows.length >= cap) truncated.push(b.type);
      step(`${b.type} breakdown`, "ok", `${recs.length} rows${rows.length >= cap ? " (row cap reached)" : ""}`);
    }
    // Drop query x page pairs older than the retention window.
    await db.run("DELETE FROM gsc_daily WHERE project_id = ? AND dimension_type = 'query_page' AND date < ?", [projectId, addDays(win.endDate, -(QUERY_PAGE_DAYS + 6))]);
    stats.rows = rowsByDim;
    stats.truncated = truncated;

    // ---- sitemaps
    try {
      const sitemaps = await listSitemaps(db, projectId, cfg);
      const paths: string[] = [];
      for (const s of sitemaps) {
        if (!s.path) continue;
        paths.push(s.path);
        await upsert(
          db,
          "gsc_sitemaps",
          {
            project_id: projectId,
            path: s.path,
            last_submitted: s.lastSubmitted ?? null,
            last_downloaded: s.lastDownloaded ?? null,
            is_pending: s.isPending ? 1 : 0,
            warnings: Number(s.warnings ?? 0),
            errors: Number(s.errors ?? 0),
            type: s.type ?? null,
            contents: JSON.stringify((s.contents ?? []).map((c) => ({ type: c.type ?? null, submitted: c.submitted !== undefined && c.submitted !== null ? Number(c.submitted) : null, indexed: c.indexed !== undefined && c.indexed !== null ? Number(c.indexed) : null }))),
            synced_at: nowIso(),
          },
          ["project_id", "path"],
        );
      }
      if (paths.length) await db.run(`DELETE FROM gsc_sitemaps WHERE project_id = ? AND path NOT IN (${paths.map(() => "?").join(",")})`, [projectId, ...paths]);
      else await db.run("DELETE FROM gsc_sitemaps WHERE project_id = ?", [projectId]);
      stats.sitemaps = paths.length;
      step("sitemaps", "ok", `${paths.length} sitemaps`);
    } catch (err) {
      step("sitemaps", "failed", (err as Error).message);
      stats.sitemapsError = (err as Error).message;
    }

    // ---- URL inspection of key pages
    if (opts.inspect !== false) {
      const settings = parseJson<Record<string, unknown>>(project.settings, {});
      const urls = keyPageUrls(project.base_url, settings.keyPages).slice(0, INSPECTIONS_PER_RUN);
      let inspected = 0;
      const errors: string[] = [];
      for (const url of urls) {
        if ((await quotaUsedToday(db, projectId, today)) >= INSPECTION_DAILY_QUOTA) {
          errors.push("daily quota reached");
          break;
        }
        try {
          const result = (await inspectUrl(db, projectId, cfg, url)) as Record<string, unknown> | null;
          bumpQuota(projectId, today);
          await saveInspection(db, projectId, url, result);
          inspected++;
        } catch (err) {
          errors.push(`${url}: ${(err as Error).message}`);
        }
      }
      stats.inspections = { inspected, attempted: urls.length, errors: errors.slice(0, 5) };
      step("url inspection", errors.length && !inspected ? "failed" : "ok", `${inspected}/${urls.length} key pages${errors.length ? `, ${errors.length} errors` : ""}`);
    }

    // ---- keyword metrics, recommendations, freshness
    stats.keywordsUpdated = await updateKeywordMetrics(db, projectId);
    step("keyword metrics", "ok", `${stats.keywordsUpdated} tracked keywords matched`);
    stats.recommendations = await generateGscRecommendations(db, projectId);
    step("recommendations", "ok", `${stats.recommendations} active`);
    await setDataSource(db, projectId, GSC_MODULE, "live", { property: cfg.site_url, startDate: win.startDate, endDate: win.endDate, rows: rowsByDim, truncated });
    lastResults.set(projectId, { finishedAt: nowIso(), ok: true, stats });
    return stats;
  } catch (err) {
    const prev = await getDataSource(db, projectId, GSC_MODULE);
    await setDataSource(db, projectId, GSC_MODULE, prev.source, prev.meta, (err as Error).message);
    lastResults.set(projectId, { finishedAt: nowIso(), ok: false, error: (err as Error).message });
    throw err;
  } finally {
    running.delete(projectId);
  }
}

/** Scheduled job entry point (gsc_sync, daily 09:10 Asia/Karachi). */
export async function runScheduledSync(ctx: JobContext): Promise<Record<string, unknown>> {
  await requireIntegration(ctx.db, ctx.project.id, "gsc"); // throws integration_not_configured -> run recorded as skipped
  return syncGsc(ctx.db, ctx.project.id, { trigger: `schedule:${ctx.trigger}`, log: ctx.log, step: ctx.step });
}

// ---------------------------------------------------------------- queries over stored data
export async function latestDate(db: Db, projectId: number, dimensionType: GscDimensionType = "date"): Promise<string | null> {
  const row = await db.get<{ d: string | null }>("SELECT MAX(date) AS d FROM gsc_daily WHERE project_id = ? AND dimension_type = ?", [projectId, dimensionType]);
  return row?.d ?? null;
}

export async function coverage(db: Db, projectId: number, dimensionType: GscDimensionType) {
  const row = await db.get<{ mn: string | null; mx: string | null; c: number }>(
    "SELECT MIN(date) AS mn, MAX(date) AS mx, COUNT(*) AS c FROM gsc_daily WHERE project_id = ? AND dimension_type = ?",
    [projectId, dimensionType],
  );
  return { startDate: row?.mn ?? null, endDate: row?.mx ?? null, rows: Number(row?.c ?? 0) };
}

export async function siteTotals(db: Db, projectId: number, start: string, end: string): Promise<(Totals & { days: number }) | null> {
  const row = await db.get<{ clicks: number; impressions: number; pw: number; days: number }>(
    "SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position * impressions) AS pw, COUNT(*) AS days FROM gsc_daily WHERE project_id = ? AND dimension_type = 'date' AND date >= ? AND date <= ?",
    [projectId, start, end],
  );
  if (!row || !Number(row.days)) return null;
  return { ...totalsFromSums(row.clicks, row.impressions, row.pw), days: Number(row.days) };
}

export interface GroupedQuery {
  dimensionType: GscDimensionType;
  /** Which key column is grouped (key1 for query/page/country/device; key2 for pages of a query). */
  groupKey?: "key1" | "key2";
  startDate: string;
  endDate: string;
  search?: string;
  /** Extra filter on the other key column (exact match). */
  filterKey?: { column: "key1" | "key2"; value: string };
  sort?: string;
  page?: number;
  pageSize?: number;
}

const SORTS: Record<string, string> = { clicks: "clicks", impressions: "impressions", ctr: "ctr", position: "position", key: "k", query: "k", page: "k", country: "k", device: "k" };

function sortSql(sort: string | undefined): string {
  if (!sort) return "ORDER BY clicks DESC, impressions DESC";
  const desc = sort.startsWith("-");
  const col = SORTS[desc ? sort.slice(1) : sort];
  if (!col) return "ORDER BY clicks DESC, impressions DESC";
  // keep NULL positions last in both dialects
  if (col === "position") return `ORDER BY CASE WHEN impressions > 0 THEN 0 ELSE 1 END, position ${desc ? "DESC" : "ASC"}`;
  return `ORDER BY ${col} ${desc ? "DESC" : "ASC"}, k ASC`;
}

function groupedBase(q: GroupedQuery, projectId: number): { sql: string; params: unknown[] } {
  const g = q.groupKey ?? "key1";
  const where = ["project_id = ?", "dimension_type = ?", "date >= ?", "date <= ?"];
  const params: unknown[] = [projectId, q.dimensionType, q.startDate, q.endDate];
  if (q.search) {
    where.push(`LOWER(${g}) LIKE ?`);
    params.push(`%${q.search.toLowerCase()}%`);
  }
  if (q.filterKey) {
    where.push(`${q.filterKey.column} = ?`);
    params.push(q.filterKey.value);
  }
  const sql =
    `SELECT ${g} AS k, SUM(clicks) AS clicks, SUM(impressions) AS impressions, ` +
    `CASE WHEN SUM(impressions) > 0 THEN SUM(clicks) * 1.0 / SUM(impressions) ELSE 0 END AS ctr, ` +
    `CASE WHEN SUM(impressions) > 0 THEN SUM(position * impressions) * 1.0 / SUM(impressions) ELSE NULL END AS position ` +
    `FROM gsc_daily WHERE ${where.join(" AND ")} GROUP BY ${g}`;
  return { sql, params };
}

function toKeyed(r: Record<string, unknown>): KeyedTotals {
  const impressions = Number(r.impressions ?? 0);
  return {
    key: String(r.k ?? ""),
    clicks: Number(r.clicks ?? 0),
    impressions,
    ctr: impressions > 0 ? Number(r.ctr ?? 0) : null,
    position: impressions > 0 && r.position !== null && r.position !== undefined ? Number(r.position) : null,
  };
}

/** All grouped rows (no paging) for analysis. */
export async function groupedAll(db: Db, projectId: number, q: GroupedQuery): Promise<KeyedTotals[]> {
  const { sql, params } = groupedBase(q, projectId);
  const rows = await db.all<Record<string, unknown>>(sql, params);
  return rows.map(toKeyed);
}

export interface GroupedItem {
  key: string;
  clicks: number;
  impressions: number;
  ctr: number | null;
  position: number | null;
  previous: { clicks: number; impressions: number; ctr: number | null; position: number | null } | null;
  change: { clicks: number | null; impressions: number | null; ctrPts: number | null; position: number | null } | null;
}

/** Paginated grouped rows plus previous-period values for the keys on the page. */
export async function groupedPage(db: Db, projectId: number, q: GroupedQuery): Promise<Page<GroupedItem> & { period: { startDate: string; endDate: string }; previousPeriod: { startDate: string; endDate: string } }> {
  const { sql, params } = groupedBase(q, projectId);
  const res = await paginate<Record<string, unknown>>(db, `SELECT * FROM (${sql}) t`, `SELECT COUNT(*) AS c FROM (${sql}) t`, params, q.page ?? 1, q.pageSize ?? 50, sortSql(q.sort));
  const items = res.items.map(toKeyed);
  const prev = previousPeriod(q.startDate, q.endDate);
  const prevMap = new Map<string, KeyedTotals>();
  if (items.length) {
    const g = q.groupKey ?? "key1";
    const base = groupedBase({ ...q, ...prev, search: undefined }, projectId);
    // restrict the previous-period aggregation to the keys on this page
    const keys = items.map((i) => i.key);
    const sqlPrev = base.sql.replace(" GROUP BY ", ` AND ${g} IN (${keys.map(() => "?").join(",")}) GROUP BY `);
    const rows = await db.all<Record<string, unknown>>(sqlPrev, [...base.params, ...keys]);
    for (const r of rows.map(toKeyed)) prevMap.set(r.key, r);
  }
  return {
    ...res,
    period: { startDate: q.startDate, endDate: q.endDate },
    previousPeriod: prev,
    items: items.map((i) => {
      const p = prevMap.get(i.key) ?? null;
      const d = deltas(i, p);
      return {
        key: i.key,
        clicks: i.clicks,
        impressions: i.impressions,
        ctr: round(i.ctr, 4),
        position: round(i.position, 1),
        previous: p ? { clicks: p.clicks, impressions: p.impressions, ctr: round(p.ctr, 4), position: round(p.position, 1) } : null,
        change: d,
      };
    }),
  };
}

export async function timeseries(db: Db, projectId: number, start: string, end: string) {
  const rows = await db.all<{ date: string; clicks: number; impressions: number; ctr: number; position: number }>(
    "SELECT date, clicks, impressions, ctr, position FROM gsc_daily WHERE project_id = ? AND dimension_type = 'date' AND date >= ? AND date <= ? ORDER BY date",
    [projectId, start, end],
  );
  return rows.map((r) => ({ date: r.date, clicks: Number(r.clicks), impressions: Number(r.impressions), ctr: round(Number(r.ctr), 4), position: Number(r.impressions) > 0 ? round(Number(r.position), 1) : null }));
}

// ---------------------------------------------------------------- keyword metrics
/** Updates GSC metrics (last 28 days of data) on keywords that already exist. Never creates keywords. */
export async function updateKeywordMetrics(db: Db, projectId: number): Promise<number> {
  const end = await latestDate(db, projectId, "query");
  const keywords = await db.all<{ id: number; keyword: string }>("SELECT id, keyword FROM keywords WHERE project_id = ?", [projectId]);
  if (!keywords.length) return 0;
  const now = nowIso();
  if (!end) return 0;
  const start = addDays(end, -27);
  const rows = await db.all<{ q: string; clicks: number; impressions: number; pw: number }>(
    "SELECT LOWER(key1) AS q, SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position * impressions) AS pw FROM gsc_daily WHERE project_id = ? AND dimension_type = 'query' AND date >= ? AND date <= ? GROUP BY LOWER(key1)",
    [projectId, start, end],
  );
  const map = new Map(rows.map((r) => [r.q, totalsFromSums(r.clicks, r.impressions, r.pw)]));
  let matched = 0;
  await db.transaction(async (tx) => {
    for (const k of keywords) {
      const t = map.get(k.keyword.trim().toLowerCase());
      if (t) matched++;
      // No row means Search Console reported nothing for this exact query (or it was anonymised / beyond the row cap): store NULL, not zero.
      await tx.run("UPDATE keywords SET gsc_clicks = ?, gsc_impressions = ?, gsc_ctr = ?, gsc_position = ?, updated_at = ? WHERE id = ?", [
        t ? t.clicks : null,
        t ? t.impressions : null,
        t ? round(t.ctr, 4) : null,
        t ? round(t.position, 1) : null,
        now,
        k.id,
      ]);
    }
  });
  return matched;
}

// ---------------------------------------------------------------- opportunities & recommendations
export async function computeOpportunities(db: Db, projectId: number, range?: { startDate: string; endDate: string }, limits = { striking: 50, lowCtr: 25, drops: 20 }) {
  const end = range?.endDate ?? (await latestDate(db, projectId, "date"));
  if (!end) return null;
  const start = range?.startDate ?? addDays(end, -27);
  const prev = previousPeriod(start, end);
  const queries = await groupedAll(db, projectId, { dimensionType: "query", startDate: start, endDate: end });
  const pages = await groupedAll(db, projectId, { dimensionType: "page", startDate: start, endDate: end });
  const prevPages = await groupedAll(db, projectId, { dimensionType: "page", ...prev });
  const queryBaseline = ctrBaseline(queries);
  const pageBaseline = ctrBaseline(pages);
  const striking = findStrikingDistance(queries, { limit: limits.striking });
  // top landing page per striking query (from query x page pairs, last 28 days only)
  const topPages = new Map<string, string>();
  if (striking.length) {
    const qs = striking.map((s) => s.key);
    const rows = await db.all<{ q: string; p: string; c: number; i: number }>(
      `SELECT key1 AS q, key2 AS p, SUM(clicks) AS c, SUM(impressions) AS i FROM gsc_daily WHERE project_id = ? AND dimension_type = 'query_page' AND date >= ? AND date <= ? AND key1 IN (${qs.map(() => "?").join(",")}) GROUP BY key1, key2`,
      [projectId, start, end, ...qs],
    );
    const best = new Map<string, number>();
    for (const r of rows) {
      const i = Number(r.i);
      if (i > (best.get(r.q) ?? -1)) {
        best.set(r.q, i);
        topPages.set(r.q, r.p);
      }
    }
  }
  const now = await siteTotals(db, projectId, start, end);
  const before = await siteTotals(db, projectId, prev.startDate, prev.endDate);
  const pageDrops = findDrops(new Map(pages.map((p) => [p.key, p.clicks])), new Map(prevPages.map((p) => [p.key, p.clicks])), { limit: limits.drops });
  return {
    period: { startDate: start, endDate: end },
    previousPeriod: prev,
    siteTotals: now,
    previousSiteTotals: before,
    siteChange: now ? deltas(now, before) : null,
    ctrBaseline: { queries: queryBaseline, pages: pageBaseline, note: "Site's own CTR per position bucket in this period (not an industry benchmark)." },
    strikingDistance: striking.map((s) => ({ ...s, ctr: round(s.ctr, 4), position: round(s.position, 1), topPage: topPages.get(s.key) ?? null })),
    lowCtrQueries: findLowCtr(queries, queryBaseline, { limit: limits.lowCtr }).map((r) => ({ ...r, ctr: round(r.ctr, 4), position: round(r.position, 1), baselineCtr: round(r.baselineCtr, 4) })),
    lowCtrPages: findLowCtr(pages, pageBaseline, { limit: limits.lowCtr }).map((r) => ({ ...r, ctr: round(r.ctr, 4), position: round(r.position, 1), baselineCtr: round(r.baselineCtr, 4) })),
    pageDrops,
  };
}

const pct = (n: number | null) => (n === null ? "n/a" : `${(n * 100).toFixed(1)}%`);

/** Refreshes GSC-sourced recommendations from stored data; returns the number active. */
export async function generateGscRecommendations(db: Db, projectId: number): Promise<number> {
  const opp = await computeOpportunities(db, projectId, undefined, { striking: 10, lowCtr: 5, drops: 5 });
  const recs: RecommendationInput[] = [];
  if (opp) {
    const period = opp.period;
    for (const s of opp.strikingDistance) {
      recs.push({
        source: "gsc",
        module: "search_console",
        title: `Striking-distance query: "${s.key}" (avg position ${s.position})`,
        detail: `This query ranks just below the top results with ${s.impressions} impressions in ${period.startDate}..${period.endDate}. Strengthen ${s.topPage ?? "the ranking page"}: match the query in the title/H1, expand the section answering it, and add internal links from related product pages.`,
        evidence: { query: s.key, clicks: s.clicks, impressions: s.impressions, ctr: s.ctr, position: s.position, topPage: s.topPage, period },
        priority: s.impressions >= 1000 ? "high" : "medium",
        expectedImpact: "More clicks if the page moves into the top 3; size depends on the final position reached.",
        confidence: "verified",
        fingerprint: `gsc:striking:${s.key.toLowerCase()}`,
      });
    }
    for (const p of opp.lowCtrPages) {
      recs.push({
        source: "gsc",
        module: "search_console",
        title: `Low CTR for ${p.key}`,
        detail: `CTR ${pct(p.ctr)} at average position ${p.position} versus this site's own ${pct(p.baselineCtr)} for positions ${p.bucket}. Rewrite the title and meta description to match search intent; check the snippet and structured data.`,
        evidence: { page: p.key, clicks: p.clicks, impressions: p.impressions, ctr: p.ctr, position: p.position, bucket: p.bucket, siteBaselineCtr: p.baselineCtr, clickGap: p.clickGap, period },
        priority: p.clickGap >= 100 ? "high" : "medium",
        expectedImpact: `About ${p.clickGap} additional clicks per period if CTR reached the site's own baseline for this position.`,
        confidence: "estimated",
        fingerprint: `gsc:low_ctr:page:${p.key}`,
      });
    }
    for (const q of opp.lowCtrQueries) {
      recs.push({
        source: "gsc",
        module: "search_console",
        title: `Low CTR for query "${q.key}"`,
        detail: `CTR ${pct(q.ctr)} at average position ${q.position} versus this site's own ${pct(q.baselineCtr)} for positions ${q.bucket}. Review the ranking page's title and description for this query.`,
        evidence: { query: q.key, clicks: q.clicks, impressions: q.impressions, ctr: q.ctr, position: q.position, bucket: q.bucket, siteBaselineCtr: q.baselineCtr, clickGap: q.clickGap, period },
        priority: "medium",
        expectedImpact: `About ${q.clickGap} additional clicks per period at the site's baseline CTR.`,
        confidence: "estimated",
        fingerprint: `gsc:low_ctr:query:${q.key.toLowerCase()}`,
      });
    }
    const sc = opp.siteChange;
    if (sc && sc.clicks !== null && sc.clicks <= -20 && (opp.previousSiteTotals?.clicks ?? 0) >= 50) {
      recs.push({
        source: "gsc",
        module: "search_console",
        title: `Organic clicks down ${Math.abs(sc.clicks)}% period over period`,
        detail: `Clicks fell from ${opp.previousSiteTotals?.clicks} to ${opp.siteTotals?.clicks}. Check the pages with the largest drops, recent site changes, indexing (URL Inspection) and Search Console manual actions.`,
        evidence: { current: opp.siteTotals, previous: opp.previousSiteTotals, change: sc, period, previousPeriod: opp.previousPeriod },
        priority: sc.clicks <= -40 ? "critical" : "high",
        confidence: "verified",
        fingerprint: "gsc:clicks_drop:site",
      });
    }
    for (const d of opp.pageDrops) {
      recs.push({
        source: "gsc",
        module: "search_console",
        title: `Clicks dropped ${Math.abs(d.changePct)}% on ${d.key}`,
        detail: `Clicks went from ${d.previous} to ${d.current}. Compare the page's queries across both periods, confirm it is still indexed and check for content or template changes.`,
        evidence: { page: d.key, current: d.current, previous: d.previous, changePct: d.changePct, period, previousPeriod: opp.previousPeriod },
        priority: d.previous >= 200 ? "high" : "medium",
        confidence: "verified",
        fingerprint: `gsc:clicks_drop:page:${d.key}`,
      });
    }
  }
  // URL Inspection findings for key pages
  const inspections = await db.all<{ url: string; verdict: string | null; coverage_state: string | null; google_canonical: string | null; user_canonical: string | null; inspected_at: string }>(
    "SELECT url, verdict, coverage_state, google_canonical, user_canonical, inspected_at FROM gsc_url_inspections WHERE project_id = ?",
    [projectId],
  );
  for (const i of inspections) {
    if (i.verdict && i.verdict !== "PASS") {
      recs.push({
        source: "gsc",
        module: "search_console",
        title: `Key page not indexed: ${i.url}`,
        detail: `URL Inspection verdict ${i.verdict}: ${i.coverage_state ?? "no coverage state"}. Fix the cause shown in Search Console and request indexing.`,
        evidence: { url: i.url, verdict: i.verdict, coverageState: i.coverage_state, inspectedAt: i.inspected_at },
        priority: "high",
        confidence: "verified",
        fingerprint: `gsc:not_indexed:${i.url}`,
      });
    }
    if (i.google_canonical && i.user_canonical && i.google_canonical !== i.user_canonical) {
      recs.push({
        source: "gsc",
        module: "search_console",
        title: `Google chose a different canonical for ${i.url}`,
        detail: `Declared canonical ${i.user_canonical}, Google-selected ${i.google_canonical}. Align canonical tags, internal links and sitemap entries on one URL.`,
        evidence: { url: i.url, userCanonical: i.user_canonical, googleCanonical: i.google_canonical, inspectedAt: i.inspected_at },
        priority: "medium",
        confidence: "verified",
        fingerprint: `gsc:canonical_mismatch:${i.url}`,
      });
    }
  }
  for (const r of recs) await upsertRecommendation(db, projectId, r);
  await resolveMissingRecommendations(db, projectId, "gsc", recs.map((r) => r.fingerprint));
  return recs.length;
}

// ---------------------------------------------------------------- status
export async function gscStatus(db: Db, projectId: number) {
  const configured = await isConfigured(db, projectId, "gsc");
  const cfg = await getIntegrationConfig(db, projectId, "gsc");
  const ds = await getDataSource(db, projectId, GSC_MODULE);
  const cov: Record<string, unknown> = {};
  for (const d of DIMENSION_TYPES) cov[d] = await coverage(db, projectId, d);
  const hasData = Number((cov.date as { rows: number }).rows) > 0;
  return {
    configured,
    property: cfg?.site_url ?? null,
    hasData,
    available: hasData,
    reason: hasData ? null : configured ? "Search Console is connected but no data has been synced yet. Run a sync." : "Search Console is not connected. Add credentials on the Integrations page.",
    dataSource: ds,
    coverage: cov,
    sync: gscSyncState(projectId),
    quotas: { urlInspectionPerDay: INSPECTION_DAILY_QUOTA, urlInspectionPerRun: INSPECTIONS_PER_RUN },
  };
}
