import type { Db } from "../../db/index.js";
import { parseJson } from "../../db/helpers.js";
import type { ProjectRow } from "../../core/request.js";
import { isConfigured } from "../../integrations/store.js";
import { scoreGrade } from "../crawler/score.js";
import { assessCwv, type FieldInput } from "../performance/cwv.js";
import { addDays, pctChange, previousComparable, type Period, type ReportType } from "./period.js";

/**
 * Report data snapshot. Every section and metric carries a data status:
 * - verified: measured directly (crawler, Google APIs, PageSpeed, the platform's own records)
 * - estimated: third-party estimates or sampled observations (search volume, backlink index, AI answers)
 * - unavailable: no data, the connection is pending or the module has not run yet
 */
export type DataStatus = "verified" | "estimated" | "unavailable";
export type Cell = string | number | null;

export interface Metric {
  label: string;
  value: Cell;
  previous?: Cell;
  change?: number | null;
  unit?: string;
  status: DataStatus;
  source: string;
  note?: string;
}

export interface Table {
  title: string;
  columns: string[];
  rows: Cell[][];
  note?: string;
}

export interface Section {
  key: string;
  title: string;
  status: DataStatus;
  source: string;
  period: string | null;
  note: string | null;
  metrics: Metric[];
  tables: Table[];
}

export interface ReportSnapshot {
  type: ReportType;
  title: string;
  project: { id: number; name: string; domain: string; baseUrl: string; timezone: string };
  period: Period;
  comparisonPeriod: Period;
  generatedAt: string;
  sections: Section[];
  dataAvailability: Array<{ section: string; status: DataStatus; source: string; note: string | null }>;
  disclaimers: string[];
}

export const REPORT_TYPES: Record<ReportType, { title: string; description: string; sections: string[] }> = {
  executive: {
    title: "Monthly Executive SEO Report",
    description: "Month-over-month summary for management: health score, organic traffic and conversions, rankings by product, competitors, backlinks and priorities.",
    sections: ["summary", "technical", "search_console", "analytics", "keywords", "competitors", "backlinks", "performance", "content", "ai_visibility", "tasks", "recommendations"],
  },
  weekly_seo: {
    title: "Weekly SEO Report",
    description: "Previous Monday to Sunday: issues, search performance, rankings, backlinks, performance, tasks and automation health.",
    sections: ["summary", "technical", "search_console", "analytics", "keywords", "backlinks", "performance", "tasks", "recommendations", "automation"],
  },
  technical_audit: {
    title: "Technical SEO Audit Report",
    description: "Health score breakdown, every open issue with evidence and recommendation, and page performance.",
    sections: ["technical", "technical_issues", "performance", "recommendations"],
  },
  keywords_rankings: {
    title: "Keyword & Rankings Report",
    description: "Tracked keywords, positions and movement, product-wise rankings, Search Console queries and competitor overlap.",
    sections: ["keywords", "keyword_list", "search_console", "competitors"],
  },
  content_calendar: {
    title: "Content Calendar Report",
    description: "Planned and published content for the period, review status and AI search visibility observations.",
    sections: ["content", "ai_visibility", "recommendations"],
  },
  backlinks: {
    title: "Backlink Report",
    description: "Backlink and referring domain growth, new and lost links, anchors and the outreach pipeline.",
    sections: ["backlinks", "backlink_detail", "recommendations"],
  },
  performance: {
    title: "Website Performance Report",
    description: "Core Web Vitals (field) and Lighthouse lab results for key pages, with top opportunities.",
    sections: ["performance", "performance_detail", "recommendations"],
  },
};

const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const round = (v: number | null, d = 1) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);
const pathOf = (u: string) => {
  try {
    const x = new URL(u);
    return x.pathname + x.search;
  } catch {
    return u;
  }
};
const periodLabel = (p: Period) => `${p.start} to ${p.end}`;

function unavailable(key: string, title: string, source: string, note: string, period: Period | null = null): Section {
  return { key, title, status: "unavailable", source, period: period ? periodLabel(period) : null, note, metrics: [], tables: [] };
}

function metric(label: string, value: Cell, status: DataStatus, source: string, extra: Partial<Metric> = {}): Metric {
  return { label, value: value ?? null, status: value === null || value === undefined ? "unavailable" : status, source, ...extra };
}

function compare(label: string, curr: number | null, prev: number | null, status: DataStatus, source: string, extra: Partial<Metric> = {}): Metric {
  return metric(label, curr, status, source, { previous: prev, change: pctChange(curr, prev), ...extra });
}

