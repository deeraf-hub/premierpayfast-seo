import type { Db } from "../db/index.js";
import { fetchWithTimeout, HttpError, retry } from "../core/http.js";
import { upstream } from "../core/errors.js";
import { assertBudget, recordUsage } from "../core/usage.js";
import type { IntegrationConfig } from "./store.js";

const BASE = "https://api.dataforseo.com/v3/";

type AnyRec = Record<string, any>;

export interface DfsTask<T = AnyRec> {
  id: string;
  status_code: number;
  status_message: string;
  cost: number;
  result: T[] | null;
}

interface DfsResponse<T = AnyRec> {
  status_code: number;
  status_message: string;
  cost: number;
  tasks: DfsTask<T>[];
}

function authHeader(cfg: IntegrationConfig): string {
  return "Basic " + Buffer.from(`${cfg.login}:${cfg.password}`).toString("base64");
}

/**
 * Low-level call. Records the real cost reported by DataForSEO into api_usage
 * and enforces the monthly budget before each call.
 */
export async function dfsPost<T = AnyRec>(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  endpoint: string,
  payload: unknown[],
): Promise<DfsTask<T>[]> {
  await assertBudget(db, projectId, "dataforseo");
  const res = await retry(async () => {
    const r = await fetchWithTimeout(BASE + endpoint, {
      method: "POST",
      headers: { Authorization: authHeader(cfg), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      timeoutMs: 120000,
    });
    const text = await r.text();
    if (!r.ok) throw new HttpError(r.status, `DataForSEO HTTP ${r.status}`, text.slice(0, 1000));
    return JSON.parse(text) as DfsResponse<T>;
  });
  await recordUsage(db, projectId, "dataforseo", 1, payload.length, Number(res.cost ?? 0));
  if (res.status_code !== 20000) throw upstream("DataForSEO", `${res.status_code} ${res.status_message}`);
  for (const t of res.tasks ?? []) {
    if (t.status_code >= 40000) throw upstream("DataForSEO", `${t.status_code} ${t.status_message}`, t);
  }
  return res.tasks ?? [];
}

export async function dfsGet<T = AnyRec>(cfg: IntegrationConfig, endpoint: string): Promise<DfsResponse<T>> {
  const r = await fetchWithTimeout(BASE + endpoint, { headers: { Authorization: authHeader(cfg) }, timeoutMs: 30000 });
  const text = await r.text();
  if (!r.ok) throw new HttpError(r.status, `DataForSEO HTTP ${r.status}`, text.slice(0, 1000));
  return JSON.parse(text) as DfsResponse<T>;
}

export function dfsLocation(cfg: IntegrationConfig): { location_code: number; language_code: string } {
  return { location_code: Number(cfg.location_code ?? 2586), language_code: String(cfg.language_code ?? "en") };
}

// ------------------------------------------------------------------ keyword data
export interface DfsKeywordInfo {
  keyword: string;
  search_volume: number | null;
  cpc: number | null;
  competition: number | null;
  keyword_difficulty: number | null;
  main_intent: string | null;
  monthly_searches?: Array<{ year: number; month: number; search_volume: number }>;
}

function mapLabsItem(item: AnyRec): DfsKeywordInfo {
  return {
    keyword: item.keyword,
    search_volume: item.keyword_info?.search_volume ?? null,
    cpc: item.keyword_info?.cpc ?? null,
    competition: item.keyword_info?.competition ?? null,
    keyword_difficulty: item.keyword_properties?.keyword_difficulty ?? null,
    main_intent: item.search_intent_info?.main_intent ?? null,
    monthly_searches: item.keyword_info?.monthly_searches ?? undefined,
  };
}

/** Google Ads search volume (location-specific) for up to 700 keywords per call. */
export async function searchVolume(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  keywords: string[],
): Promise<DfsKeywordInfo[]> {
  const out: DfsKeywordInfo[] = [];
  for (let i = 0; i < keywords.length; i += 700) {
    const chunk = keywords.slice(i, i + 700);
    const tasks = await dfsPost(db, projectId, cfg, "keywords_data/google_ads/search_volume/live", [
      { keywords: chunk, ...dfsLocation(cfg) },
    ]);
    for (const t of tasks) {
      for (const item of t.result ?? []) {
        out.push({
          keyword: item.keyword,
          search_volume: item.search_volume ?? null,
          cpc: item.cpc ?? null,
          competition: item.competition_index != null ? item.competition_index / 100 : null,
          keyword_difficulty: null,
          main_intent: null,
          monthly_searches: item.monthly_searches ?? undefined,
        });
      }
    }
  }
  return out;
}

/** Keyword suggestions (DataForSEO Labs) containing the seed phrase. */
export async function keywordSuggestions(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  seed: string,
  limit = 100,
): Promise<DfsKeywordInfo[]> {
  const tasks = await dfsPost(db, projectId, cfg, "dataforseo_labs/google/keyword_suggestions/live", [
    { keyword: seed, ...dfsLocation(cfg), limit, include_seed_keyword: true, include_serp_info: false },
  ]);
  return tasks.flatMap((t) => (t.result ?? []).flatMap((r: AnyRec) => (r.items ?? []).map(mapLabsItem)));
}

/** Related keyword ideas for a set of seeds (DataForSEO Labs). */
export async function keywordIdeas(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  seeds: string[],
  limit = 200,
): Promise<DfsKeywordInfo[]> {
  const tasks = await dfsPost(db, projectId, cfg, "dataforseo_labs/google/keyword_ideas/live", [
    { keywords: seeds.slice(0, 200), ...dfsLocation(cfg), limit, include_serp_info: false },
  ]);
  return tasks.flatMap((t) => (t.result ?? []).flatMap((r: AnyRec) => (r.items ?? []).map(mapLabsItem)));
}

/** Bulk difficulty, volume and intent for existing keywords. */
export async function keywordOverview(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  keywords: string[],
): Promise<DfsKeywordInfo[]> {
  const out: DfsKeywordInfo[] = [];
  for (let i = 0; i < keywords.length; i += 700) {
    const tasks = await dfsPost(db, projectId, cfg, "dataforseo_labs/google/keyword_overview/live", [
      { keywords: keywords.slice(i, i + 700), ...dfsLocation(cfg), include_serp_info: false },
    ]);
    out.push(...tasks.flatMap((t) => (t.result ?? []).flatMap((r: AnyRec) => (r.items ?? []).map(mapLabsItem))));
  }
  return out;
}

// ------------------------------------------------------------------ SERP
export interface SerpOrganicItem {
  rank_absolute: number;
  url: string;
  domain: string;
  title: string;
  type: string;
}

export interface SerpResult {
  keyword: string;
  items: SerpOrganicItem[];
  features: string[];
  checkUrl: string | null;
}

export async function liveSerp(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  keyword: string,
  device: "desktop" | "mobile" = "desktop",
  depth = 100,
): Promise<SerpResult> {
  const tasks = await dfsPost(db, projectId, cfg, "serp/google/organic/live/regular", [
    { keyword, ...dfsLocation(cfg), device, depth, os: device === "mobile" ? "android" : "windows" },
  ]);
  return mapSerpResult(keyword, tasks[0]?.result?.[0]);
}

/** Maps one raw `serp/google/organic/live/regular` result object (pure; unit-tested). */
export function mapSerpResult(keyword: string, result: AnyRec | undefined | null): SerpResult {
  const allItems: AnyRec[] = result?.items ?? [];
  const items: SerpOrganicItem[] = allItems
    .filter((i) => i.type === "organic")
    .map((i) => ({ rank_absolute: Number(i.rank_absolute), url: String(i.url ?? ""), domain: String(i.domain ?? ""), title: String(i.title ?? ""), type: String(i.type) }));
  const features = Array.from(new Set(allItems.map((i) => String(i.type)).filter((t) => t !== "organic")));
  return { keyword, items, features, checkUrl: result?.check_url ?? null };
}

// ------------------------------------------------------------------ competitors
export interface RankedKeyword {
  keyword: string;
  /** null when DataForSEO did not report a position (never defaulted to 0). */
  position: number | null;
  url: string;
  search_volume: number | null;
  keyword_difficulty: number | null;
  cpc: number | null;
}

/** Maps raw `ranked_keywords` items (pure; unit-tested). */
export function mapRankedKeywordItems(items: AnyRec[]): RankedKeyword[] {
  return items
    .map((i: AnyRec) => ({
      keyword: String(i.keyword_data?.keyword ?? ""),
      position: i.ranked_serp_element?.serp_item?.rank_absolute ?? i.ranked_serp_element?.serp_item?.rank_group ?? null,
      url: i.ranked_serp_element?.serp_item?.url ?? "",
      search_volume: i.keyword_data?.keyword_info?.search_volume ?? null,
      keyword_difficulty: i.keyword_data?.keyword_properties?.keyword_difficulty ?? null,
      cpc: i.keyword_data?.keyword_info?.cpc ?? null,
    }))
    .filter((k) => k.keyword);
}

export async function rankedKeywords(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  domain: string,
  limit = 500,
): Promise<RankedKeyword[]> {
  const tasks = await dfsPost(db, projectId, cfg, "dataforseo_labs/google/ranked_keywords/live", [
    { target: domain, ...dfsLocation(cfg), limit, order_by: ["keyword_data.keyword_info.search_volume,desc"] },
  ]);
  return tasks.flatMap((t) => (t.result ?? []).flatMap((r: AnyRec) => mapRankedKeywordItems(r.items ?? [])));
}

export interface DomainOverview {
  domain: string;
  organic_keywords: number | null;
  organic_etv: number | null;
  pos_1: number | null;
  pos_2_3: number | null;
  pos_4_10: number | null;
  pos_11_20: number | null;
  pos_21_50: number | null;
}

export async function domainRankOverview(db: Db, projectId: number, cfg: IntegrationConfig, domain: string): Promise<DomainOverview> {
  const tasks = await dfsPost(db, projectId, cfg, "dataforseo_labs/google/domain_rank_overview/live", [
    { target: domain, ...dfsLocation(cfg) },
  ]);
  const m: AnyRec = tasks[0]?.result?.[0]?.items?.[0]?.metrics?.organic ?? {};
  return {
    domain,
    organic_keywords: m.count ?? null,
    organic_etv: m.etv ?? null,
    pos_1: m.pos_1 ?? null,
    pos_2_3: m.pos_2_3 ?? null,
    pos_4_10: m.pos_4_10 ?? null,
    pos_11_20: m.pos_11_20 ?? null,
    pos_21_50: m.pos_21_50 ?? null,
  };
}

// ------------------------------------------------------------------ backlinks
export interface BacklinkSummary {
  backlinks: number | null;
  referring_domains: number | null;
  referring_main_domains: number | null;
  broken_backlinks: number | null;
  referring_domains_nofollow: number | null;
  rank: number | null;
}

export async function backlinkSummary(db: Db, projectId: number, cfg: IntegrationConfig, target: string): Promise<BacklinkSummary> {
  const tasks = await dfsPost(db, projectId, cfg, "backlinks/summary/live", [
    { target, include_subdomains: true, backlinks_status_type: "live" },
  ]);
  const r: AnyRec = tasks[0]?.result?.[0] ?? {};
  return {
    backlinks: r.backlinks ?? null,
    referring_domains: r.referring_domains ?? null,
    referring_main_domains: r.referring_main_domains ?? null,
    broken_backlinks: r.broken_backlinks ?? null,
    referring_domains_nofollow: r.referring_domains_nofollow ?? null,
    rank: r.rank ?? null,
  };
}

export interface BacklinkItem {
  url_from: string;
  domain_from: string;
  url_to: string;
  anchor: string | null;
  dofollow: boolean;
  first_seen: string | null;
  last_seen: string | null;
  domain_from_rank: number | null;
  is_broken: boolean;
  is_lost: boolean;
}

export async function backlinkList(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  target: string,
  limit = 500,
  mode: "live" | "lost" | "all" = "all",
): Promise<BacklinkItem[]> {
  const tasks = await dfsPost(db, projectId, cfg, "backlinks/backlinks/live", [
    { target, include_subdomains: true, limit, mode: "as_is", backlinks_status_type: mode, order_by: ["domain_from_rank,desc"] },
  ]);
  return tasks.flatMap((t) =>
    (t.result ?? []).flatMap((r: AnyRec) =>
      (r.items ?? []).map((i: AnyRec) => ({
        url_from: i.url_from,
        domain_from: i.domain_from,
        url_to: i.url_to,
        anchor: i.anchor ?? null,
        dofollow: !!i.dofollow,
        first_seen: i.first_seen ?? null,
        last_seen: i.last_seen ?? null,
        domain_from_rank: i.domain_from_rank ?? null,
        is_broken: !!i.is_broken,
        is_lost: !!i.is_lost,
      })),
    ),
  );
}

export async function backlinkAnchors(db: Db, projectId: number, cfg: IntegrationConfig, target: string, limit = 50) {
  const tasks = await dfsPost(db, projectId, cfg, "backlinks/anchors/live", [{ target, include_subdomains: true, limit }]);
  return tasks.flatMap((t) =>
    (t.result ?? []).flatMap((r: AnyRec) =>
      (r.items ?? []).map((i: AnyRec) => ({
        anchor: String(i.anchor ?? ""),
        backlinks: Number(i.backlinks ?? 0),
        referring_domains: Number(i.referring_domains ?? 0),
      })),
    ),
  );
}

/** Domains linking to competitors but not to `exclude` (our domain). */
export async function backlinkDomainIntersection(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  competitors: string[],
  exclude: string,
  limit = 100,
) {
  const targets: Record<string, string> = {};
  competitors.slice(0, 20).forEach((c, i) => (targets[String(i + 1)] = c));
  const tasks = await dfsPost(db, projectId, cfg, "backlinks/domain_intersection/live", [
    { targets, exclude_targets: [exclude], limit, include_subdomains: true },
  ]);
  return tasks.flatMap((t) =>
    (t.result ?? []).flatMap((r: AnyRec) =>
      (r.items ?? []).map((i: AnyRec) => ({
        domain: String(i.domain ?? ""),
        rank: (i.rank as number | undefined) ?? null,
        intersections: Object.values(i.domain_intersection ?? {}).length,
      })),
    ),
  );
}

export async function testDataForSeo(cfg: IntegrationConfig) {
  const res = await dfsGet(cfg, "appendix/user_data");
  if (res.status_code !== 20000) return { ok: false, message: `${res.status_code} ${res.status_message}` };
  const r: AnyRec = res.tasks?.[0]?.result?.[0] ?? {};
  const balance = r.money?.balance;
  return {
    ok: true,
    message: `Connected. Account balance: ${balance !== undefined ? `$${Number(balance).toFixed(2)}` : "unknown"}`,
  };
}
