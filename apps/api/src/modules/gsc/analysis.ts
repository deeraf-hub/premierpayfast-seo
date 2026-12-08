/**
 * Pure helpers for the Search Console module: date windows, aggregation,
 * opportunity detection and URL Inspection mapping. No I/O here so the logic
 * is unit-testable with hand-built fixtures.
 */

// ---------------------------------------------------------------- dates (YYYY-MM-DD, calendar arithmetic in UTC)
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function diffDays(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);
}

/** Inclusive number of days in [start, end]. */
export function periodLength(start: string, end: string): number {
  return diffDays(start, end) + 1;
}

/** The period of equal length immediately before [start, end]. */
export function previousPeriod(start: string, end: string): { startDate: string; endDate: string } {
  const len = periodLength(start, end);
  return { startDate: addDays(start, -len), endDate: addDays(start, -1) };
}

export function maxDate(a: string, b: string): string {
  return a > b ? a : b;
}

export function minDate(a: string, b: string): string {
  return a < b ? a : b;
}

/** Search Console keeps 16 months of data. */
export const GSC_RETENTION_DAYS = 486;
/** Final (non-fresh) Search Console data typically lags about 3 days. */
export const GSC_LAG_DAYS = 3;
export const GSC_OVERLAP_DAYS = 3;
export const GSC_DETAIL_DAYS_FIRST = 90;

export interface SyncWindow {
  startDate: string;
  endDate: string;
  /** Window for the per-day query/page/country/device breakdowns. */
  detailStartDate: string;
  mode: "full" | "incremental" | "custom";
}

/**
 * Works out which dates to request.
 * - first sync (no stored dates) or `full`: up to 16 months back
 * - incremental: from the last stored date minus a 3-day overlap (late data is revised)
 * - `days`: an explicit number of days back from the end date
 */
export function computeSyncWindow(opts: {
  today: string;
  lastStoredDate: string | null;
  full?: boolean;
  days?: number;
  lagDays?: number;
  retentionDays?: number;
  overlapDays?: number;
  detailDaysFirst?: number;
}): SyncWindow {
  const lag = opts.lagDays ?? GSC_LAG_DAYS;
  const retention = opts.retentionDays ?? GSC_RETENTION_DAYS;
  const overlap = opts.overlapDays ?? GSC_OVERLAP_DAYS;
  const detailFirst = opts.detailDaysFirst ?? GSC_DETAIL_DAYS_FIRST;
  const endDate = addDays(opts.today, -lag);
  const floor = addDays(endDate, -(retention - 1));
  let startDate: string;
  let mode: SyncWindow["mode"];
  if (opts.days) {
    startDate = maxDate(floor, addDays(endDate, -(opts.days - 1)));
    mode = "custom";
  } else if (opts.full || !opts.lastStoredDate) {
    startDate = floor;
    mode = "full";
  } else {
    startDate = maxDate(floor, minDate(endDate, addDays(opts.lastStoredDate, -overlap)));
    mode = "incremental";
  }
  const detailStartDate = mode === "incremental" ? startDate : maxDate(startDate, addDays(endDate, -(detailFirst - 1)));
  return { startDate, endDate, detailStartDate, mode };
}

/**
 * Resolves the reporting range. With no explicit dates the range ends on the
 * latest date that has data (so the Search Console lag does not show as zeros).
 */
export function reportingRange(
  q: { startDate?: string; endDate?: string; days?: number },
  latestDataDate: string | null,
  fallbackToday: string,
  defaultDays = 28,
): { startDate: string; endDate: string } {
  if (q.startDate && q.endDate) {
    return q.startDate <= q.endDate ? { startDate: q.startDate, endDate: q.endDate } : { startDate: q.endDate, endDate: q.startDate };
  }
  const endDate = q.endDate ?? latestDataDate ?? fallbackToday;
  const days = q.days ?? defaultDays;
  return { startDate: q.startDate ?? addDays(endDate, -(days - 1)), endDate };
}

// ---------------------------------------------------------------- aggregation
export interface MetricRow {
  clicks: number;
  impressions: number;
  /** Average position for the row (as reported by Search Console). */
  position: number;
}

export interface Totals {
  clicks: number;
  impressions: number;
  ctr: number | null;
  position: number | null;
}

/**
 * Sums rows. CTR is recomputed from the sums; position is the
 * impression-weighted average of the row positions.
 */