// ------------------------------------------------------------------ technical
async function technicalSection(db: Db, project: ProjectRow, period: Period): Promise<Section> {
  const crawls = await db.all<Record<string, any>>(
    "SELECT id, mode, status, finished_at, created_at, pages_crawled, issues_count, health_score, score_breakdown FROM crawls WHERE project_id = ? AND health_score IS NOT NULL ORDER BY COALESCE(finished_at, created_at) DESC LIMIT 2",
    [project.id],
  );
  const [latest, prev] = crawls;
  if (!latest) return unavailable("technical", "Technical SEO health", "Crawler", "No completed audit yet.");
  const breakdown = parseJson<{ categories?: Array<{ label: string; weight: number; penaltyPct: number; points: number; issues: number }>; method?: string }>(latest.score_breakdown, {});
  const source = latest.mode === "baseline" ? "Manual inspection (baseline audit)" : `Site crawler (${latest.mode} crawl)`;
  const sev = await db.all<{ severity: string; c: number }>("SELECT severity, COUNT(*) AS c FROM issues WHERE project_id = ? AND status IN ('open','in_progress') GROUP BY severity", [project.id]);
  const bySev: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const r of sev) bySev[r.severity] = Number(r.c);
  const cat = await db.all<{ category: string; c: number }>("SELECT category, COUNT(*) AS c FROM issues WHERE project_id = ? AND status IN ('open','in_progress') GROUP BY category ORDER BY c DESC", [project.id]);
  const resolved = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM issues WHERE project_id = ? AND resolved_at >= ? AND resolved_at < ?", [project.id, period.start, addDays(period.end, 1)]);
  const created = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM issues WHERE project_id = ? AND first_seen_at >= ? AND first_seen_at < ?", [project.id, period.start, addDays(period.end, 1)]);
  const score = num(latest.health_score);
  const blocked = latest.status === "blocked";
  return {
    key: "technical",
    title: "Technical SEO health",
    status: "verified",
    source,
    period: `Audit of ${String(latest.finished_at ?? latest.created_at).slice(0, 10)}`,
    note: [
      breakdown.method ?? "Score = 100 minus weighted penalties per category (indexability, on-page, content, links, technical, structured data/mobile), scaled by the share of pages affected.",
      blocked ? "The latest automated crawl was blocked by the site firewall; figures reflect the last successful audit." : null,
    ].filter(Boolean).join(" "),
    metrics: [
      compare("Health score (0-100)", round(score, 0), round(num(prev?.health_score), 0), "verified", source, { note: score !== null ? `Grade ${scoreGrade(score)}` : undefined }),
      metric("Pages audited", num(latest.pages_crawled), "verified", source),
      metric("Open critical issues", bySev.critical, "verified", "Issue tracker"),
      metric("Open high issues", bySev.high, "verified", "Issue tracker"),
      metric("Open medium issues", bySev.medium, "verified", "Issue tracker"),
      metric("Open low issues", bySev.low, "verified", "Issue tracker"),
      metric("Issues first seen in period", Number(created?.c ?? 0), "verified", "Issue tracker"),
      metric("Issues resolved in period", Number(resolved?.c ?? 0), "verified", "Issue tracker"),
    ],
    tables: [
      ...(breakdown.categories?.length
        ? [{
            title: "Health score breakdown",
            columns: ["Category", "Weight", "Penalty %", "Points", "Issue types"],
            rows: breakdown.categories.map((c) => [c.label, c.weight, round(num(c.penaltyPct), 1), round(num(c.points), 1), c.issues] as Cell[]),
          }]
        : []),
      { title: "Open issues by category", columns: ["Category", "Open issues"], rows: cat.map((c) => [c.category, Number(c.c)]) },
    ],
  };
}

async function technicalIssuesSection(db: Db, project: ProjectRow): Promise<Section> {
  const rows = await db.all<Record<string, any>>(
    "SELECT severity, category, title, url, recommendation, effort, status, first_seen_at FROM issues WHERE project_id = ? AND status IN ('open','in_progress') ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, category, title LIMIT 500",
    [project.id],
  );
  if (!rows.length) return unavailable("technical_issues", "Open technical issues", "Issue tracker", "No open issues.");
  return {
    key: "technical_issues",
    title: "Open technical issues",
    status: "verified",
    source: "Crawler and manual inspection",
    period: null,
    note: "Each issue in the dashboard also carries evidence and suggested code.",
    metrics: [metric("Open issues listed", rows.length, "verified", "Issue tracker")],
    tables: [{
      title: "Issues (most severe first)",
      columns: ["Severity", "Category", "Issue", "URL", "Recommendation", "Effort", "Status", "First seen"],
      rows: rows.map((r) => [r.severity, r.category, r.title, r.url ? pathOf(r.url) : "(site-wide)", r.recommendation, r.effort, r.status, String(r.first_seen_at ?? "").slice(0, 10)]),
    }],
  };
}

// ------------------------------------------------------------------ Search Console
async function gscTotals(db: Db, projectId: number, p: Period) {
  const r = await db.get<{ clicks: number; impressions: number; pw: number; days: number }>(
    "SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position * impressions) AS pw, COUNT(*) AS days FROM gsc_daily WHERE project_id = ? AND dimension_type = 'date' AND date >= ? AND date <= ?",
    [projectId, p.start, p.end],
  );
  if (!r || !Number(r.days)) return null;
  const impressions = Number(r.impressions ?? 0);
  const clicks = Number(r.clicks ?? 0);
  return { clicks, impressions, ctr: impressions ? (clicks / impressions) * 100 : null, position: impressions ? Number(r.pw) / impressions : null, days: Number(r.days) };
}

async function searchConsoleSection(db: Db, project: ProjectRow, period: Period, prevP: Period): Promise<Section> {
  const now = await gscTotals(db, project.id, period);
  if (!now) {
    const configured = await isConfigured(db, project.id, "gsc");
    return unavailable("search_console", "Google Search Console", "Google Search Console", configured ? "No Search Console data stored for this period yet (data lags about 3 days)." : "Connection pending: Google Search Console is not connected.", period);
  }
  const prev = await gscTotals(db, project.id, prevP);
  const src = "Google Search Console";
  const topQ = await db.all<Record<string, any>>(
    "SELECT key1 AS q, SUM(clicks) AS c, SUM(impressions) AS i, SUM(position * impressions) AS pw FROM gsc_daily WHERE project_id = ? AND dimension_type = 'query' AND date >= ? AND date <= ? GROUP BY key1 ORDER BY SUM(clicks) DESC, SUM(impressions) DESC LIMIT 20",
    [project.id, period.start, period.end],
  );
  const topP = await db.all<Record<string, any>>(
    "SELECT key1 AS p, SUM(clicks) AS c, SUM(impressions) AS i, SUM(position * impressions) AS pw FROM gsc_daily WHERE project_id = ? AND dimension_type = 'page' AND date >= ? AND date <= ? GROUP BY key1 ORDER BY SUM(clicks) DESC, SUM(impressions) DESC LIMIT 20",
    [project.id, period.start, period.end],
  );
  const row = (k: string, r: Record<string, any>): Cell[] => [k, Number(r.c), Number(r.i), Number(r.i) ? round((Number(r.c) / Number(r.i)) * 100, 2) : null, Number(r.i) ? round(Number(r.pw) / Number(r.i), 1) : null];
  return {
    key: "search_console",
    title: "Google Search Console",
    status: "verified",
    source: src,
    period: periodLabel(period),
    note: `Compared with ${periodLabel(prevP)}. ${now.days} day(s) of data in the period.`,
    metrics: [
      compare("Organic clicks", now.clicks, prev?.clicks ?? null, "verified", src),
      compare("Impressions", now.impressions, prev?.impressions ?? null, "verified", src),
      compare("CTR %", round(now.ctr, 2), round(prev?.ctr ?? null, 2), "verified", src),
      compare("Average position", round(now.position, 1), round(prev?.position ?? null, 1), "verified", src, { note: "Lower is better." }),
    ],
    tables: [
      ...(topQ.length ? [{ title: "Top queries", columns: ["Query", "Clicks", "Impressions", "CTR %", "Avg position"], rows: topQ.map((r) => row(r.q, r)) }] : []),
      ...(topP.length ? [{ title: "Top pages", columns: ["Page", "Clicks", "Impressions", "CTR %", "Avg position"], rows: topP.map((r) => row(pathOf(r.p), r)) }] : []),
    ],
  };
}

