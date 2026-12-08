/**
 * Keyword research service: CRUD helpers, DataForSEO enrichment and discovery,
 * GSC query import, rule-based (optionally AI-refined) clustering, opportunity
 * scoring and the weekly discovery job.
 */
import { setDataSource } from "../../core/datasources.js";
import { AppError, notConfigured } from "../../core/errors.js";
import type { ProjectRow } from "../../core/request.js";
import type { Db } from "../../db/index.js";
import { nowIso, parseJson } from "../../db/helpers.js";
import { keywordIdeas, keywordOverview, keywordSuggestions, searchVolume, type DfsKeywordInfo } from "../../integrations/dataforseo.js";
import { FINANCIAL_GUARDRAILS, generate, isAiAvailable } from "../../integrations/ai.js";
import { getIntegrationConfig, isConfigured } from "../../integrations/store.js";
import type { JobContext } from "../automation/scheduler.js";
import { resolveMissingRecommendations, upsertRecommendation } from "../recommendations/service.js";
import { aggregateGsc } from "../ranks/logic.js";
import { classifyKeyword, computeOpportunity, inferIntent, isBrandedKeyword, SCORING_METHOD } from "./scoring.js";

export interface KeywordRow {
  id: number;
  project_id: number;
  keyword: string;
  intent: string | null;
  intent_source: string | null;
  volume: number | null;
  difficulty: number | null;
  cpc: number | null;
  competition: number | null;
  volume_source: string | null;
  cluster_id: number | null;
  product: string | null;
  target_url: string | null;
  recommended_url: string | null;
  business_relevance: number | null;
  opportunity_score: number | null;
  priority: string | null;
  is_tracked: number;
  is_branded: number;
  is_seed: number;
  source: string;
  notes: string | null;
  current_position: number | null;
  current_url: string | null;
  previous_position: number | null;
  position_source: string | null;
  gsc_clicks: number | null;
  gsc_impressions: number | null;
  gsc_ctr: number | null;
  gsc_position: number | null;
  location_code: number;
  last_enriched_at: string | null;
  last_rank_check_at: string | null;
  created_at: string;
  updated_at: string;
  cluster_name?: string | null;
}

export const SOURCE_LABELS: Record<string, string> = {
  brief: "Seed list (brief)",
  manual: "Added manually",
  bulk: "Bulk import",
  gsc: "Google Search Console query",
  dataforseo_suggestion: "DataForSEO suggestion",
  dataforseo_idea: "DataForSEO keyword idea",
  competitor_gap: "Competitor gap",
};

const PRODUCT_PATHS: Record<string, string> = {
  onecheckout: "/onecheckout/",
  paypos: "/paypos/",
  paylink: "/paylink/",
  "1bill": "/1bill/",
  raastpay: "/raastpay/",
};

export function productUrl(project: ProjectRow, product: string | null): string | null {
  if (!product) return null;
  const settings = parseJson<{ products?: Array<{ key: string; path: string }> }>(project.settings, {});
  const path = settings.products?.find((p) => p.key === product)?.path ?? PRODUCT_PATHS[product];
  return path ? `${project.base_url.replace(/\/$/, "")}${path}` : null;
}

export function scoreRow(row: Pick<KeywordRow, "volume" | "difficulty" | "current_position" | "gsc_position" | "business_relevance" | "intent" | "is_branded" | "position_source" | "last_rank_check_at">) {
  const position = row.current_position ?? row.gsc_position ?? null;
  return computeOpportunity({
    volume: row.volume,
    difficulty: row.difficulty,
    position,
    notRanking: position === null && row.position_source === "dataforseo" && !!row.last_rank_check_at,
    relevance: row.business_relevance,
    intent: row.intent,
    isBranded: row.is_branded === 1,
  });
}