export function aggregate(rows: MetricRow[]): Totals {
  let clicks = 0;
  let impressions = 0;
  let posWeighted = 0;
  for (const r of rows) {
    clicks += r.clicks;
    impressions += r.impressions;
    posWeighted += r.position * r.impressions;
  }
  return {
    clicks,
    impressions,
    ctr: impressions > 0 ? clicks / impressions : null,
    position: impressions > 0 ? posWeighted / impressions : null,
  };
}

/** Converts SQL aggregates (SUM(clicks), SUM(impressions), SUM(position*impressions)) into totals. */
export function totalsFromSums(clicks: unknown, impressions: unknown, posWeighted: unknown): Totals {
  const c = Number(clicks ?? 0);
  const i = Number(impressions ?? 0);
  const p = Number(posWeighted ?? 0);
  return { clicks: c, impressions: i, ctr: i > 0 ? c / i : null, position: i > 0 ? p / i : null };
}

export function pctChange(curr: number | null, prev: number | null): number | null {
  if (curr === null || prev === null || !Number.isFinite(curr) || !Number.isFinite(prev) || prev === 0) return null;
  return round(((curr - prev) / prev) * 100, 1);
}

export function round(n: number | null, digits = 2): number | null {
  if (n === null || !Number.isFinite(n)) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export interface Deltas {
  clicks: number | null;
  impressions: number | null;
  /** Percentage-point change in CTR. */
  ctrPts: number | null;
  /** Positive = moved up (better), negative = moved down. */
  position: number | null;
}

export function deltas(curr: Totals, prev: Totals | null): Deltas | null {
  if (!prev) return null;
  return {
    clicks: pctChange(curr.clicks, prev.clicks),
    impressions: pctChange(curr.impressions, prev.impressions),
    ctrPts: curr.ctr !== null && prev.ctr !== null ? round((curr.ctr - prev.ctr) * 100, 2) : null,
    position: curr.position !== null && prev.position !== null ? round(prev.position - curr.position, 1) : null,
  };
}

// ---------------------------------------------------------------- opportunity detection
export interface KeyedTotals extends Totals {
  key: string;
}

export interface StrikingDistanceOptions {
  minPosition?: number;
  maxPosition?: number;
  minImpressions?: number;
  limit?: number;
}

/** Queries ranking just off page one / below the top 3 with meaningful impressions. */
export function findStrikingDistance(items: KeyedTotals[], opts: StrikingDistanceOptions = {}): KeyedTotals[] {
  const minPos = opts.minPosition ?? 4;
  const maxPos = opts.maxPosition ?? 20;
  const minImp = opts.minImpressions ?? 100;
  return items
    .filter((r) => r.position !== null && r.position >= minPos && r.position <= maxPos && r.impressions >= minImp)
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, opts.limit ?? 50);
}

export type PositionBucket = "1-3" | "4-6" | "7-10" | "11-20" | "21+";

export function positionBucket(position: number): PositionBucket {
  if (position < 3.5) return "1-3";
  if (position < 6.5) return "4-6";
  if (position < 10.5) return "7-10";
  if (position < 20.5) return "11-20";
  return "21+";
}

/**
 * The site's own CTR per position bucket, computed from its data (not an
 * industry curve). Buckets with fewer than `minImpressions` are omitted.
 */
export function ctrBaseline(items: KeyedTotals[], minImpressions = 500): Partial<Record<PositionBucket, number>> {
  const acc = new Map<PositionBucket, { c: number; i: number }>();
  for (const r of items) {
    if (r.position === null || r.impressions <= 0) continue;
    const b = positionBucket(r.position);
    const e = acc.get(b) ?? { c: 0, i: 0 };
    e.c += r.clicks;
    e.i += r.impressions;
    acc.set(b, e);
  }
  const out: Partial<Record<PositionBucket, number>> = {};
  for (const [b, e] of acc) if (e.i >= minImpressions) out[b] = e.c / e.i;
  return out;
}

export interface LowCtrItem extends KeyedTotals {
  bucket: PositionBucket;
  baselineCtr: number;
  /** Clicks that would be gained by reaching the site's baseline CTR for the bucket. */
  clickGap: number;
}

/** Items whose CTR is below `ratio` × the site's own CTR for the same position bucket. */
export function findLowCtr(
  items: KeyedTotals[],
  baseline: Partial<Record<PositionBucket, number>>,
  opts: { minImpressions?: number; ratio?: number; limit?: number } = {},
): LowCtrItem[] {
  const minImp = opts.minImpressions ?? 500;
  const ratio = opts.ratio ?? 0.5;
  const out: LowCtrItem[] = [];
  for (const r of items) {
    if (r.impressions < minImp || r.position === null || r.ctr === null) continue;
    const bucket = positionBucket(r.position);
    const base = baseline[bucket];
    if (base === undefined || base <= 0) continue;
    if (r.ctr < base * ratio) {
      out.push({ ...r, bucket, baselineCtr: base, clickGap: Math.round(r.impressions * base - r.clicks) });
    }
  }
  return out.sort((a, b) => b.clickGap - a.clickGap).slice(0, opts.limit ?? 50);
}