// ------------------------------------------------------------------ GA4
async function ga4Totals(db: Db, projectId: number, p: Period) {
  const r = await db.get<{ s: number; u: number; e: number; k: number; days: number }>(
    "SELECT SUM(sessions) AS s, SUM(active_users) AS u, SUM(engaged_sessions) AS e, SUM(key_events) AS k, COUNT(*) AS days FROM ga4_daily WHERE project_id = ? AND dimension_type = 'date' AND date >= ? AND date <= ?",
    [projectId, p.start, p.end],
  );
  if (!r || !Number(r.days)) return null;
  return { sessions: Number(r.s ?? 0), users: Number(r.u ?? 0), engaged: Number(r.e ?? 0), keyEvents: Number(r.k ?? 0), days: Number(r.days) };
}

async function analyticsSection(db: Db, project: ProjectRow, period: Period, prevP: Period): Promise<Section> {
  const now = await ga4Totals(db, project.id, period);
  if (!now) {
    const configured = await isConfigured(db, project.id, "ga4");
    return unavailable("analytics", "Google Analytics 4 (organic search)", "Google Analytics 4", configured ? "No GA4 data stored for this period yet." : "Connection pending: Google Analytics 4 is not connected.", period);
  }
  const prev = await ga4Totals(db, project.id, prevP);
  const src = "Google Analytics 4";
  const mappings = await db.all<{ event_name: string; label: string; is_primary: number }>("SELECT event_name, label, is_primary FROM ga4_event_mappings WHERE project_id = ? ORDER BY is_primary DESC, label", [project.id]);
  const evRows: Cell[][] = [];
  let primaryNow: number | null = null;
  let primaryPrev: number | null = null;
  for (const m of mappings) {
    const q = "SELECT SUM(event_count) AS ec FROM ga4_daily WHERE project_id = ? AND dimension_type = 'event' AND key1 = ? AND date >= ? AND date <= ?";
    const a = await db.get<{ ec: number | null }>(q, [project.id, m.event_name, period.start, period.end]);
    const b = await db.get<{ ec: number | null }>(q, [project.id, m.event_name, prevP.start, prevP.end]);
    const cur = num(a?.ec);
    const prv = num(b?.ec);
    if (m.is_primary) {
      primaryNow = (primaryNow ?? 0) + (cur ?? 0);
      primaryPrev = (primaryPrev ?? 0) + (prv ?? 0);
    }
    evRows.push([m.label, m.event_name, m.is_primary ? "yes" : "no", cur, prv, pctChange(cur, prv)]);
  }
  const channels = await db.all<{ k: string; s: number }>("SELECT key1 AS k, SUM(sessions) AS s FROM ga4_daily WHERE project_id = ? AND dimension_type = 'channel' AND date >= ? AND date <= ? GROUP BY key1 ORDER BY SUM(sessions) DESC LIMIT 12", [project.id, period.start, period.end]);
  const landing = await db.all<{ k: string; s: number; ke: number }>("SELECT key1 AS k, SUM(sessions) AS s, SUM(key_events) AS ke FROM ga4_daily WHERE project_id = ? AND dimension_type = 'landing_page' AND date >= ? AND date <= ? GROUP BY key1 ORDER BY SUM(sessions) DESC LIMIT 15", [project.id, period.start, period.end]);
  const hasEvents = evRows.some((r) => r[3] !== null);
  return {
    key: "analytics",
    title: "Google Analytics 4 (organic search)",
    status: "verified",
    source: src,
    period: periodLabel(period),
    note: `Organic search sessions only. Compared with ${periodLabel(prevP)}.`,
    metrics: [
      compare("Organic sessions", now.sessions, prev?.sessions ?? null, "verified", src),
      compare("Organic active users", now.users, prev?.users ?? null, "verified", src),
      compare("Engaged sessions", now.engaged, prev?.engaged ?? null, "verified", src),
      compare("Key events (organic)", now.keyEvents, prev?.keyEvents ?? null, "verified", src),
      hasEvents ? compare("Merchant lead conversions (primary events)", primaryNow, primaryPrev, "verified", src) : metric("Merchant lead conversions (primary events)", null, "unavailable", src, { note: "No events recorded for the mapped primary event names." }),
    ],
    tables: [
      ...(evRows.length ? [{ title: "Conversion events (key event mapping)", columns: ["Objective", "Event", "Primary", "Count", "Previous", "Change %"], rows: evRows }] : []),
      ...(channels.length ? [{ title: "Sessions by channel (all traffic)", columns: ["Channel", "Sessions"], rows: channels.map((c) => [c.k, Number(c.s)] as Cell[]) }] : []),
      ...(landing.length ? [{ title: "Top organic landing pages", columns: ["Landing page", "Sessions", "Key events"], rows: landing.map((l) => [pathOf(l.k), Number(l.s), Number(l.ke)] as Cell[]) }] : []),
    ],
  };
}

