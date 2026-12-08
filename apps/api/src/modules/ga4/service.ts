import type { Db } from "../../db/index.js";
import { dateInTz, nowIso, paginate, upsert, type Page } from "../../db/helpers.js";
import { getDataSource, setDataSource } from "../../core/datasources.js";
import { AppError } from "../../core/errors.js";
import { loadProject } from "../../core/request.js";
import { getIntegrationConfig, isConfigured, requireIntegration } from "../../integrations/store.js";
import { runReport } from "../../integrations/ga4.js";
import { resolveMissingRecommendations, upsertRecommendation, type RecommendationInput } from "../recommendations/service.js";
import type { JobContext } from "../automation/scheduler.js";
import { addDays, previousPeriod, round } from "../gsc/analysis.js";
import {
  EVENT_METRICS,
  ORGANIC_FILTER,
  TRAFFIC_METRICS,
  computeGa4Window,
  findNoConversionPages,
  mapEventRows,
  mapTrafficRows,
  merchantLeads,
  sumTraffic,
  trafficDeltas,
  type EventMapping,
  type Ga4DailyRecord,
  type TrafficTotals,
} from "./analysis.js";

export const GA4_MODULE = "ga4";
export const GA4_DIMENSION_TYPES = ["date", "landing_page", "channel", "device", "event"] as const;
export type Ga4DimensionType = (typeof GA4_DIMENSION_TYPES)[number];

interface RunningSync {
  startedAt: string;
  trigger: string;
}
const running = new Map<number, RunningSync>();
const lastResults = new Map<number, { finishedAt: string; ok: boolean; stats?: Record<string, unknown>; error?: string }>();

export function ga4SyncState(projectId: number) {
  return { running: running.get(projectId) ?? null, lastResult: lastResults.get(projectId) ?? null };
}

export interface Ga4SyncOptions {
  days?: number;
  full?: boolean;
  trigger?: string;
  log?: (msg: string) => void;
  step?: (name: string, status: "ok" | "skipped" | "failed", detail?: string) => void;
}

async function storeRecords(db: Db, projectId: number, dimensionType: string, start: string, end: string, records: Ga4DailyRecord[]) {
  await db.transaction(async (tx) => {
    await tx.run("DELETE FROM ga4_daily WHERE project_id = ? AND dimension_type = ? AND date >= ? AND date <= ?", [projectId, dimensionType, start, end]);
    for (const r of records) {
      await upsert(tx, "ga4_daily", { project_id: projectId, ...r, source: "live" }, ["project_id", "date", "dimension_type", "key1", "key2"]);
    }
  });
}

