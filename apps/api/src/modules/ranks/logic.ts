/** Pure rank-tracking helpers (unit-tested). */
import type { SerpResult } from "../../integrations/dataforseo.js";

export function hostOf(urlOrDomain: string): string {
  const s = String(urlOrDomain ?? "").trim().toLowerCase();
  if (!s) return "";
  try {
    return new URL(s.includes("://") ? s : `https://${s}`).hostname.replace(/\.$/, "");
  } catch {
    return s.replace(/^https?:\/\//, "").split("/")[0];
  }
}

/** Host without a leading www. */
export function rootDomain(urlOrDomain: string): string {
  return hostOf(urlOrDomain).replace(/^www\./, "");
}

/** True when `candidate` is the domain or one of its subdomains. */
export function domainMatches(candidate: string, domain: string): boolean {
  const c = rootDomain(candidate);
  const d = rootDomain(domain);
  return !!c && !!d && (c === d || c.endsWith(`.${d}`));
}

export const RANK_BUCKETS = [
  { key: "top3", label: "1-3", min: 1, max: 3 },
  { key: "top10", label: "4-10", min: 4, max: 10 },
  { key: "top20", label: "11-20", min: 11, max: 20 },
  { key: "top50", label: "21-50", min: 21, max: 50 },
  { key: "top100", label: "51-100", min: 51, max: 100 },
  { key: "not_ranking", label: "Not ranking", min: null, max: null },
] as const;

export type BucketKey = (typeof RANK_BUCKETS)[number]["key"];

export function bucketFor(position: number | null | undefined): BucketKey {
  if (position === null || position === undefined || !Number.isFinite(position) || position <= 0 || position > 100) return "not_ranking";
  const p = Math.round(position);
  if (p <= 3) return "top3";
  if (p <= 10) return "top10";
  if (p <= 20) return "top20";
  if (p <= 50) return "top50";
  return "top100";
}

export type Movement = "improved" | "declined" | "new" | "lost" | "stable" | "unknown";

/** Lower position is better. `threshold` is the minimum change counted as movement. */
export function classifyMovement(current: number | null, previous: number | null, threshold = 1): { movement: Movement; change: number | null } {
  const has = (v: number | null) => v !== null && v !== undefined && Number.isFinite(v) && v > 0;
  if (!has(current) && !has(previous)) return { movement: "unknown", change: null };
  if (has(current) && !has(previous)) return { movement: "new", change: null };
  if (!has(current) && has(previous)) return { movement: "lost", change: null };
  const change = Math.round(((previous as number) - (current as number)) * 10) / 10; // positive = improved
  if (change >= threshold) return { movement: "improved", change };
  if (change <= -threshold) return { movement: "declined", change };
  return { movement: "stable", change };
}

export interface SerpAnalysis {
  position: number | null;
  url: string | null;
  features: string[];
  competitors: Array<{ domain: string; position: number; url: string }>;
  organicCount: number;
}

/** Finds our best organic position and the competing domains in the top `topN`. */
export function analyzeSerp(serp: SerpResult, ourDomain: string, topN = 10): SerpAnalysis {
  const organic = [...serp.items].sort((a, b) => a.rank_absolute - b.rank_absolute);
  const ours = organic.find((i) => domainMatches(i.domain || i.url, ourDomain));
  const seen = new Set<string>();
  const competitors: SerpAnalysis["competitors"] = [];
  for (const i of organic) {
    if (domainMatches(i.domain || i.url, ourDomain)) continue;
    const d = rootDomain(i.domain || i.url);
    if (!d || seen.has(d)) continue;
    seen.add(d);
    if (competitors.length < topN) competitors.push({ domain: d, position: i.rank_absolute, url: i.url });
  }
  return { position: ours ? ours.rank_absolute : null, url: ours ? ours.url : null, features: serp.features, competitors, organicCount: organic.length };
}

export interface GscRow {
  clicks: number;
  impressions: number;
  position: number;
}

/** Impression-weighted average position across GSC rows (GSC reports an average, not a live rank). */
export function aggregateGsc(rows: GscRow[]): { clicks: number; impressions: number; ctr: number | null; position: number | null } {
  let clicks = 0;
  let impressions = 0;
  let wPos = 0;
  for (const r of rows) {
    clicks += Number(r.clicks) || 0;
    const imp = Number(r.impressions) || 0;
    impressions += imp;
    wPos += (Number(r.position) || 0) * imp;
  }
  return {
    clicks,
    impressions,
    ctr: impressions ? Math.round((clicks / impressions) * 10000) / 10000 : null,
    position: impressions ? Math.round((wPos / impressions) * 10) / 10 : null,
  };
}
