/** Pure helpers for the GA4 module (row mapping, filters, KPIs, opportunity detection). */
import { computeSyncWindow, pctChange, round, type SyncWindow } from "../gsc/analysis.js";

export const GA4_RETENTION_DAYS = 395;
export const GA4_LAG_DAYS = 1;

export function computeGa4Window(opts: { today: string; lastStoredDate: string | null; full?: boolean; days?: number }): SyncWindow {
  return computeSyncWindow({ ...opts, lagDays: GA4_LAG_DAYS, retentionDays: GA4_RETENTION_DAYS, overlapDays: 3, detailDaysFirst: 90 });
}

/** GA4 returns dates as YYYYMMDD. */
export function ga4Date(v: string): string | null {
  if (/^\d{8}$/.test(v)) return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  return null;
}

export const ORGANIC_CHANNEL = "Organic Search";

export const ORGANIC_FILTER = {
  filter: { fieldName: "sessionDefaultChannelGroup", stringFilter: { matchType: "EXACT", value: ORGANIC_CHANNEL } },
};

export const TRAFFIC_METRICS = ["sessions", "activeUsers", "newUsers", "engagedSessions", "engagementRate", "userEngagementDuration", "keyEvents", "eventCount"] as const;
export const EVENT_METRICS = ["eventCount", "keyEvents"] as const;

export interface Ga4ApiRow {
  dimensions: string[];
  metrics: number[];
}

export interface Ga4DailyRecord {
  date: string;
  dimension_type: string;
  key1: string;
  key2: string;
  sessions: number;
  active_users: number;
  new_users: number;
  engaged_sessions: number;
  engagement_rate: number;
  avg_engagement_time: number;
  key_events: number;
  event_count: number;
}

const int = (n: number | undefined) => Math.round(Number.isFinite(n) ? (n as number) : 0);

/** Maps rows requested with dimensions [date, k1?, k2?] and TRAFFIC_METRICS. */
export function mapTrafficRows(rows: Ga4ApiRow[], dimensionType: string): Ga4DailyRecord[] {
  const out: Ga4DailyRecord[] = [];
  for (const r of rows) {
    const date = ga4Date(r.dimensions[0] ?? "");
    if (!date) continue;
    const [sessions, activeUsers, newUsers, engaged, engagementRate, engagementDuration, keyEvents, eventCount] = r.metrics;
    out.push({
      date,
      dimension_type: dimensionType,
      key1: dimensionType === "date" ? "" : r.dimensions[1] ?? "",
      key2: r.dimensions[2] ?? "",
      sessions: int(sessions),
      active_users: int(activeUsers),
      new_users: int(newUsers),
      engaged_sessions: int(engaged),
      engagement_rate: Number.isFinite(engagementRate) ? engagementRate : 0,
      // seconds of engagement per active user
      avg_engagement_time: activeUsers ? (engagementDuration ?? 0) / activeUsers : 0,
      key_events: int(keyEvents),
      event_count: int(eventCount),
    });
  }
  return out;
}

/** Maps rows requested with dimensions [date, eventName] and EVENT_METRICS. */
export function mapEventRows(rows: Ga4ApiRow[]): Ga4DailyRecord[] {
  const out: Ga4DailyRecord[] = [];
  for (const r of rows) {
    const date = ga4Date(r.dimensions[0] ?? "");
    if (!date || !r.dimensions[1]) continue;
    out.push({
      date,
      dimension_type: "event",
      key1: r.dimensions[1],
      key2: "",
      sessions: 0,
      active_users: 0,
      new_users: 0,
      engaged_sessions: 0,
      engagement_rate: 0,
      avg_engagement_time: 0,
      key_events: int(r.metrics[1]),
      event_count: int(r.metrics[0]),
    });
  }
  return out;
}

export interface EventMapping {
  event_name: string;
  business_objective: string;
  label: string;
  is_primary: number | boolean;
}

export interface EventTotal {
  event: string;
  eventCount: number;
  keyEvents: number;
}

/**
 * Merchant leads = occurrences of events mapped as primary for the
 * merchant_lead objective (the mapping is the business definition, so the
 * event count is used even if the event is not flagged as a key event in GA4).
 */
export function merchantLeads(events: EventTotal[], mappings: EventMapping[]): { total: number; byEvent: Array<{ event: string; label: string; count: number }>; mappedEvents: string[] } {
  const primary = mappings.filter((m) => (m.is_primary === true || Number(m.is_primary) === 1) && m.business_objective === "merchant_lead");
  const byName = new Map(events.map((e) => [e.event, e]));
  const byEvent = primary.map((m) => ({ event: m.event_name, label: m.label, count: byName.get(m.event_name)?.eventCount ?? 0 }));
  return { total: byEvent.reduce((s, e) => s + e.count, 0), byEvent, mappedEvents: primary.map((m) => m.event_name) };
}

export interface TrafficTotals {
  sessions: number;
  activeUsers: number;
  newUsers: number;
  engagedSessions: number;
  engagementRate: number | null;
  avgEngagementTime: number | null;
  keyEvents: number;
  days: number;
}

/** Sums daily records. Engagement rate is recomputed; engagement time is weighted by active users. */
export function sumTraffic(rows: Array<Pick<Ga4DailyRecord, "sessions" | "active_users" | "new_users" | "engaged_sessions" | "avg_engagement_time" | "key_events">>): TrafficTotals {
  let sessions = 0, users = 0, newUsers = 0, engaged = 0, engagementSeconds = 0, keyEvents = 0;
  for (const r of rows) {
    sessions += r.sessions;
    users += r.active_users;
    newUsers += r.new_users;
    engaged += r.engaged_sessions;
    engagementSeconds += r.avg_engagement_time * r.active_users;
    keyEvents += r.key_events;
  }
  return {
    sessions,
    activeUsers: users,
    newUsers,
    engagedSessions: engaged,
    engagementRate: sessions ? engaged / sessions : null,
    avgEngagementTime: users ? engagementSeconds / users : null,
    keyEvents,
    days: rows.length,
  };
}

export function trafficDeltas(curr: TrafficTotals, prev: TrafficTotals | null) {
  if (!prev || !prev.days) return null;
  return {
    sessions: pctChange(curr.sessions, prev.sessions),
    activeUsers: pctChange(curr.activeUsers, prev.activeUsers),
    engagedSessions: pctChange(curr.engagedSessions, prev.engagedSessions),
    engagementRatePts: curr.engagementRate !== null && prev.engagementRate !== null ? round((curr.engagementRate - prev.engagementRate) * 100, 2) : null,
    keyEvents: pctChange(curr.keyEvents, prev.keyEvents),
  };
}

export interface LandingTotals {
  page: string;
  sessions: number;
  keyEvents: number;
  engagementRate: number | null;
}

/** Landing pages with substantial organic sessions but no key events. */
export function findNoConversionPages(pages: LandingTotals[], opts: { minSessions?: number; limit?: number } = {}): LandingTotals[] {
  const min = opts.minSessions ?? 100;
  return pages
    .filter((p) => p.sessions >= min && p.keyEvents === 0 && p.page && p.page !== "(not set)")
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, opts.limit ?? 10);
}