/** Pulls GA4 organic traffic, landing pages, channels, devices and events into ga4_daily. */
export async function syncGa4(db: Db, projectId: number, opts: Ga4SyncOptions = {}): Promise<Record<string, unknown>> {
  if (running.has(projectId)) throw new AppError(409, "sync_running", "A GA4 sync is already running for this project.");
  const project = await loadProject(db, projectId);
  const cfg = await requireIntegration(db, projectId, "ga4");
  running.set(projectId, { startedAt: nowIso(), trigger: opts.trigger ?? "manual" });
  const step = opts.step ?? (() => undefined);
  const log = opts.log ?? (() => undefined);
  const stats: Record<string, unknown> = { property: cfg.property_id };
  try {
    const today = dateInTz(new Date(), project.timezone || "Asia/Karachi");
    const last = await db.get<{ d: string | null }>("SELECT MAX(date) AS d FROM ga4_daily WHERE project_id = ? AND dimension_type = 'date' AND source = 'live'", [projectId]);
    const win = computeGa4Window({ today, lastStoredDate: last?.d ?? null, full: opts.full, days: opts.days });
    stats.window = win;
    log(`GA4 sync ${win.mode}: ${win.startDate}..${win.endDate}`);

    const reports: Array<{ type: Ga4DimensionType; dims: string[]; metrics: readonly string[]; organic: boolean; start: string; limit: number }> = [
      { type: "date", dims: ["date"], metrics: TRAFFIC_METRICS, organic: true, start: win.startDate, limit: 1000 },
      { type: "landing_page", dims: ["date", "landingPage"], metrics: TRAFFIC_METRICS, organic: true, start: win.detailStartDate, limit: 50000 },
      { type: "channel", dims: ["date", "sessionDefaultChannelGroup"], metrics: TRAFFIC_METRICS, organic: false, start: win.startDate, limit: 20000 },
      { type: "device", dims: ["date", "deviceCategory"], metrics: TRAFFIC_METRICS, organic: true, start: win.startDate, limit: 5000 },
      { type: "event", dims: ["date", "eventName"], metrics: EVENT_METRICS, organic: true, start: win.startDate, limit: 50000 },
    ];
    const rowsByDim: Record<string, number> = {};
    const truncated: string[] = [];
    for (const r of reports) {
      const rows = await runReport(db, projectId, cfg, {
        startDate: r.start,
        endDate: win.endDate,
        dimensions: r.dims,
        metrics: [...r.metrics],
        limit: r.limit,
        dimensionFilter: r.organic ? ORGANIC_FILTER : undefined,
      });
      const recs = r.type === "event" ? mapEventRows(rows) : mapTrafficRows(rows, r.type);
      await storeRecords(db, projectId, r.type, r.start, win.endDate, recs);
      rowsByDim[r.type] = recs.length;
      if (rows.length >= r.limit) truncated.push(r.type);
      step(`${r.type}${r.organic ? " (organic)" : ""}`, "ok", `${recs.length} rows${rows.length >= r.limit ? " (row cap reached)" : ""}`);
    }
    stats.rows = rowsByDim;
    stats.truncated = truncated;
    stats.recommendations = await generateGa4Recommendations(db, projectId);
    step("recommendations", "ok", `${stats.recommendations} active`);
    await setDataSource(db, projectId, GA4_MODULE, "live", { property: cfg.property_id, startDate: win.startDate, endDate: win.endDate, rows: rowsByDim, truncated });
    lastResults.set(projectId, { finishedAt: nowIso(), ok: true, stats });
    return stats;
  } catch (err) {
    const prev = await getDataSource(db, projectId, GA4_MODULE);
    await setDataSource(db, projectId, GA4_MODULE, prev.source, prev.meta, (err as Error).message);
    lastResults.set(projectId, { finishedAt: nowIso(), ok: false, error: (err as Error).message });
    throw err;
  } finally {
    running.delete(projectId);
  }
}

/** Scheduled job entry point (ga4_sync, daily 09:20 Asia/Karachi). */
export async function runScheduledSync(ctx: JobContext): Promise<Record<string, unknown>> {
  await requireIntegration(ctx.db, ctx.project.id, "ga4");
  return syncGa4(ctx.db, ctx.project.id, { trigger: `schedule:${ctx.trigger}`, log: ctx.log, step: ctx.step });
}

// ---------------------------------------------------------------- reads
export async function latestDate(db: Db, projectId: number, dimensionType: Ga4DimensionType = "date"): Promise<string | null> {
  const row = await db.get<{ d: string | null }>("SELECT MAX(date) AS d FROM ga4_daily WHERE project_id = ? AND dimension_type = ?", [projectId, dimensionType]);
  return row?.d ?? null;
}

export async function coverage(db: Db, projectId: number, dimensionType: Ga4DimensionType) {
  const row = await db.get<{ mn: string | null; mx: string | null; c: number }>("SELECT MIN(date) AS mn, MAX(date) AS mx, COUNT(*) AS c FROM ga4_daily WHERE project_id = ? AND dimension_type = ?", [projectId, dimensionType]);
  return { startDate: row?.mn ?? null, endDate: row?.mx ?? null, rows: Number(row?.c ?? 0) };
}

type TrafficRow = { sessions: number; active_users: number; new_users: number; engaged_sessions: number; avg_engagement_time: number; key_events: number };

function numRow<T extends Record<string, unknown>>(r: T): TrafficRow {
  return {
    sessions: Number(r.sessions ?? 0),
    active_users: Number(r.active_users ?? 0),
    new_users: Number(r.new_users ?? 0),
    engaged_sessions: Number(r.engaged_sessions ?? 0),
    avg_engagement_time: Number(r.avg_engagement_time ?? 0),
    key_events: Number(r.key_events ?? 0),
  };
}

export async function organicTotals(db: Db, projectId: number, start: string, end: string): Promise<TrafficTotals> {
  const rows = await db.all<Record<string, unknown>>(
    "SELECT sessions, active_users, new_users, engaged_sessions, avg_engagement_time, key_events FROM ga4_daily WHERE project_id = ? AND dimension_type = 'date' AND date >= ? AND date <= ?",
    [projectId, start, end],
  );
  return sumTraffic(rows.map(numRow));
}