export interface DropItem {
  key: string;
  current: number;
  previous: number;
  change: number;
  changePct: number;
}

/** Keys whose metric fell by at least `minDropPct` percent from a meaningful base. */
export function findDrops(
  current: Map<string, number>,
  previous: Map<string, number>,
  opts: { minPrevious?: number; minDropPct?: number; limit?: number } = {},
): DropItem[] {
  const minPrev = opts.minPrevious ?? 30;
  const minDrop = opts.minDropPct ?? 40;
  const out: DropItem[] = [];
  for (const [key, prev] of previous) {
    if (prev < minPrev) continue;
    const curr = current.get(key) ?? 0;
    const changePct = ((curr - prev) / prev) * 100;
    if (changePct <= -minDrop) out.push({ key, current: curr, previous: prev, change: curr - prev, changePct: round(changePct, 1) as number });
  }
  return out.sort((a, b) => a.change - b.change).slice(0, opts.limit ?? 20);
}

// ---------------------------------------------------------------- API row mapping
export interface GscApiRow {
  keys: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GscDailyRecord {
  date: string;
  dimension_type: string;
  key1: string;
  key2: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

/**
 * Maps Search Analytics rows requested with dimensions [date, ...others] into
 * gsc_daily records. `dimensionType` names the breakdown; key1/key2 take the
 * remaining dimension values.
 */
export function mapGscRows(rows: GscApiRow[], dimensionType: string): GscDailyRecord[] {
  const out: GscDailyRecord[] = [];
  for (const r of rows) {
    const [date, k1 = "", k2 = ""] = r.keys;
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    out.push({
      date,
      dimension_type: dimensionType,
      key1: dimensionType === "date" ? "" : k1,
      key2: k2,
      clicks: Math.round(r.clicks ?? 0),
      impressions: Math.round(r.impressions ?? 0),
      ctr: r.ctr ?? 0,
      position: r.position ?? 0,
    });
  }
  return out;
}

export interface InspectionRecord {
  url: string;
  verdict: string | null;
  coverage_state: string | null;
  indexing_state: string | null;
  robots_state: string | null;
  last_crawl_time: string | null;
  google_canonical: string | null;
  user_canonical: string | null;
  mobile_verdict: string | null;
  rich_results: string;
}

/** Maps a URL Inspection API `inspectionResult` into a table record. */
export function mapInspection(url: string, result: Record<string, unknown> | null): InspectionRecord {
  const idx = (result?.indexStatusResult ?? {}) as Record<string, unknown>;
  const mobile = (result?.mobileUsabilityResult ?? {}) as Record<string, unknown>;
  const rich = (result?.richResultsResult ?? {}) as Record<string, unknown>;
  const detected = Array.isArray(rich.detectedItems) ? (rich.detectedItems as Array<Record<string, unknown>>) : [];
  const str = (v: unknown) => (v === undefined || v === null || v === "" ? null : String(v));
  return {
    url,
    verdict: str(idx.verdict),
    coverage_state: str(idx.coverageState),
    indexing_state: str(idx.indexingState),
    robots_state: str(idx.robotsTxtState),
    last_crawl_time: str(idx.lastCrawlTime),
    google_canonical: str(idx.googleCanonical),
    user_canonical: str(idx.userCanonical),
    mobile_verdict: str(mobile.verdict),
    rich_results: JSON.stringify({
      verdict: str(rich.verdict),
      types: detected.map((d) => String(d.richResultType ?? "")).filter(Boolean),
    }),
  };
}

/** Joins project key-page paths onto the base URL, de-duplicated, absolute URLs kept as-is. */
export function keyPageUrls(baseUrl: string, keyPages: unknown): string[] {
  const list = Array.isArray(keyPages) ? keyPages.map(String) : ["/"];
  const out = new Set<string>();
  for (const p of list) {
    try {
      out.add(new URL(p, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`).toString());
    } catch {
      /* skip malformed */
    }
  }
  return [...out];
}

// ---------------------------------------------------------------- CSV
export function toCsv(header: string[], rows: Array<Record<string, unknown>>): string {
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    // neutralise spreadsheet formula injection
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return "﻿" + [header.join(","), ...rows.map((r) => header.map((h) => esc(r[h])).join(","))].join("\r\n");
}