// ------------------------------------------------------------------ keywords
async function keywordsSection(db: Db, project: ProjectRow, period: Period, full: boolean): Promise<Section[]> {
  const kws = await db.all<Record<string, any>>(
    "SELECT keyword, product, intent, volume, volume_source, difficulty, current_position, previous_position, current_url, gsc_clicks, gsc_impressions, gsc_position, is_tracked, is_seed FROM keywords WHERE project_id = ? AND (is_tracked = 1 OR is_seed = 1) ORDER BY COALESCE(current_position, 999), keyword",
    [project.id],
  );
  if (!kws.length) return [unavailable("keywords", "Keywords & rankings", "Keyword tracker", "No tracked keywords.")];
  const rankSrc = await db.get<{ source: string; d: string }>("SELECT source, MAX(check_date) AS d FROM rank_snapshots WHERE project_id = ? GROUP BY source ORDER BY MAX(check_date) DESC LIMIT 1", [project.id]);
  const ranked = kws.filter((k) => num(k.current_position) !== null);
  const rankStatus: DataStatus = ranked.length ? "verified" : "unavailable";
  const rankSource = rankSrc ? `Rank checks (${rankSrc.source}, last ${rankSrc.d})` : "Rank checks (none run yet)";
  const positions = ranked.map((k) => Number(k.current_position));
  const improved = ranked.filter((k) => num(k.previous_position) !== null && Number(k.current_position) < Number(k.previous_position));
  const declined = ranked.filter((k) => num(k.previous_position) !== null && Number(k.current_position) > Number(k.previous_position));
  const withVolume = kws.filter((k) => num(k.volume) !== null).length;

  const products = new Map<string, Record<string, any>[]>();
  for (const k of kws) products.set(k.product || "(unassigned)", [...(products.get(k.product || "(unassigned)") ?? []), k]);
  const productRows: Cell[][] = Array.from(products.entries()).map(([p, list]) => {
    const r = list.filter((k) => num(k.current_position) !== null);
    return [p, list.length, r.length, r.filter((k) => Number(k.current_position) <= 10).length, r.length ? round(r.reduce((a, k) => a + Number(k.current_position), 0) / r.length, 1) : null];
  });
  const movers = ranked
    .filter((k) => num(k.previous_position) !== null && Number(k.previous_position) !== Number(k.current_position))
    .sort((a, b) => Math.abs(Number(b.previous_position) - Number(b.current_position)) - Math.abs(Number(a.previous_position) - Number(a.current_position)))
    .slice(0, 15);

  const main: Section = {
    key: "keywords",
    title: "Keywords & rankings",
    status: rankStatus === "verified" ? "verified" : "unavailable",
    source: rankSource,
    period: periodLabel(period),
    note: ranked.length
      ? "Positions come from rank checks and Search Console. Search volume is a third-party estimate."
      : "No ranking positions recorded yet: rank tracking needs DataForSEO or Search Console data. Volume, difficulty and CPC are shown only when a provider returned them.",
    metrics: [
      metric("Tracked keywords", kws.length, "verified", "Keyword tracker"),
      metric("Keywords with a ranking", ranked.length ? ranked.length : null, rankStatus, rankSource),
      metric("Top 3 positions", ranked.length ? positions.filter((p) => p <= 3).length : null, rankStatus, rankSource),
      metric("Top 10 positions", ranked.length ? positions.filter((p) => p <= 10).length : null, rankStatus, rankSource),
      metric("Average position (ranked keywords)", positions.length ? round(positions.reduce((a, b) => a + b, 0) / positions.length, 1) : null, rankStatus, rankSource),
      metric("Improved since previous check", ranked.length ? improved.length : null, rankStatus, rankSource),
      metric("Declined since previous check", ranked.length ? declined.length : null, rankStatus, rankSource),
      metric("Keywords with search volume data", withVolume, withVolume ? "estimated" : "unavailable", "DataForSEO (estimate)", { note: withVolume < kws.length ? `${kws.length - withVolume} keyword(s) have no volume data (unavailable, not zero).` : undefined }),
    ],
    tables: [
      { title: "Rankings by product", columns: ["Product", "Keywords", "Ranking", "Top 10", "Avg position"], rows: productRows },
      ...(movers.length ? [{ title: "Biggest movers", columns: ["Keyword", "Product", "Previous", "Current", "Change"], rows: movers.map((k) => [k.keyword, k.product, Number(k.previous_position), Number(k.current_position), Number(k.previous_position) - Number(k.current_position)] as Cell[]) }] : []),
    ],
  };
  if (!full) return [main];
  const list: Section = {
    key: "keyword_list",
    title: "Tracked keyword list",
    status: "verified",
    source: "Keyword tracker",
    period: null,
    note: "Blank cells mean the data is unavailable, not zero.",
    metrics: [],
    tables: [{
      title: "Keywords",
      columns: ["Keyword", "Product", "Intent", "Volume (est.)", "Difficulty (est.)", "Position", "Previous", "Ranking URL", "GSC clicks", "GSC impressions"],
      rows: kws.map((k) => [k.keyword, k.product, k.intent, num(k.volume), num(k.difficulty), num(k.current_position), num(k.previous_position), k.current_url ? pathOf(k.current_url) : null, num(k.gsc_clicks), num(k.gsc_impressions)]),
    }],
  };
  return [main, list];
}

