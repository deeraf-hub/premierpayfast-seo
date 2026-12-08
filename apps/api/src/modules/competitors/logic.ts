/** Pure competitor helpers: keyword gap classification and SERP-overlap discovery (unit-tested). */
import { domainMatches, rootDomain } from "../ranks/logic.js";

export type GapType = "missing" | "weaker" | "stronger" | "outside_top20";

export const GAP_LABELS: Record<GapType, string> = {
  missing: "Competitor ranks top 20, we do not rank",
  weaker: "Both rank, competitor ranks higher",
  stronger: "We rank at or above the competitor",
  outside_top20: "Competitor outside the top 20 (not a gap)",
};

/**
 * Classifies a keyword the competitor ranks for. Positions are absolute SERP ranks;
 * null for `ours` means we were not found (in DataForSEO ranked keywords / rank tracker).
 */
export function classifyGap(theirs: number | null, ours: number | null, topN = 20): GapType | null {
  const valid = (v: number | null) => v !== null && v !== undefined && Number.isFinite(v) && v > 0;
  if (!valid(theirs)) return null;
  const t = theirs as number;
  if (valid(ours) && (ours as number) <= t) return "stronger";
  if (t > topN) return "outside_top20";
  if (!valid(ours)) return "missing";
  return "weaker";
}

export interface SnapshotCompetitors {
  keyword: string;
  competitors: Array<{ domain: string; position: number; url?: string }>;
}

export interface DiscoveredCompetitor {
  domain: string;
  overlap: number;
  share: number;
  avgPosition: number;
  bestPosition: number;
  keywords: string[];
  alreadyTracked: boolean;
}

const NON_COMPETITOR_HOSTS = /(^|\.)(wikipedia\.org|youtube\.com|facebook\.com|linkedin\.com|instagram\.com|twitter\.com|x\.com|reddit\.com|quora\.com|medium\.com|play\.google\.com|apps\.apple\.com|google\.com|tiktok\.com|pinterest\.com)$/i;

/**
 * Organic (search) competitors = domains that appear in the top N for our tracked
 * keywords. Counts each domain once per keyword.
 */
export function discoverOrganicCompetitors(
  snapshots: SnapshotCompetitors[],
  ourDomain: string,
  tracked: string[] = [],
  opts: { topN?: number; minOverlap?: number; includePlatforms?: boolean } = {},
): DiscoveredCompetitor[] {
  const topN = opts.topN ?? 10;
  const minOverlap = opts.minOverlap ?? 2;
  const byDomain = new Map<string, { keywords: Set<string>; positions: number[] }>();
  const keywordSet = new Set<string>();
  for (const s of snapshots) {
    keywordSet.add(s.keyword.toLowerCase());
    const seen = new Set<string>();
    for (const c of s.competitors ?? []) {
      if (!c || !(c.position > 0) || c.position > topN) continue;
      const d = rootDomain(c.domain);
      if (!d || seen.has(d) || domainMatches(d, ourDomain)) continue;
      if (!opts.includePlatforms && NON_COMPETITOR_HOSTS.test(d)) continue;
      seen.add(d);
      const e = byDomain.get(d) ?? { keywords: new Set<string>(), positions: [] };
      e.keywords.add(s.keyword);
      e.positions.push(c.position);
      byDomain.set(d, e);
    }
  }
  const total = keywordSet.size || 1;
  const trackedRoots = tracked.map((t) => rootDomain(t));
  return [...byDomain.entries()]
    .filter(([, e]) => e.keywords.size >= minOverlap)
    .map(([domain, e]) => ({
      domain,
      overlap: e.keywords.size,
      share: Math.round((e.keywords.size / total) * 1000) / 10,
      avgPosition: Math.round((e.positions.reduce((a, b) => a + b, 0) / e.positions.length) * 10) / 10,
      bestPosition: Math.min(...e.positions),
      keywords: [...e.keywords].slice(0, 20),
      alreadyTracked: trackedRoots.some((t) => t === domain || domain.endsWith(`.${t}`) || t.endsWith(`.${domain}`)),
    }))
    .sort((a, b) => b.overlap - a.overlap || a.avgPosition - b.avgPosition);
}