export async function eventTotals(db: Db, projectId: number, start: string, end: string) {
  const rows = await db.all<{ e: string; ec: number; ke: number }>(
    "SELECT key1 AS e, SUM(event_count) AS ec, SUM(key_events) AS ke FROM ga4_daily WHERE project_id = ? AND dimension_type = 'event' AND date >= ? AND date <= ? GROUP BY key1",
    [projectId, start, end],
  );
  return rows.map((r) => ({ event: r.e, eventCount: Number(r.ec ?? 0), keyEvents: Number(r.ke ?? 0) }));
}

export async function listMappings(db: Db, projectId: number): Promise<Array<EventMapping & { id: number; created_at: string }>> {
  return db.all("SELECT id, event_name, business_objective, label, is_primary, created_at FROM ga4_event_mappings WHERE project_id = ? ORDER BY is_primary DESC, event_name", [projectId]);
}

export async function summary(db: Db, projectId: number, start: string, end: string) {
  const prev = previousPeriod(start, end);
  const curr = await organicTotals(db, projectId, start, end);
  const before = await organicTotals(db, projectId, prev.startDate, prev.endDate);
  const mappings = await listMappings(db, projectId);
  const leadsNow = merchantLeads(await eventTotals(db, projectId, start, end), mappings);
  const leadsPrev = merchantLeads(await eventTotals(db, projectId, prev.startDate, prev.endDate), mappings);
  const fmt = (t: TrafficTotals) => ({ ...t, engagementRate: round(t.engagementRate, 4), avgEngagementTime: round(t.avgEngagementTime, 1) });
  const d = trafficDeltas(curr, before);
  return {
    period: { startDate: start, endDate: end },
    previousPeriod: prev,
    current: curr.days ? { ...fmt(curr), merchantLeads: leadsNow.total } : null,
    previous: before.days ? { ...fmt(before), merchantLeads: leadsPrev.total } : null,
    deltas: d ? { ...d, merchantLeads: leadsPrev.total ? round(((leadsNow.total - leadsPrev.total) / leadsPrev.total) * 100, 1) : null } : null,
    merchantLeads: { ...leadsNow, definition: "Sum of occurrences, in organic sessions, of events mapped as primary for the merchant_lead objective (see event mappings)." },
  };
}

export async function timeseries(db: Db, projectId: number, start: string, end: string) {
  const rows = await db.all<Record<string, unknown>>(
    "SELECT date, sessions, active_users, new_users, engaged_sessions, engagement_rate, avg_engagement_time, key_events FROM ga4_daily WHERE project_id = ? AND dimension_type = 'date' AND date >= ? AND date <= ? ORDER BY date",
    [projectId, start, end],
  );
  const primary = (await listMappings(db, projectId)).filter((m) => Number(m.is_primary) === 1 && m.business_objective === "merchant_lead").map((m) => m.event_name);
  const leads = new Map<string, number>();
  if (primary.length) {
    const ev = await db.all<{ date: string; c: number }>(
      `SELECT date, SUM(event_count) AS c FROM ga4_daily WHERE project_id = ? AND dimension_type = 'event' AND date >= ? AND date <= ? AND key1 IN (${primary.map(() => "?").join(",")}) GROUP BY date`,
      [projectId, start, end, ...primary],
    );
    for (const e of ev) leads.set(e.date, Number(e.c ?? 0));
  }
  return rows.map((r) => ({
    date: String(r.date),
    sessions: Number(r.sessions),
    activeUsers: Number(r.active_users),
    newUsers: Number(r.new_users),
    engagedSessions: Number(r.engaged_sessions),
    engagementRate: round(Number(r.engagement_rate), 4),
    avgEngagementTime: round(Number(r.avg_engagement_time), 1),
    keyEvents: Number(r.key_events),
    merchantLeads: primary.length ? leads.get(String(r.date)) ?? 0 : null,
  }));
}

export interface GroupedGa4Query {
  dimensionType: Exclude<Ga4DimensionType, "date" | "event">;
  startDate: string;
  endDate: string;
  search?: string;
  sort?: string;
  page?: number;
  pageSize?: number;
}

const SORTS: Record<string, string> = { sessions: "sessions", users: "active_users", activeUsers: "active_users", engagedSessions: "engaged_sessions", engagementRate: "engagement_rate", keyEvents: "key_events", key: "k", page: "k", channel: "k", device: "k" };