// ------------------------------------------------------------------ competitors
async function competitorsSection(db: Db, project: ProjectRow): Promise<Section> {
  const comps = await db.all<Record<string, any>>("SELECT id, name, domain, type, metrics, metrics_source, last_analyzed_at FROM competitors WHERE project_id = ? AND is_active = 1 ORDER BY name", [project.id]);
  if (!comps.length) return unavailable("competitors", "Competitor intelligence", "Competitor tracker", "No competitors configured.");
  const rows: Cell[][] = [];
  let anyMetrics = false;
  for (const c of comps) {
    const m = parseJson<Record<string, any>>(c.metrics, {});
    const kw = await db.get<{ n: number; top10: number; overlap: number }>(
      "SELECT COUNT(*) AS n, SUM(CASE WHEN position <= 10 THEN 1 ELSE 0 END) AS top10, SUM(CASE WHEN our_position IS NOT NULL THEN 1 ELSE 0 END) AS overlap FROM competitor_keywords WHERE competitor_id = ?",
      [c.id],
    );
    const organicKw = num(m.organic_keywords ?? m.organicKeywords);
    if (organicKw !== null || Number(kw?.n ?? 0) > 0) anyMetrics = true;
    rows.push([c.name, c.domain, c.type, organicKw, num(m.organic_etv ?? m.organicEtv), Number(kw?.n ?? 0) || null, Number(kw?.top10 ?? 0) || null, Number(kw?.overlap ?? 0) || null, c.last_analyzed_at ? String(c.last_analyzed_at).slice(0, 10) : null]);
  }
  return {
    key: "competitors",
    title: "Competitor intelligence",
    status: anyMetrics ? "estimated" : "unavailable",
    source: "DataForSEO Labs (estimates)",
    period: null,
    note: anyMetrics
      ? "Competitor metrics are third-party estimates. Movements need at least two weekly competitor refreshes."
      : "Competitor metrics unavailable until DataForSEO is connected and the weekly competitor refresh has run. No figures are estimated without data.",
    metrics: [metric("Competitors tracked", comps.length, "verified", "Competitor tracker")],
    tables: [{ title: "Competitors", columns: ["Name", "Domain", "Type", "Organic keywords (est.)", "Organic traffic value (est.)", "Shared keywords tracked", "Their top 10", "We also rank", "Last analysed"], rows }],
  };
}

// ------------------------------------------------------------------ backlinks
async function backlinksSection(db: Db, project: ProjectRow, period: Period, detail: boolean): Promise<Section[]> {
  const latest = await db.get<Record<string, any>>("SELECT * FROM backlink_snapshots WHERE project_id = ? AND check_date <= ? ORDER BY check_date DESC LIMIT 1", [project.id, period.end]);
  if (!latest) {
    const configured = await isConfigured(db, project.id, "dataforseo");
    return [unavailable("backlinks", "Backlinks", "DataForSEO Backlinks", configured ? "No backlink check has run yet." : "Connection pending: DataForSEO is not connected, so backlink data is unavailable.", period)];
  }
  const prev = await db.get<Record<string, any>>("SELECT * FROM backlink_snapshots WHERE project_id = ? AND check_date < ? ORDER BY check_date DESC LIMIT 1", [project.id, period.start]);
  const src = "DataForSEO Backlinks index (estimate)";
  const newIn = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM backlinks WHERE project_id = ? AND first_seen >= ? AND first_seen < ?", [project.id, period.start, addDays(period.end, 1)]);
  const lost = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM backlinks WHERE project_id = ? AND status = 'lost'", [project.id]);
  const pipeline = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM link_opportunities WHERE project_id = ? GROUP BY status", [project.id]);
  const main: Section = {
    key: "backlinks",
    title: "Backlinks",
    status: "estimated",
    source: src,
    period: periodLabel(period),
    note: `Latest check ${latest.check_date}${prev ? `, compared with ${prev.check_date}` : ""}. Third-party link indexes never see every link.`,
    metrics: [
      compare("Total backlinks", num(latest.total_backlinks), num(prev?.total_backlinks), "estimated", src),
      compare("Referring domains", num(latest.referring_domains), num(prev?.referring_domains), "estimated", src),
      compare("Domain rank (provider scale)", num(latest.domain_rank), num(prev?.domain_rank), "estimated", src),
      metric("Broken backlinks", num(latest.broken_backlinks), "estimated", src),
      metric("Links first seen in period", Number(newIn?.c ?? 0), "estimated", src),
      metric("Links marked lost (stored)", Number(lost?.c ?? 0), "estimated", src),
    ],
    tables: pipeline.length ? [{ title: "Outreach pipeline", columns: ["Status", "Opportunities"], rows: pipeline.map((p) => [p.status, Number(p.c)] as Cell[]) }] : [],
  };
  if (!detail) return [main];
  const domains = await db.all<Record<string, any>>(
    "SELECT source_domain AS d, COUNT(*) AS n, SUM(is_dofollow) AS f, MAX(domain_rank) AS r FROM backlinks WHERE project_id = ? AND status = 'active' GROUP BY source_domain ORDER BY MAX(domain_rank) DESC LIMIT 30",
    [project.id],
  );
  const anchors = parseJson<Array<{ anchor: string; backlinks: number; referring_domains: number }>>(latest.anchors, []);
  return [main, {
    key: "backlink_detail",
    title: "Backlink detail",
    status: "estimated",
    source: src,
    period: null,
    note: null,
    metrics: [],
    tables: [
      { title: "Top referring domains", columns: ["Domain", "Links", "Dofollow", "Provider rank"], rows: domains.map((d) => [d.d, Number(d.n), Number(d.f ?? 0), num(d.r)]) },
      { title: "Top anchors", columns: ["Anchor", "Backlinks", "Referring domains"], rows: anchors.slice(0, 20).map((a) => [a.anchor || "(empty)", a.backlinks, a.referring_domains]) },
    ],
  }];
}