export function keywordToDto(row: KeywordRow) {
  const breakdown = scoreRow(row);
  const change = row.current_position !== null && row.previous_position !== null ? Math.round((row.previous_position - row.current_position) * 10) / 10 : null;
  return {
    id: row.id,
    keyword: row.keyword,
    intent: row.intent,
    intentSource: row.intent_source ?? (row.intent ? "manual" : null),
    volume: row.volume,
    difficulty: row.difficulty,
    cpc: row.cpc,
    cpcCurrency: row.cpc !== null ? "USD" : null,
    competition: row.competition,
    volumeSource: row.volume_source,
    dataAvailable: { volume: row.volume !== null, difficulty: row.difficulty !== null, cpc: row.cpc !== null, ranking: row.current_position !== null || row.gsc_position !== null },
    clusterId: row.cluster_id,
    clusterName: row.cluster_name ?? null,
    product: row.product,
    targetUrl: row.target_url,
    recommendedUrl: row.recommended_url,
    businessRelevance: row.business_relevance,
    opportunityScore: row.opportunity_score,
    priority: row.priority,
    scoreBreakdown: { coverage: breakdown.coverage, confidence: breakdown.confidence, provisional: breakdown.provisional, missing: breakdown.missing, components: breakdown.components },
    isTracked: row.is_tracked === 1,
    isBranded: row.is_branded === 1,
    isSeed: row.is_seed === 1,
    source: row.source,
    sourceLabel: SOURCE_LABELS[row.source] ?? row.source,
    notes: row.notes,
    currentPosition: row.current_position,
    previousPosition: row.previous_position,
    positionChange: change,
    positionSource: row.position_source,
    positionLabel: row.position_source === "gsc" ? "GSC average position" : row.position_source === "dataforseo" ? "Live SERP rank (DataForSEO)" : null,
    currentUrl: row.current_url,
    gsc: row.gsc_impressions !== null || row.gsc_clicks !== null ? { clicks: row.gsc_clicks, impressions: row.gsc_impressions, ctr: row.gsc_ctr, position: row.gsc_position } : null,
    locationCode: row.location_code,
    lastEnrichedAt: row.last_enriched_at,
    lastRankCheckAt: row.last_rank_check_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const KEYWORD_SELECT = "SELECT k.*, c.name AS cluster_name FROM keywords k LEFT JOIN keyword_clusters c ON c.id = k.cluster_id";

export async function getKeyword(db: Db, projectId: number, id: number): Promise<KeywordRow | undefined> {
  return db.get<KeywordRow>(`${KEYWORD_SELECT} WHERE k.project_id = ? AND k.id = ?`, [projectId, id]);
}

/** Recomputes opportunity score and priority for the given keywords (all when ids omitted). */
export async function rescoreKeywords(db: Db, projectId: number, ids?: number[]): Promise<number> {
  const rows = ids?.length
    ? await db.all<KeywordRow>(`SELECT * FROM keywords WHERE project_id = ? AND id IN (${ids.map(() => "?").join(",")})`, [projectId, ...ids])
    : await db.all<KeywordRow>("SELECT * FROM keywords WHERE project_id = ?", [projectId]);
  let n = 0;
  for (const r of rows) {
    const s = scoreRow(r);
    if (s.score !== r.opportunity_score || s.priority !== r.priority) {
      await db.run("UPDATE keywords SET opportunity_score = ?, priority = ? WHERE id = ?", [s.score, s.priority, r.id]);
      n++;
    }
  }
  return n;
}

async function ensureCluster(db: Db, projectId: number, name: string, product: string | null): Promise<number> {
  const existing = await db.get<{ id: number }>("SELECT id FROM keyword_clusters WHERE project_id = ? AND name = ?", [projectId, name]);
  if (existing) return existing.id;
  const res = await db.run("INSERT INTO keyword_clusters (project_id, name, product, description, created_at) VALUES (?, ?, ?, ?, ?)", [projectId, name, product, "Created by rule-based clustering", nowIso()]);
  return res.lastId as number;
}

export interface NewKeywordInput {
  keyword: string;
  intent?: string | null;
  clusterId?: number | null;
  product?: string | null;
  targetUrl?: string | null;
  businessRelevance?: number | null;
  isTracked?: boolean;
  notes?: string | null;
  source?: string;
  volume?: number | null;
  difficulty?: number | null;
  cpc?: number | null;
  competition?: number | null;
  volumeSource?: string | null;
  autoCluster?: boolean;
}

/**
 * Inserts keywords that are not present yet (case-insensitive). Returns ids of created rows
 * and the keywords that already existed.
 */
export async function addKeywords(db: Db, project: ProjectRow, items: NewKeywordInput[]): Promise<{ created: number[]; existing: string[] }> {
  const created: number[] = [];
  const existing: string[] = [];
  const brandTerms = parseJson<string[]>(project.brand_terms, []);
  const now = nowIso();
  for (const it of items) {
    const keyword = it.keyword.replace(/\s+/g, " ").trim();
    if (!keyword) continue;
    const dup = await db.get<{ id: number }>("SELECT id FROM keywords WHERE project_id = ? AND LOWER(keyword) = LOWER(?)", [project.id, keyword]);
    if (dup) {
      existing.push(keyword);
      continue;
    }
    const branded = isBrandedKeyword(keyword, brandTerms);
    let clusterId = it.clusterId ?? null;
    let product = it.product ?? null;
    if ((it.autoCluster ?? true) && (clusterId === null || product === null)) {
      const c = classifyKeyword(keyword);
      if (clusterId === null && c.cluster !== "Unclustered") clusterId = await ensureCluster(db, project.id, c.cluster, c.product);
      if (product === null) product = c.product;
    }
    let intent = it.intent ?? null;
    let intentSource: string | null = intent ? "manual" : null;
    if (!intent) {
      intent = inferIntent(keyword, branded);
      intentSource = intent ? "rule" : null;
    }
    const res = await db.run(
      `INSERT INTO keywords (project_id, keyword, intent, intent_source, volume, difficulty, cpc, competition, volume_source, cluster_id, product, target_url, recommended_url, business_relevance, is_tracked, is_branded, is_seed, source, notes, location_code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      [
        project.id,
        keyword,
        intent,
        intentSource,
        it.volume ?? null,
        it.difficulty ?? null,
        it.cpc ?? null,
        it.competition ?? null,
        it.volumeSource ?? null,
        clusterId,
        product,
        it.targetUrl ?? null,
        productUrl(project, product),
        it.businessRelevance ?? null,
        it.isTracked ? 1 : 0,
        branded ? 1 : 0,
        it.source ?? "manual",
        it.notes ?? null,
        Number(parseJson<{ locationCode?: number }>(project.settings, {}).locationCode ?? 2586),
        now,
        now,
      ],
    );
    created.push(res.lastId as number);
  }
  if (created.length) await rescoreKeywords(db, project.id, created);
  return { created, existing };
}

// ------------------------------------------------------------------ DataForSEO enrichment
export async function requireDataForSeo(db: Db, projectId: number) {
  const cfg = await getIntegrationConfig(db, projectId, "dataforseo");
  if (!cfg || !cfg.login || !cfg.password) throw notConfigured("DataForSEO", "Add DataForSEO API login and password on the Integrations page to fetch search volume, difficulty, CPC and SERP data.");
  return cfg;
}

function applyInfo(row: KeywordRow, info: DfsKeywordInfo | undefined, overview: DfsKeywordInfo | undefined) {
  const data: Record<string, unknown> = {};
  const volume = info?.search_volume ?? overview?.search_volume;
  if (volume !== null && volume !== undefined) data.volume = volume;
  const cpc = info?.cpc ?? overview?.cpc;
  if (cpc !== null && cpc !== undefined) data.cpc = cpc;
  const comp = info?.competition ?? overview?.competition;
  if (comp !== null && comp !== undefined) data.competition = comp;
  const kd = overview?.keyword_difficulty;
  if (kd !== null && kd !== undefined) data.difficulty = kd;
  const intent = overview?.main_intent;
  if (intent) {
    data.intent = intent;
    data.intent_source = "dataforseo";
  }
  if (Object.keys(data).length) data.volume_source = "dataforseo";
  return data;
}

/**
 * Fetches Google Ads volume/CPC and Labs difficulty/intent for keywords.
 * Values DataForSEO does not return stay null (shown as "unavailable").
 */
export async function enrichKeywords(db: Db, project: ProjectRow, opts: { ids?: number[]; limit?: number; onlyMissing?: boolean } = {}) {
  const cfg = await requireDataForSeo(db, project.id);
  const limit = Math.min(opts.limit ?? 200, 700);
  const where = ["project_id = ?"];
  const params: unknown[] = [project.id];
  if (opts.ids?.length) {
    where.push(`id IN (${opts.ids.map(() => "?").join(",")})`);
    params.push(...opts.ids);
  } else if (opts.onlyMissing ?? true) where.push("(last_enriched_at IS NULL OR volume IS NULL)");
  const rows = await db.all<KeywordRow>(`SELECT * FROM keywords WHERE ${where.join(" AND ")} ORDER BY is_tracked DESC, is_seed DESC, id LIMIT ?`, [...params, limit]);
  if (!rows.length) return { requested: 0, updated: 0, noData: [] as string[] };
  const list = rows.map((r) => r.keyword);
  const volumes = await searchVolume(db, project.id, cfg, list);
  let overview: DfsKeywordInfo[] = [];
  let overviewError: string | null = null;
  try {
    overview = await keywordOverview(db, project.id, cfg, list);
  } catch (err) {
    if (err instanceof AppError && err.code === "budget_exceeded") throw err;
    overviewError = err instanceof Error ? err.message : String(err);
  }
  const vMap = new Map(volumes.map((v) => [v.keyword.toLowerCase(), v]));
  const oMap = new Map(overview.map((v) => [String(v.keyword).toLowerCase(), v]));
  const now = nowIso();
  let updated = 0;
  const noData: string[] = [];
  for (const r of rows) {
    const data = applyInfo(r, vMap.get(r.keyword.toLowerCase()), oMap.get(r.keyword.toLowerCase()));
    data.last_enriched_at = now;
    data.updated_at = now;
    if (!data.volume_source) noData.push(r.keyword);
    else updated++;
    const keys = Object.keys(data);
    await db.run(`UPDATE keywords SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...keys.map((k) => data[k]), r.id]);
  }
  await rescoreKeywords(db, project.id, rows.map((r) => r.id));
  await setDataSource(db, project.id, "keywords", "live", { lastEnrichment: { requested: rows.length, updated, noData: noData.length, overviewError, at: now } });
  return { requested: rows.length, updated, noData, overviewError };
}

/** Expands seed keywords with DataForSEO Labs suggestions/ideas and stores new candidates (untracked). */
export async function discoverKeywords(
  db: Db,
  project: ProjectRow,
  opts: { seeds?: string[]; method?: "suggestions" | "ideas"; limitPerSeed?: number; maxNew?: number; minVolume?: number },
) {
  const cfg = await requireDataForSeo(db, project.id);
  const method = opts.method ?? "ideas";
  let seeds = opts.seeds?.filter(Boolean) ?? [];
  if (!seeds.length) seeds = (await db.all<{ keyword: string }>("SELECT keyword FROM keywords WHERE project_id = ? AND is_seed = 1 ORDER BY id", [project.id])).map((r) => r.keyword);
  if (!seeds.length) throw new AppError(400, "bad_request", "No seed keywords available");
  const maxNew = Math.min(opts.maxNew ?? 100, 500);
  const minVolume = opts.minVolume ?? 10;
  let found: DfsKeywordInfo[] = [];
  if (method === "ideas") found = await keywordIdeas(db, project.id, cfg, seeds.slice(0, 20), Math.min(opts.limitPerSeed ?? 200, 1000));
  else for (const s of seeds.slice(0, 10)) found.push(...(await keywordSuggestions(db, project.id, cfg, s, Math.min(opts.limitPerSeed ?? 50, 200))));
  const unique = new Map<string, DfsKeywordInfo>();
  for (const f of found) if (f.keyword && !unique.has(f.keyword.toLowerCase())) unique.set(f.keyword.toLowerCase(), f);
  const candidates = [...unique.values()]
    .filter((f) => (f.search_volume ?? 0) >= minVolume)
    .sort((a, b) => (b.search_volume ?? 0) - (a.search_volume ?? 0))
    .slice(0, maxNew);
  const res = await addKeywords(
    db,
    project,
    candidates.map((c) => ({
      keyword: c.keyword,
      source: method === "ideas" ? "dataforseo_idea" : "dataforseo_suggestion",
      volume: c.search_volume,
      difficulty: c.keyword_difficulty,
      cpc: c.cpc,
      competition: c.competition,
      volumeSource: "dataforseo",
      intent: c.main_intent,
      isTracked: false,
    })),
  );
  // addKeywords marks a supplied intent as 'manual'; here it came from DataForSEO.
  const dfsIntent = new Set(candidates.filter((c) => c.main_intent).map((c) => c.keyword.toLowerCase()));
  for (const id of res.created) {
    const k = await db.get<{ keyword: string }>("SELECT keyword FROM keywords WHERE id = ?", [id]);
    await db.run("UPDATE keywords SET intent_source = ?, last_enriched_at = ? WHERE id = ?", [k && dfsIntent.has(k.keyword.toLowerCase()) ? "dataforseo" : null, nowIso(), id]);
  }
  if (res.created.length) await db.run(`UPDATE keywords SET intent_source = 'rule' WHERE intent IS NOT NULL AND intent_source IS NULL AND id IN (${res.created.map(() => "?").join(",")})`, res.created);
  await rescoreKeywords(db, project.id, res.created);
  await setDataSource(db, project.id, "keywords", "live", { lastDiscovery: { method, seeds: seeds.length, returned: found.length, added: res.created.length, at: nowIso() } });
  return { method, seeds: seeds.length, returned: found.length, eligible: candidates.length, added: res.created.length, alreadyPresent: res.existing.length, minVolume };
}

// ------------------------------------------------------------------ GSC import
export async function gscQueryWindow(db: Db, projectId: number, days = 28): Promise<{ startDate: string; endDate: string } | null> {
  const row = await db.get<{ maxd: string | null }>("SELECT MAX(date) AS maxd FROM gsc_daily WHERE project_id = ? AND dimension_type = 'query'", [projectId]);
  if (!row?.maxd) return null;
  const end = new Date(`${row.maxd}T00:00:00Z`);
  const start = new Date(end.getTime() - (days - 1) * 86400000);
  return { startDate: start.toISOString().slice(0, 10), endDate: row.maxd };
}

/** Imports GSC queries (dimension 'query') as keywords and refreshes GSC metrics on existing ones. */
export async function importGscQueries(db: Db, project: ProjectRow, opts: { days?: number; minImpressions?: number; maxNew?: number } = {}) {
  const window = await gscQueryWindow(db, project.id, opts.days ?? 28);
  if (!window) {
    throw notConfigured("Google Search Console data", "No GSC query data has been synced yet. Connect GSC on the Integrations page and run the GSC sync.");
  }
  const rows = await db.all<{ q: string; clicks: number; impressions: number; wpos: number }>(
    `SELECT key1 AS q, SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position * impressions) AS wpos
       FROM gsc_daily WHERE project_id = ? AND dimension_type = 'query' AND date BETWEEN ? AND ? AND key1 <> ''
       GROUP BY key1`,
    [project.id, window.startDate, window.endDate],
  );
  const byQuery = new Map(rows.map((r) => [r.q.toLowerCase(), r]));
  // refresh metrics for existing keywords
  const existing = await db.all<{ id: number; keyword: string }>("SELECT id, keyword FROM keywords WHERE project_id = ?", [project.id]);
  let refreshed = 0;
  for (const k of existing) {
    const r = byQuery.get(k.keyword.toLowerCase());
    const agg = r ? aggregateGsc([{ clicks: Number(r.clicks), impressions: Number(r.impressions), position: r.impressions ? Number(r.wpos) / Number(r.impressions) : 0 }]) : null;
    await db.run("UPDATE keywords SET gsc_clicks = ?, gsc_impressions = ?, gsc_ctr = ?, gsc_position = ? WHERE id = ?", [agg?.clicks ?? 0, agg?.impressions ?? 0, agg?.ctr ?? null, agg?.position ?? null, k.id]);
    refreshed++;
  }
  const minImp = opts.minImpressions ?? 10;
  const known = new Set(existing.map((k) => k.keyword.toLowerCase()));
  const candidates = rows
    .filter((r) => !known.has(r.q.toLowerCase()) && Number(r.impressions) >= minImp)
    .sort((a, b) => Number(b.impressions) - Number(a.impressions))
    .slice(0, Math.min(opts.maxNew ?? 200, 1000));
  const res = await addKeywords(db, project, candidates.map((c) => ({ keyword: c.q, source: "gsc", isTracked: false })));
  for (const id of res.created) {
    const k = await db.get<{ keyword: string }>("SELECT keyword FROM keywords WHERE id = ?", [id]);
    const r = k ? byQuery.get(k.keyword.toLowerCase()) : undefined;
    if (!r) continue;
    const imp = Number(r.impressions);
    await db.run("UPDATE keywords SET gsc_clicks = ?, gsc_impressions = ?, gsc_ctr = ?, gsc_position = ? WHERE id = ?", [Number(r.clicks), imp, imp ? Number(r.clicks) / imp : null, imp ? Math.round((Number(r.wpos) / imp) * 10) / 10 : null, id]);
  }
  await rescoreKeywords(db, project.id);
  await setDataSource(db, project.id, "keywords", (await hasDfsVolumes(db, project.id)) ? "live" : "partial", { lastGscImport: { ...window, queries: rows.length, added: res.created.length, refreshed, at: nowIso() } });
  return { window, queriesInWindow: rows.length, added: res.created.length, refreshed, minImpressions: minImp };
}

async function hasDfsVolumes(db: Db, projectId: number): Promise<boolean> {
  const r = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM keywords WHERE project_id = ? AND volume_source = 'dataforseo'", [projectId]);
  return Number(r?.c ?? 0) > 0;
}

// ------------------------------------------------------------------ clustering
export async function autoCluster(db: Db, project: ProjectRow, opts: { onlyUnclustered?: boolean; useAi?: boolean; ids?: number[] } = {}) {
  const where = ["project_id = ?"];
  const params: unknown[] = [project.id];
  if (opts.ids?.length) {
    where.push(`id IN (${opts.ids.map(() => "?").join(",")})`);
    params.push(...opts.ids);
  } else if (opts.onlyUnclustered ?? true) where.push("cluster_id IS NULL");
  const rows = await db.all<KeywordRow>(`SELECT * FROM keywords WHERE ${where.join(" AND ")}`, params);
  const assignments: Array<{ id: number; keyword: string; cluster: string; product: string | null; method: "rule" | "ai" }> = [];
  const unmatched: KeywordRow[] = [];
  for (const r of rows) {
    const c = classifyKeyword(r.keyword);
    if (c.cluster === "Unclustered") unmatched.push(r);
    else assignments.push({ id: r.id, keyword: r.keyword, cluster: c.cluster, product: c.product, method: "rule" });
  }
  let ai: { used: boolean; provider?: string; model?: string; error?: string } = { used: false };
  if (opts.useAi && unmatched.length) {
    if (!(await isAiAvailable(db, project.id))) ai = { used: false, error: "No AI provider configured; rule-based clustering only." };
    else {
      try {
        const clusters = (await db.all<{ name: string; product: string | null }>("SELECT name, product FROM keyword_clusters WHERE project_id = ?", [project.id])).map((c) => `${c.name}${c.product ? ` (product: ${c.product})` : ""}`);
        const res = await generate<{ assignments: Array<{ keyword: string; cluster: string; product: string | null }> }>(db, project.id, {
          system: `${FINANCIAL_GUARDRAILS}\nYou group search keywords into topical clusters for SEO planning. Return JSON only.`,
          prompt: `Existing clusters:\n${clusters.join("\n")}\nProducts: onecheckout (online payment gateway), paypos (POS / card acceptance), paylink (payment links), 1bill (billing & invoice collection), raastpay (Raast payments).\nAssign each keyword to an existing cluster where it fits, otherwise propose a short new cluster name. Use product null when no product fits.\nKeywords:\n${unmatched.slice(0, 200).map((u) => `- ${u.keyword}`).join("\n")}\nRespond as {"assignments":[{"keyword":"...","cluster":"...","product":"onecheckout|paypos|paylink|1bill|raastpay|null"}]}`,
          json: true,
          temperature: 0.2,
        });
        ai = { used: true, provider: res.provider, model: res.model };
        const valid = new Set(["onecheckout", "paypos", "paylink", "1bill", "raastpay"]);
        for (const a of res.data?.assignments ?? []) {
          const row = unmatched.find((u) => u.keyword.toLowerCase() === String(a.keyword ?? "").toLowerCase());
          const name = String(a.cluster ?? "").trim().slice(0, 80);
          if (!row || !name) continue;
          assignments.push({ id: row.id, keyword: row.keyword, cluster: name, product: a.product && valid.has(String(a.product)) ? String(a.product) : null, method: "ai" });
        }
      } catch (err) {
        if (err instanceof AppError && err.code === "budget_exceeded") throw err;
        ai = { used: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  }
  const now = nowIso();
  for (const a of assignments) {
    const clusterId = await ensureCluster(db, project.id, a.cluster, a.product);
    const row = rows.find((r) => r.id === a.id)!;
    await db.run("UPDATE keywords SET cluster_id = ?, product = COALESCE(product, ?), recommended_url = COALESCE(recommended_url, ?), updated_at = ? WHERE id = ?", [clusterId, a.product, productUrl(project, row.product ?? a.product), now, a.id]);
  }
  return {
    processed: rows.length,
    assigned: assignments.length,
    byRule: assignments.filter((a) => a.method === "rule").length,
    byAi: assignments.filter((a) => a.method === "ai").length,
    unassigned: rows.length - assignments.length,
    ai,
    note: assignments.some((a) => a.method === "ai") ? "AI-suggested cluster assignments are hypotheses; review them in the keyword table." : undefined,
    assignments: assignments.slice(0, 500),
  };
}

// ------------------------------------------------------------------ recommendations
export async function refreshKeywordRecommendations(db: Db, projectId: number): Promise<number> {
  const keep: string[] = [];
  const rows = await db.all<KeywordRow>("SELECT * FROM keywords WHERE project_id = ?", [projectId]);
  const striking = rows
    .filter((r) => {
      const p = r.current_position ?? r.gsc_position;
      return p !== null && p >= 4 && p <= 20 && (r.business_relevance ?? 0) >= 4;
    })
    .sort((a, b) => (b.opportunity_score ?? 0) - (a.opportunity_score ?? 0))
    .slice(0, 10);
  for (const r of striking) {
    const p = (r.current_position ?? r.gsc_position) as number;
    const fp = `keywords:striking:${r.id}`;
    keep.push(fp);
    await upsertRecommendation(db, projectId, {
      source: "keywords",
      module: "keyword_research",
      title: `Push "${r.keyword}" from position ${Math.round(p * 10) / 10} into the top 3`,
      detail: `Improve on-page relevance (title, H1, intro, FAQs) and add internal links with descriptive anchors to ${r.current_url ?? r.recommended_url ?? "the target page"}.`,
      evidence: { keywordId: r.id, position: p, positionSource: r.position_source ?? (r.current_position === null ? "gsc" : null), volume: r.volume, volumeSource: r.volume_source, opportunityScore: r.opportunity_score },
      priority: p <= 10 ? "high" : "medium",
      expectedImpact: "Moving from page 1 lower positions or page 2 into the top 3 usually brings the largest click gains (estimate, not guaranteed).",
      confidence: "estimated",
      fingerprint: fp,
    });
  }
  const noTarget = rows.filter((r) => r.is_tracked === 1 && !r.target_url && !r.recommended_url);
  if (noTarget.length) {
    const fp = "keywords:no-target-page";
    keep.push(fp);
    await upsertRecommendation(db, projectId, {
      source: "keywords",
      module: "keyword_research",
      title: `Assign target pages to ${noTarget.length} tracked keyword${noTarget.length > 1 ? "s" : ""}`,
      detail: "Each tracked keyword should map to one page to avoid keyword cannibalisation and to guide content updates.",
      evidence: { keywords: noTarget.slice(0, 20).map((r) => r.keyword) },
      priority: "medium",
      confidence: "verified",
      fingerprint: fp,
    });
  }
  const missingVolume = rows.filter((r) => r.volume === null).length;
  if (missingVolume) {
    const fp = "keywords:volume-unavailable";
    keep.push(fp);
    await upsertRecommendation(db, projectId, {
      source: "keywords",
      module: "keyword_research",
      title: `Search volume unavailable for ${missingVolume} keyword${missingVolume > 1 ? "s" : ""}`,
      detail: "Connect DataForSEO (or run enrichment) to fetch Pakistan search volume, difficulty and CPC. Opportunity scores are provisional until then.",
      evidence: { missingVolume },
      priority: "low",
      confidence: "verified",
      fingerprint: fp,
    });
  }
  await resolveMissingRecommendations(db, projectId, "keywords", keep);
  return keep.length;
}

// ------------------------------------------------------------------ scheduled job
export async function runScheduledDiscovery(ctx: JobContext): Promise<Record<string, unknown>> {
  const { db, project } = ctx;
  const hasGsc = !!(await gscQueryWindow(db, project.id));
  const hasDfs = await isConfigured(db, project.id, "dataforseo");
  if (!hasGsc && !hasDfs) throw notConfigured("Keyword data sources (Google Search Console or DataForSEO)", "Connect GSC and/or DataForSEO on the Integrations page; keyword discovery has nothing to read until then.");
  const settings = parseJson<{ keywords?: { maxEnrichPerRun?: number; discoverPerRun?: number; autoDiscover?: boolean } }>(project.settings, {});
  const out: Record<string, unknown> = {};
  if (hasGsc) {
    const r = await importGscQueries(db, project, { minImpressions: 10, maxNew: 200 });
    out.gsc = r;
    ctx.step("gsc_import", "ok", `${r.added} new queries, ${r.refreshed} keywords refreshed (${r.window.startDate} to ${r.window.endDate})`);
  } else ctx.step("gsc_import", "skipped", "No GSC query data synced");
  if (hasDfs) {
    try {
      const r = await enrichKeywords(db, project, { limit: settings.keywords?.maxEnrichPerRun ?? 200, onlyMissing: true });
      out.enrichment = { requested: r.requested, updated: r.updated, noData: r.noData.length };
      ctx.step("enrich", "ok", `${r.updated}/${r.requested} keywords enriched`);
      if (settings.keywords?.autoDiscover) {
        const d = await discoverKeywords(db, project, { method: "ideas", maxNew: settings.keywords?.discoverPerRun ?? 50 });
        out.discovery = d;
        ctx.step("discover", "ok", `${d.added} new keyword ideas`);
      } else ctx.step("discover", "skipped", "Automatic discovery disabled (settings.keywords.autoDiscover)");
    } catch (err) {
      if (err instanceof AppError && err.code === "budget_exceeded") {
        ctx.step("enrich", "skipped", err.message);
        out.budget = err.message;
      } else throw err;
    }
  } else ctx.step("enrich", "skipped", "DataForSEO not configured; volume/difficulty/CPC stay unavailable");
  out.rescored = await rescoreKeywords(db, project.id);
  out.recommendations = await refreshKeywordRecommendations(db, project.id);
  ctx.step("score", "ok", `${out.rescored} scores changed, ${out.recommendations} recommendations refreshed`);
  return out;
}

export { SCORING_METHOD };

export function csvEscape(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const EXPORT_COLUMNS: Array<{ key: string; header: string; get: (d: ReturnType<typeof keywordToDto>) => unknown }> = [
  { key: "keyword", header: "Keyword", get: (d) => d.keyword },
  { key: "cluster", header: "Cluster", get: (d) => d.clusterName },
  { key: "product", header: "Product", get: (d) => d.product },
  { key: "intent", header: "Intent", get: (d) => d.intent },
  { key: "intentSource", header: "Intent source", get: (d) => d.intentSource },
  { key: "volume", header: "Monthly volume (PK)", get: (d) => d.volume ?? "unavailable" },
  { key: "difficulty", header: "Difficulty", get: (d) => d.difficulty ?? "unavailable" },
  { key: "cpc", header: "CPC (USD)", get: (d) => d.cpc ?? "unavailable" },
  { key: "volumeSource", header: "Metrics source", get: (d) => d.volumeSource ?? "none" },
  { key: "currentPosition", header: "Current position", get: (d) => d.currentPosition ?? d.gsc?.position ?? "unavailable" },
  { key: "positionSource", header: "Position source", get: (d) => d.positionLabel ?? (d.gsc?.position ? "GSC average position" : "") },
  { key: "previousPosition", header: "Previous position", get: (d) => d.previousPosition ?? "" },
  { key: "change", header: "Change", get: (d) => d.positionChange ?? "" },
  { key: "currentUrl", header: "Ranking URL", get: (d) => d.currentUrl ?? "" },
  { key: "recommendedUrl", header: "Recommended page", get: (d) => d.targetUrl ?? d.recommendedUrl ?? "" },
  { key: "relevance", header: "Business relevance (1-5)", get: (d) => d.businessRelevance ?? "" },
  { key: "score", header: "Opportunity score", get: (d) => d.opportunityScore ?? "insufficient data" },
  { key: "coverage", header: "Score data coverage", get: (d) => `${Math.round(d.scoreBreakdown.coverage * 100)}%` },
  { key: "priority", header: "Priority", get: (d) => d.priority ?? "" },
  { key: "tracked", header: "Tracked", get: (d) => (d.isTracked ? "yes" : "no") },
  { key: "branded", header: "Branded", get: (d) => (d.isBranded ? "yes" : "no") },
  { key: "source", header: "Source", get: (d) => d.sourceLabel },
  { key: "gscClicks", header: "GSC clicks (28d)", get: (d) => d.gsc?.clicks ?? "" },
  { key: "gscImpressions", header: "GSC impressions (28d)", get: (d) => d.gsc?.impressions ?? "" },
];