function groupedSql(q: GroupedGa4Query, projectId: number, extraKeys?: string[]) {
  const where = ["project_id = ?", "dimension_type = ?", "date >= ?", "date <= ?"];
  const params: unknown[] = [projectId, q.dimensionType, q.startDate, q.endDate];
  if (q.search) {
    where.push("LOWER(key1) LIKE ?");
    params.push(`%${q.search.toLowerCase()}%`);
  }
  if (extraKeys?.length) {
    where.push(`key1 IN (${extraKeys.map(() => "?").join(",")})`);
    params.push(...extraKeys);
  }
  const sql =
    "SELECT key1 AS k, SUM(sessions) AS sessions, SUM(active_users) AS active_users, SUM(new_users) AS new_users, SUM(engaged_sessions) AS engaged_sessions, " +
    "CASE WHEN SUM(sessions) > 0 THEN SUM(engaged_sessions) * 1.0 / SUM(sessions) ELSE NULL END AS engagement_rate, " +
    "CASE WHEN SUM(active_users) > 0 THEN SUM(avg_engagement_time * active_users) * 1.0 / SUM(active_users) ELSE NULL END AS avg_engagement_time, " +
    `SUM(key_events) AS key_events FROM ga4_daily WHERE ${where.join(" AND ")} GROUP BY key1`;
  return { sql, params };
}

function toItem(r: Record<string, unknown>) {
  const sessions = Number(r.sessions ?? 0);
  const keyEvents = Number(r.key_events ?? 0);
  return {
    key: String(r.k ?? ""),
    sessions,
    activeUsers: Number(r.active_users ?? 0),
    newUsers: Number(r.new_users ?? 0),
    engagedSessions: Number(r.engaged_sessions ?? 0),
    engagementRate: r.engagement_rate === null || r.engagement_rate === undefined ? null : round(Number(r.engagement_rate), 4),
    avgEngagementTime: r.avg_engagement_time === null || r.avg_engagement_time === undefined ? null : round(Number(r.avg_engagement_time), 1),
    keyEvents,
    keyEventRate: sessions ? round(keyEvents / sessions, 4) : null,
  };
}

export type Ga4Item = ReturnType<typeof toItem> & { previous: { sessions: number; keyEvents: number } | null; sessionsChangePct: number | null; share?: number | null };

export async function groupedPage(db: Db, projectId: number, q: GroupedGa4Query): Promise<Page<Ga4Item> & { period: { startDate: string; endDate: string }; previousPeriod: { startDate: string; endDate: string } }> {
  const { sql, params } = groupedSql(q, projectId);
  let order = "ORDER BY sessions DESC, k ASC";
  if (q.sort) {
    const desc = q.sort.startsWith("-");
    const col = SORTS[desc ? q.sort.slice(1) : q.sort];
    if (col) order = `ORDER BY ${col} ${desc ? "DESC" : "ASC"}, k ASC`;
  }
  const res = await paginate<Record<string, unknown>>(db, `SELECT * FROM (${sql}) t`, `SELECT COUNT(*) AS c FROM (${sql}) t`, params, q.page ?? 1, q.pageSize ?? 50, order);
  const items = res.items.map(toItem);
  const prev = previousPeriod(q.startDate, q.endDate);
  const prevMap = new Map<string, ReturnType<typeof toItem>>();
  if (items.length) {
    const p = groupedSql({ ...q, ...prev, search: undefined }, projectId, items.map((i) => i.key));
    for (const r of (await db.all<Record<string, unknown>>(p.sql, p.params)).map(toItem)) prevMap.set(r.key, r);
  }
  return {
    ...res,
    period: { startDate: q.startDate, endDate: q.endDate },
    previousPeriod: prev,
    items: items.map((i) => {
      const p = prevMap.get(i.key);
      return { ...i, previous: p ? { sessions: p.sessions, keyEvents: p.keyEvents } : null, sessionsChangePct: p && p.sessions ? round(((i.sessions - p.sessions) / p.sessions) * 100, 1) : null };
    }),
  };
}

export async function groupedAll(db: Db, projectId: number, q: GroupedGa4Query) {
  const { sql, params } = groupedSql(q, projectId);
  return (await db.all<Record<string, unknown>>(`${sql} ORDER BY sessions DESC`, params)).map(toItem);
}