// ------------------------------------------------------------------ performance
async function performanceSection(db: Db, project: ProjectRow, detail: boolean): Promise<Section[]> {
  const rows = await db.all<Record<string, any>>(
    "SELECT * FROM performance_runs WHERE id IN (SELECT MAX(id) FROM performance_runs WHERE project_id = ? AND error IS NULL GROUP BY url, strategy) ORDER BY url, strategy",
    [project.id],
  );
  if (!rows.length) return [unavailable("performance", "Website performance", "PageSpeed Insights", "No PageSpeed tests have completed yet.")];
  const assessed = rows.map((r) => ({ r, a: assessCwv({ lcpMs: num(r.lcp_ms), fcpMs: num(r.fcp_ms), cls: num(r.cls), tbtMs: num(r.tbt_ms), speedIndexMs: num(r.speed_index_ms) }, parseJson<FieldInput | null>(r.field_data, null)) }));
  const mobile = assessed.filter((x) => x.r.strategy === "mobile");
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const fieldKnown = assessed.filter((x) => x.a.fieldStatus !== "unavailable");
  const main: Section = {
    key: "performance",
    title: "Website performance",
    status: "verified",
    source: "Google PageSpeed Insights",
    period: `Latest tests up to ${String(rows.map((r) => r.checked_at).sort().pop()).slice(0, 10)}`,
    note: "Field data (Chrome UX Report, real users) decides Core Web Vitals pass/fail. Lab data (Lighthouse) is a single simulated load used for diagnosis.",
    metrics: [
      metric("Page tests", rows.length, "verified", "PageSpeed Insights"),
      metric("Average mobile performance score (lab)", avg(mobile.map((x) => num(x.r.performance_score)).filter((v): v is number => v !== null)), "verified", "Lighthouse lab"),
      metric("Tests passing Core Web Vitals (field)", fieldKnown.length ? fieldKnown.filter((x) => x.a.fieldStatus === "pass").length : null, "verified", "Chrome UX Report", { note: fieldKnown.length ? `${fieldKnown.length} test(s) had field data` : "No field data available for the tested pages." }),
      metric("Tests failing Core Web Vitals (field)", fieldKnown.length ? fieldKnown.filter((x) => x.a.fieldStatus === "fail").length : null, "verified", "Chrome UX Report"),
    ],
    tables: [{
      title: "Latest results by page",
      columns: ["Page", "Device", "Score (lab)", "LCP lab (s)", "CLS lab", "TBT lab (ms)", "CWV (field)", "Field scope"],
      rows: assessed.map(({ r, a }) => [pathOf(r.url), r.strategy, num(r.performance_score), num(r.lcp_ms) !== null ? round(Number(r.lcp_ms) / 1000, 2) : null, num(r.cls) !== null ? round(Number(r.cls), 3) : null, num(r.tbt_ms) !== null ? Math.round(Number(r.tbt_ms)) : null, a.fieldStatus, a.fieldScope ?? "none"]),
    }],
  };
  if (!detail) return [main];
  const opp = new Map<string, { title: string; pages: Set<string>; max: number }>();
  for (const r of rows) {
    for (const o of parseJson<Array<{ id: string; title: string; savingsMs: number | null }>>(r.opportunities, [])) {
      const e = opp.get(o.id) ?? { title: o.title, pages: new Set<string>(), max: 0 };
      e.pages.add(r.url);
      e.max = Math.max(e.max, o.savingsMs ?? 0);
      opp.set(o.id, e);
    }
  }
  const fieldRows = assessed.filter((x) => x.a.fieldStatus !== "unavailable").map(({ r, a }) => {
    const f = (k: string) => a.metrics.find((m) => m.key === k)?.field;
    return [pathOf(r.url), r.strategy, a.fieldScope, f("lcp")?.value ?? null, f("inp")?.value ?? null, f("cls")?.value ?? null, a.fieldStatus] as Cell[];
  });
  return [main, {
    key: "performance_detail",
    title: "Performance detail",
    status: "verified",
    source: "Google PageSpeed Insights",
    period: null,
    note: "Savings are Lighthouse estimates per page.",
    metrics: [],
    tables: [
      ...(fieldRows.length ? [{ title: "Field data (75th percentile)", columns: ["Page", "Device", "Scope", "LCP (ms)", "INP (ms)", "CLS", "Status"], rows: fieldRows }] : []),
      { title: "Top opportunities (lab)", columns: ["Opportunity", "Pages affected", "Max savings (ms)"], rows: Array.from(opp.values()).sort((a, b) => b.max - a.max).slice(0, 15).map((o) => [o.title, o.pages.size, Math.round(o.max)]) },
    ],
  }];
}

// ------------------------------------------------------------------ content, AI visibility, tasks, recs, automation
async function contentSection(db: Db, project: ProjectRow, period: Period, full: boolean): Promise<Section> {
  const items = await db.all<Record<string, any>>(
    "SELECT publish_date, title, target_keyword, product, format, priority, assignee_team, review_status, publish_status FROM calendar_items WHERE project_id = ? AND publish_date >= ? AND publish_date <= ? ORDER BY publish_date",
    [project.id, period.start, period.end],
  );
  const drafts = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM content_items WHERE project_id = ? GROUP BY status", [project.id]);
  if (!items.length && !drafts.length) return unavailable("content", "Content calendar", "Content planner", "No calendar items or content drafts for this period.", period);
  const by = (k: string) => {
    const m = new Map<string, number>();
    for (const i of items) m.set(i[k] ?? "(none)", (m.get(i[k] ?? "(none)") ?? 0) + 1);
    return Array.from(m.entries()).map(([a, b]) => [a, b] as Cell[]);
  };
  return {
    key: "content",
    title: "Content calendar",
    status: "verified",
    source: "Content planner",
    period: periodLabel(period),
    note: "AI-generated content stays a draft until a human approves it.",
    metrics: [
      metric("Calendar items in period", items.length, "verified", "Content planner"),
      metric("Published", items.filter((i) => i.publish_status === "published").length, "verified", "Content planner"),
      metric("Content drafts awaiting approval", drafts.filter((d) => ["draft", "in_review", "pending_approval", "review"].includes(d.status)).reduce((a, d) => a + Number(d.c), 0), "verified", "Content library"),
    ],
    tables: [
      { title: "Calendar items by publish status", columns: ["Status", "Items"], rows: by("publish_status") },
      { title: "Content library by status", columns: ["Status", "Items"], rows: drafts.map((d) => [d.status, Number(d.c)]) },
      ...(items.length ? [{ title: "Calendar", columns: ["Date", "Title", "Keyword", "Product", "Format", "Priority", "Team", "Review", "Publish"], rows: items.slice(0, full ? 500 : 30).map((i) => [i.publish_date, i.title, i.target_keyword, i.product, i.format, i.priority, i.assignee_team, i.review_status, i.publish_status] as Cell[]) }] : []),
    ],
  };
}

async function aiVisibilitySection(db: Db, project: ProjectRow, period: Period): Promise<Section> {
  const rows = await db.all<{ engine: string; n: number; m: number; c: number }>(
    "SELECT engine, COUNT(*) AS n, SUM(brand_mentioned) AS m, SUM(brand_cited) AS c FROM ai_visibility_checks WHERE project_id = ? AND checked_at >= ? AND checked_at < ? GROUP BY engine",
    [project.id, period.start, addDays(period.end, 1)],
  );
  if (!rows.length) return unavailable("ai_visibility", "AI search visibility", "AI visibility checks", "No AI answer samples were recorded in this period.", period);
  const total = rows.reduce((a, r) => a + Number(r.n), 0);
  return {
    key: "ai_visibility",
    title: "AI search visibility",
    status: "estimated",
    source: "Sampled AI answers",
    period: periodLabel(period),
    note: "Observations from sampled AI answers. Answers vary between runs and users, so treat these as indicators, not measurements.",
    metrics: [
      metric("Answers sampled", total, "estimated", "Sampled AI answers"),
      metric("Brand mentioned", rows.reduce((a, r) => a + Number(r.m ?? 0), 0), "estimated", "Sampled AI answers"),
      metric("Brand cited with a link", rows.reduce((a, r) => a + Number(r.c ?? 0), 0), "estimated", "Sampled AI answers"),
    ],
    tables: [{ title: "By engine", columns: ["Engine", "Samples", "Mentioned", "Cited"], rows: rows.map((r) => [r.engine, Number(r.n), Number(r.m ?? 0), Number(r.c ?? 0)]) }],
  };
}

async function tasksSection(db: Db, project: ProjectRow, period: Period, today: string): Promise<Section> {
  const st = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM tasks WHERE project_id = ? GROUP BY status", [project.id]);
  const total = st.reduce((a, s) => a + Number(s.c), 0);
  if (!total) return unavailable("tasks", "Tasks & team assignments", "Task manager", "No tasks yet.");
  const overdue = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND due_date IS NOT NULL AND due_date < ? AND status NOT IN ('done','rejected','approved')", [project.id, today]);
  const created = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND created_at >= ? AND created_at < ?", [project.id, period.start, addDays(period.end, 1)]);
  const done = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND completed_at >= ? AND completed_at < ?", [project.id, period.start, addDays(period.end, 1)]);
  const team = await db.all<{ team: string | null; open: number; c: number }>(
    "SELECT team, SUM(CASE WHEN status NOT IN ('done','rejected') THEN 1 ELSE 0 END) AS open, COUNT(*) AS c FROM tasks WHERE project_id = ? GROUP BY team ORDER BY team",
    [project.id],
  );
  const pending = st.filter((s) => !["done", "rejected"].includes(s.status)).reduce((a, s) => a + Number(s.c), 0);
  return {
    key: "tasks",
    title: "Tasks & team assignments",
    status: "verified",
    source: "Task manager",
    period: periodLabel(period),
    note: null,
    metrics: [
      metric("Pending tasks", pending, "verified", "Task manager"),
      metric("Overdue tasks", Number(overdue?.c ?? 0), "verified", "Task manager"),
      metric("Created in period", Number(created?.c ?? 0), "verified", "Task manager"),
      metric("Completed in period", Number(done?.c ?? 0), "verified", "Task manager"),
    ],
    tables: [
      { title: "Tasks by status", columns: ["Status", "Tasks"], rows: st.map((s) => [s.status, Number(s.c)]) },
      { title: "Tasks by team", columns: ["Team", "Open", "Total"], rows: team.map((t) => [t.team ?? "(unassigned)", Number(t.open ?? 0), Number(t.c)]) },
    ],
  };
}

async function recommendationsSection(db: Db, project: ProjectRow, modules: string[] | null): Promise<Section> {
  const filter = modules?.length ? `AND module IN (${modules.map(() => "?").join(",")})` : "";
  const recs = await db.all<Record<string, any>>(
    `SELECT title, module, priority, confidence, expected_impact, task_id FROM recommendations WHERE project_id = ? AND status = 'open' ${filter} ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, updated_at DESC LIMIT 25`,
    [project.id, ...(modules ?? [])],
  );
  if (!recs.length) return unavailable("recommendations", "Priority recommendations", "Recommendation engine", "No open recommendations.");
  return {
    key: "recommendations",
    title: "Priority recommendations",
    status: "verified",
    source: "Recommendation engine",
    period: null,
    note: "Confidence: verified = backed by measured evidence; estimated = based on estimates; hypothesis = needs validation.",
    metrics: [metric("Open recommendations listed", recs.length, "verified", "Recommendation engine")],
    tables: [{ title: "Recommendations", columns: ["Priority", "Recommendation", "Module", "Confidence", "Expected impact", "Task"], rows: recs.map((r) => [r.priority, r.title, r.module, r.confidence, r.expected_impact, r.task_id ? `#${r.task_id}` : "none"]) }],
  };
}