// ---------------------------------------------------------------- recommendations
export async function generateGa4Recommendations(db: Db, projectId: number): Promise<number> {
  const end = await latestDate(db, projectId, "date");
  const recs: RecommendationInput[] = [];
  if (end) {
    const start = addDays(end, -27);
    const prev = previousPeriod(start, end);
    const period = { startDate: start, endDate: end };
    const curr = await organicTotals(db, projectId, start, end);
    const before = await organicTotals(db, projectId, prev.startDate, prev.endDate);
    if (before.days >= 20 && before.sessions >= 200) {
      const change = ((curr.sessions - before.sessions) / before.sessions) * 100;
      if (change <= -25) {
        recs.push({
          source: "ga4",
          module: "analytics",
          title: `Organic sessions down ${Math.abs(round(change, 1) as number)}% period over period`,
          detail: `Organic sessions went from ${before.sessions} to ${curr.sessions}. Cross-check Search Console clicks for the same dates to separate ranking losses from tracking changes (consent banner, tag removal).`,
          evidence: { current: curr.sessions, previous: before.sessions, changePct: round(change, 1), period, previousPeriod: prev },
          priority: change <= -40 ? "critical" : "high",
          confidence: "verified",
          fingerprint: "ga4:organic_sessions_drop",
        });
      }
    }
    const events = await eventTotals(db, projectId, start, end);
    const mappings = await listMappings(db, projectId);
    const totalKeyEvents = events.reduce((s, e) => s + e.keyEvents, 0);
    if (curr.sessions >= 100 && totalKeyEvents === 0) {
      recs.push({
        source: "ga4",
        module: "analytics",
        title: "No key events recorded from organic traffic",
        detail: `${curr.sessions} organic sessions in ${start}..${end} produced no key events. Mark the merchant sign-up / lead event as a key event in GA4 Admin and verify it fires (GTM preview or DebugView).`,
        evidence: { organicSessions: curr.sessions, keyEvents: 0, period },
        priority: "high",
        confidence: "verified",
        fingerprint: "ga4:no_key_events",
      });
    } else {
      const pages = await groupedAll(db, projectId, { dimensionType: "landing_page", startDate: start, endDate: end });
      for (const p of findNoConversionPages(pages.map((x) => ({ page: x.key, sessions: x.sessions, keyEvents: x.keyEvents, engagementRate: x.engagementRate })), { limit: 5 })) {
        recs.push({
          source: "ga4",
          module: "analytics",
          title: `Organic landing page with no key events: ${p.page}`,
          detail: `${p.sessions} organic sessions and 0 key events in ${start}..${end}. Add a clear merchant sign-up / contact call to action and check that the lead form fires the tracked event on this page.`,
          evidence: { page: p.page, sessions: p.sessions, keyEvents: 0, engagementRate: p.engagementRate, period },
          priority: p.sessions >= 500 ? "high" : "medium",
          confidence: "verified",
          fingerprint: `ga4:no_conversions:${p.page}`,
        });
      }
    }
    if (curr.sessions >= 100) {
      const counts = new Map(events.map((e) => [e.event, e.eventCount]));
      for (const m of mappings.filter((x) => Number(x.is_primary) === 1)) {
        if (!counts.get(m.event_name)) {
          recs.push({
            source: "ga4",
            module: "analytics",
            title: `Primary event "${m.event_name}" not recorded`,
            detail: `The event mapped as "${m.label}" had no occurrences in organic sessions in ${start}..${end}. Check that the event name matches what the site sends, or update the mapping.`,
            evidence: { event: m.event_name, label: m.label, organicSessions: curr.sessions, period },
            priority: "medium",
            confidence: "verified",
            fingerprint: `ga4:mapped_event_missing:${m.event_name}`,
          });
        }
      }
    }
  }
  for (const r of recs) await upsertRecommendation(db, projectId, r);
  await resolveMissingRecommendations(db, projectId, "ga4", recs.map((r) => r.fingerprint));
  return recs.length;
}

// ---------------------------------------------------------------- status
export async function ga4Status(db: Db, projectId: number) {
  const configured = await isConfigured(db, projectId, "ga4");
  const cfg = await getIntegrationConfig(db, projectId, "ga4");
  const ds = await getDataSource(db, projectId, GA4_MODULE);
  const cov: Record<string, unknown> = {};
  for (const d of GA4_DIMENSION_TYPES) cov[d] = await coverage(db, projectId, d);
  const hasData = Number((cov.date as { rows: number }).rows) > 0;
  return {
    configured,
    property: cfg?.property_id ?? null,
    hasData,
    available: hasData,
    reason: hasData ? null : configured ? "GA4 is connected but no data has been synced yet. Run a sync." : "GA4 is not connected. Add credentials on the Integrations page.",
    dataSource: ds,
    coverage: cov,
    sync: ga4SyncState(projectId),
  };
}