async function automationSection(db: Db, project: ProjectRow, period: Period): Promise<Section> {
  const runs = await db.all<{ job_key: string; status: string; c: number }>(
    "SELECT job_key, status, COUNT(*) AS c FROM job_runs WHERE project_id = ? AND started_at >= ? AND started_at < ? GROUP BY job_key, status ORDER BY job_key",
    [project.id, period.start, addDays(period.end, 1)],
  );
  if (!runs.length) return unavailable("automation", "Automation health", "Scheduler", "No scheduled jobs ran in this period.", period);
  const jobs = new Map<string, Record<string, number>>();
  for (const r of runs) jobs.set(r.job_key, { ...(jobs.get(r.job_key) ?? {}), [r.status]: Number(r.c) });
  const sum = (s: string) => runs.filter((r) => r.status === s).reduce((a, r) => a + Number(r.c), 0);
  return {
    key: "automation",
    title: "Automation health",
    status: "verified",
    source: "Scheduler logs",
    period: periodLabel(period),
    note: "Skipped runs are usually jobs waiting for an integration to be connected.",
    metrics: [metric("Successful runs", sum("success"), "verified", "Scheduler"), metric("Failed runs", sum("failed"), "verified", "Scheduler"), metric("Skipped runs", sum("skipped"), "verified", "Scheduler")],
    tables: [{ title: "Runs by job", columns: ["Job", "Success", "Failed", "Skipped"], rows: Array.from(jobs.entries()).map(([k, v]) => [k, v.success ?? 0, v.failed ?? 0, v.skipped ?? 0]) }],
  };
}

function summarySection(sections: Section[], period: Period): Section {
  const find = (key: string, label: string) => sections.find((s) => s.key === key)?.metrics.find((m) => m.label === label);
  const picks: Array<[string, string, string]> = [
    ["technical", "Health score (0-100)", "Website health score"],
    ["technical", "Open critical issues", "Open critical issues"],
    ["search_console", "Organic clicks", "Organic clicks (Search Console)"],
    ["search_console", "Impressions", "Impressions (Search Console)"],
    ["search_console", "Average position", "Average position (Search Console)"],
    ["analytics", "Organic sessions", "Organic sessions (GA4)"],
    ["analytics", "Merchant lead conversions (primary events)", "Merchant lead conversions"],
    ["keywords", "Tracked keywords", "Tracked keywords"],
    ["keywords", "Top 10 positions", "Keywords in top 10"],
    ["backlinks", "Referring domains", "Referring domains"],
    ["performance", "Tests passing Core Web Vitals (field)", "Pages passing Core Web Vitals"],
    ["tasks", "Pending tasks", "Pending tasks"],
  ];
  const metrics: Metric[] = picks.map(([key, label, out]) => {
    const m = find(key, label);
    const sec = sections.find((s) => s.key === key);
    return m ? { ...m, label: out } : { label: out, value: null, status: "unavailable", source: sec?.source ?? key, note: sec?.note ?? "Not available" };
  });
  return {
    key: "summary",
    title: "Executive summary",
    status: metrics.some((m) => m.status !== "unavailable") ? "verified" : "unavailable",
    source: "All modules",
    period: periodLabel(period),
    note: "Each figure keeps the data status of its source section. 'Unavailable' means no data, never zero.",
    metrics,
    tables: [],
  };
}

export async function buildSnapshot(db: Db, project: ProjectRow, type: ReportType, period: Period, opts: { today: string; comparison?: Period }): Promise<ReportSnapshot> {
  const def = REPORT_TYPES[type];
  const prevP = opts.comparison ?? previousComparable(period);
  const want = new Set(def.sections);
  const sections: Section[] = [];
  if (want.has("technical")) sections.push(await technicalSection(db, project, period));
  if (want.has("technical_issues")) sections.push(await technicalIssuesSection(db, project));
  if (want.has("search_console")) sections.push(await searchConsoleSection(db, project, period, prevP));
  if (want.has("analytics")) sections.push(await analyticsSection(db, project, period, prevP));
  if (want.has("keywords")) sections.push(...(await keywordsSection(db, project, period, want.has("keyword_list"))));
  if (want.has("competitors")) sections.push(await competitorsSection(db, project));
  if (want.has("backlinks")) sections.push(...(await backlinksSection(db, project, period, want.has("backlink_detail"))));
  if (want.has("performance")) sections.push(...(await performanceSection(db, project, want.has("performance_detail"))));
  if (want.has("content")) sections.push(await contentSection(db, project, period, type === "content_calendar"));
  if (want.has("ai_visibility")) sections.push(await aiVisibilitySection(db, project, period));
  if (want.has("tasks")) sections.push(await tasksSection(db, project, period, opts.today));
  if (want.has("recommendations")) {
    const modules = type === "technical_audit" ? ["crawler", "technical", "performance"] : type === "backlinks" ? ["backlinks"] : type === "performance" ? ["performance"] : type === "content_calendar" ? ["content", "calendar", "products", "ai-visibility"] : null;
    sections.push(await recommendationsSection(db, project, modules));
  }
  if (want.has("automation")) sections.push(await automationSection(db, project, period));
  if (want.has("summary")) sections.unshift(summarySection(sections, period));

  return {
    type,
    title: def.title,
    project: { id: project.id, name: project.name, domain: project.domain, baseUrl: project.base_url, timezone: project.timezone },
    period,
    comparisonPeriod: prevP,
    generatedAt: new Date().toISOString(),
    sections,
    dataAvailability: sections.map((s) => ({ section: s.title, status: s.status, source: s.source, note: s.note })),
    disclaimers: [
      "Verified: measured directly by the crawler, Google APIs, PageSpeed Insights or the platform's own records.",
      "Estimated: third-party estimates (search volume, keyword difficulty, backlink index, competitor metrics) or sampled AI answers.",
      "Unavailable: the data source is not connected or has not run. Unavailable figures are never shown as zero.",
      "This report contains no payment, card, merchant or transaction data.",
    ],
  };
}
