/**
 * Competitor intelligence: DataForSEO domain metrics, ranked keywords, keyword gaps
 * and organic competitor discovery from tracked SERPs. Only verified competitor
 * domains are analysed with paid calls unless explicitly requested.
 */
import { setDataSource } from "../../core/datasources.js";
import { AppError } from "../../core/errors.js";
import type { ProjectRow } from "../../core/request.js";
import type { Db } from "../../db/index.js";
import { nowIso, parseJson, toJson, upsert } from "../../db/helpers.js";
import { backlinkSummary, domainRankOverview, rankedKeywords, type RankedKeyword } from "../../integrations/dataforseo.js";
import type { JobContext } from "../automation/scheduler.js";
import { requireDataForSeo } from "../keywords/service.js";
import { rootDomain } from "../ranks/logic.js";
import { resolveMissingRecommendations, upsertRecommendation } from "../recommendations/service.js";
import { classifyGap, discoverOrganicCompetitors, GAP_LABELS, type SnapshotCompetitors } from "./logic.js";

export interface CompetitorRow {
  id: number;
  project_id: number;
  domain: string;
  name: string;
  type: string;
  notes: string | null;
  metrics: string;
  metrics_source: string | null;
  is_active: number;
  last_analyzed_at: string | null;
  created_at: string;
  verified: number;
  verified_at: string | null;
  verified_by: number | null;
  serp_overlap: number | null;
}

export const TYPE_LABELS: Record<string, string> = {
  commercial: "Commercial competitor (same market / products)",
  organic: "Search competitor (competes for our keywords)",
  both: "Commercial and search competitor",
};

export function competitorToDto(r: CompetitorRow, extra: Record<string, unknown> = {}) {
  const metrics = parseJson<Record<string, any>>(r.metrics, {});
  return {
    id: r.id,
    domain: r.domain,
    name: r.name,
    type: r.type,
    typeLabel: TYPE_LABELS[r.type] ?? r.type,
    notes: r.notes,
    isActive: r.is_active === 1,
    verified: r.verified === 1,
    verifiedAt: r.verified_at,
    verificationNote: r.verified === 1 ? null : "Domain not yet confirmed by the team. Paid analysis is skipped until it is verified.",
    serpOverlap: r.serp_overlap,
    metrics: {
      organicKeywords: metrics.overview?.organic_keywords ?? null,
      organicTrafficEstimate: metrics.overview?.organic_etv ?? null,
      organicTrafficNote: metrics.overview?.organic_etv !== undefined ? "DataForSEO estimated traffic value (ETV), a model estimate rather than measured visits." : null,
      positions: metrics.overview ? { pos1: metrics.overview.pos_1, pos2_3: metrics.overview.pos_2_3, pos4_10: metrics.overview.pos_4_10, pos11_20: metrics.overview.pos_11_20, pos21_50: metrics.overview.pos_21_50 } : null,
      backlinks: metrics.backlinks?.backlinks ?? null,
      referringDomains: metrics.backlinks?.referring_domains ?? null,
      domainRank: metrics.backlinks?.rank ?? null,
      rankedKeywordsFetched: metrics.rankedKeywordsFetched ?? null,
      errors: metrics.errors ?? [],
    },
    metricsSource: r.metrics_source,
    metricsAvailable: !!r.metrics_source,
    lastAnalyzedAt: r.last_analyzed_at,
    createdAt: r.created_at,
    ...extra,
  };
}

interface DomainMetrics {
  overview: Awaited<ReturnType<typeof domainRankOverview>> | null;
  backlinks: Awaited<ReturnType<typeof backlinkSummary>> | null;
  ranked: RankedKeyword[];
  errors: Array<{ call: string; error: string }>;
}

async function fetchDomainMetrics(db: Db, projectId: number, cfg: Record<string, unknown>, domain: string, rankedLimit: number): Promise<DomainMetrics> {
  const out: DomainMetrics = { overview: null, backlinks: null, ranked: [], errors: [] };
  const attempt = async <T>(call: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof AppError && err.code === "budget_exceeded") throw err;
      out.errors.push({ call, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  };
  out.overview = await attempt("domain_rank_overview", () => domainRankOverview(db, projectId, cfg, domain));
  out.ranked = (await attempt("ranked_keywords", () => rankedKeywords(db, projectId, cfg, domain, rankedLimit))) ?? [];
  out.backlinks = await attempt("backlinks_summary", () => backlinkSummary(db, projectId, cfg, domain));
  return out;
}

export interface RefreshOptions {
  competitorIds?: number[];
  includeUnverified?: boolean;
  includeOwnDomain?: boolean;
  rankedLimit?: number;
}

export async function refreshCompetitors(db: Db, project: ProjectRow, opts: RefreshOptions = {}) {
  const cfg = await requireDataForSeo(db, project.id);
  const rankedLimit = Math.min(Math.max(opts.rankedLimit ?? 200, 10), 1000);
  const where = ["project_id = ?", "is_active = 1"];
  const params: unknown[] = [project.id];
  if (opts.competitorIds?.length) {
    where.push(`id IN (${opts.competitorIds.map(() => "?").join(",")})`);
    params.push(...opts.competitorIds);
  }
  if (!opts.includeUnverified) where.push("verified = 1");
  const list = await db.all<CompetitorRow>(`SELECT * FROM competitors WHERE ${where.join(" AND ")} ORDER BY name`, params);
  const skippedUnverified = opts.includeUnverified
    ? []
    : (await db.all<{ name: string; domain: string }>("SELECT name, domain FROM competitors WHERE project_id = ? AND is_active = 1 AND verified = 0", [project.id])).map((c) => `${c.name} (${c.domain})`);
  const now = nowIso();
  const result: Record<string, unknown> = { analysed: [] as unknown[], skippedUnverified, budgetStop: null as string | null };
  const ourDomain = rootDomain(project.domain);

  // Our own ranked keywords are the baseline for gap analysis.
  const ourRanks = new Map<string, { position: number | null; url: string | null }>();
  try {
    if (opts.includeOwnDomain ?? true) {
      const own = await fetchDomainMetrics(db, project.id, cfg, ourDomain, Math.max(rankedLimit, 500));
      await db.run("INSERT INTO domain_snapshots (project_id, domain, competitor_id, is_own, metrics, source, checked_at) VALUES (?, ?, NULL, 1, ?, 'dataforseo', ?)", [
        project.id,
        ourDomain,
        toJson({ overview: own.overview, backlinks: own.backlinks, rankedKeywordsFetched: own.ranked.length, errors: own.errors }),
        now,
      ]);
      if (own.ranked.length) {
        await db.run("DELETE FROM own_ranked_keywords WHERE project_id = ?", [project.id]);
        for (const k of own.ranked) {
          await upsert(db, "own_ranked_keywords", { project_id: project.id, keyword: k.keyword, position: k.position, url: k.url || null, volume: k.search_volume, source: "dataforseo", checked_at: now }, ["project_id", "keyword"]);
        }
      }
      result.ownDomain = { domain: ourDomain, rankedKeywords: own.ranked.length, errors: own.errors };
    }
    for (const r of await db.all<{ keyword: string; position: number | null; url: string | null }>("SELECT keyword, position, url FROM own_ranked_keywords WHERE project_id = ?", [project.id])) ourRanks.set(r.keyword.toLowerCase(), { position: r.position, url: r.url });
    // Tracked keyword positions fill in where DataForSEO did not list us.
    for (const r of await db.all<{ keyword: string; current_position: number | null; current_url: string | null }>("SELECT keyword, current_position, current_url FROM keywords WHERE project_id = ? AND current_position IS NOT NULL", [project.id])) {
      if (!ourRanks.has(r.keyword.toLowerCase())) ourRanks.set(r.keyword.toLowerCase(), { position: r.current_position, url: r.current_url });
    }

    for (const c of list) {
      const m = await fetchDomainMetrics(db, project.id, cfg, rootDomain(c.domain), rankedLimit);
      const metrics = { overview: m.overview, backlinks: m.backlinks, rankedKeywordsFetched: m.ranked.length, errors: m.errors, checkedAt: now };
      await db.run("UPDATE competitors SET metrics = ?, metrics_source = 'dataforseo', last_analyzed_at = ? WHERE id = ?", [toJson(metrics), now, c.id]);
      await db.run("INSERT INTO domain_snapshots (project_id, domain, competitor_id, is_own, metrics, source, checked_at) VALUES (?, ?, ?, 0, ?, 'dataforseo', ?)", [project.id, c.domain, c.id, toJson(metrics), now]);
      let gaps = 0;
      if (m.ranked.length) {
        await db.run("DELETE FROM competitor_keywords WHERE competitor_id = ?", [c.id]);
        for (const k of m.ranked) {
          const ours = ourRanks.get(k.keyword.toLowerCase());
          const gap = classifyGap(k.position, ours?.position ?? null);
          if (gap === "missing" || gap === "weaker") gaps++;
          await upsert(
            db,
            "competitor_keywords",
            { project_id: project.id, competitor_id: c.id, keyword: k.keyword, position: k.position, url: k.url || null, volume: k.search_volume, our_position: ours?.position ?? null, our_url: ours?.url ?? null, gap_type: gap, source: "dataforseo", checked_at: now },
            ["competitor_id", "keyword"],
          );
        }
      }
      (result.analysed as unknown[]).push({ id: c.id, domain: c.domain, rankedKeywords: m.ranked.length, gaps, errors: m.errors });
    }
  } catch (err) {
    if (err instanceof AppError && err.code === "budget_exceeded") result.budgetStop = err.message;
    else throw err;
  }
  await refreshCompetitorRecommendations(db, project.id);
  await setDataSource(db, project.id, "competitors", "live", { lastRefresh: { at: now, analysed: (result.analysed as unknown[]).length, skippedUnverified: skippedUnverified.length, budgetStop: result.budgetStop } });
  return result;
}

/** Organic competitors seen in our tracked SERPs (from DataForSEO rank snapshots). */
export async function discoverCompetitors(db: Db, project: ProjectRow, opts: { topN?: number; minOverlap?: number; includePlatforms?: boolean } = {}) {
  const rows = await db.all<{ keyword: string; competitors: string }>(
    `SELECT k.keyword, s.competitors FROM rank_snapshots s JOIN keywords k ON k.id = s.keyword_id
      WHERE s.project_id = ? AND s.source = 'dataforseo' AND k.is_tracked = 1
        AND s.check_date = (SELECT MAX(s2.check_date) FROM rank_snapshots s2 WHERE s2.keyword_id = s.keyword_id AND s2.source = 'dataforseo' AND s2.device = s.device)
        AND s.device = 'desktop'`,
    [project.id],
  );
  if (!rows.length) {
    return { available: false, reason: "No live SERP rank checks yet. Run a DataForSEO rank check for tracked keywords to discover search competitors.", items: [], keywordsAnalysed: 0 };
  }
  const tracked = (await db.all<{ domain: string }>("SELECT domain FROM competitors WHERE project_id = ?", [project.id])).map((r) => r.domain);
  const snaps: SnapshotCompetitors[] = rows.map((r) => ({ keyword: r.keyword, competitors: parseJson(r.competitors, []) }));
  const items = discoverOrganicCompetitors(snaps, project.domain, tracked, opts);
  // keep the overlap count on tracked competitors fresh
  for (const it of items.filter((i) => i.alreadyTracked)) {
    await db.run("UPDATE competitors SET serp_overlap = ? WHERE project_id = ? AND (domain = ? OR domain = ?)", [it.overlap, project.id, it.domain, `www.${it.domain}`]);
  }
  return { available: true, keywordsAnalysed: rows.length, method: `Domains appearing in the top ${opts.topN ?? 10} organic results for at least ${opts.minOverlap ?? 2} tracked keywords (latest desktop SERP per keyword). Social and video platforms are excluded unless requested.`, items };
}

export async function comparison(db: Db, project: ProjectRow) {
  const own = await db.get<{ metrics: string; checked_at: string }>("SELECT metrics, checked_at FROM domain_snapshots WHERE project_id = ? AND is_own = 1 ORDER BY checked_at DESC LIMIT 1", [project.id]);
  const ownM = parseJson<Record<string, any>>(own?.metrics, {});
  const comps = await db.all<CompetitorRow>("SELECT * FROM competitors WHERE project_id = ? AND is_active = 1 ORDER BY name", [project.id]);
  const tracked = await db.all<{ id: number; keyword: string; current_position: number | null }>("SELECT id, keyword, current_position FROM keywords WHERE project_id = ? AND is_tracked = 1 ORDER BY keyword", [project.id]);
  const ck = await db.all<{ competitor_id: number; keyword: string; position: number | null }>("SELECT competitor_id, keyword, position FROM competitor_keywords WHERE project_id = ?", [project.id]);
  const ckMap = new Map(ck.map((r) => [`${r.competitor_id}|${r.keyword.toLowerCase()}`, r.position]));
  const row = (domain: string, isOwn: boolean, m: Record<string, any>, checkedAt: string | null, id: number | null, name: string, verified: boolean) => ({
    id,
    name,
    domain,
    isOwn,
    verified,
    organicKeywords: m.overview?.organic_keywords ?? null,
    organicTrafficEstimate: m.overview?.organic_etv ?? null,
    top3: m.overview ? (m.overview.pos_1 ?? 0) + (m.overview.pos_2_3 ?? 0) : null,
    top10: m.overview ? (m.overview.pos_1 ?? 0) + (m.overview.pos_2_3 ?? 0) + (m.overview.pos_4_10 ?? 0) : null,
    backlinks: m.backlinks?.backlinks ?? null,
    referringDomains: m.backlinks?.referring_domains ?? null,
    domainRank: m.backlinks?.rank ?? null,
    checkedAt,
  });
  return {
    columns: ["organicKeywords", "organicTrafficEstimate", "top3", "top10", "backlinks", "referringDomains", "domainRank"],
    notes: { organicTrafficEstimate: "DataForSEO ETV: modelled estimate, not measured traffic.", nulls: "null = not fetched yet or not returned by the provider." },
    domains: [
      row(rootDomain(project.domain), true, ownM, own?.checked_at ?? null, null, project.name, true),
      ...comps.map((c) => row(c.domain, false, parseJson(c.metrics, {}), c.last_analyzed_at, c.id, c.name, c.verified === 1)),
    ],
    trackedKeywords: tracked.map((t) => ({
      keyword: t.keyword,
      ours: t.current_position,
      competitors: Object.fromEntries(comps.map((c) => [c.domain, ckMap.get(`${c.id}|${t.keyword.toLowerCase()}`) ?? null])),
    })),
    available: !!own || comps.some((c) => !!c.metrics_source),
  };
}

export async function refreshCompetitorRecommendations(db: Db, projectId: number) {
  const keep: string[] = [];
  const unverified = await db.all<{ name: string; domain: string }>("SELECT name, domain FROM competitors WHERE project_id = ? AND is_active = 1 AND verified = 0", [projectId]);
  if (unverified.length) {
    const fp = "competitors:verify-domains";
    keep.push(fp);
    await upsertRecommendation(db, projectId, {
      source: "competitors",
      module: "competitor_intelligence",
      title: `Confirm ${unverified.length} competitor domain${unverified.length > 1 ? "s" : ""} before analysis`,
      detail: "Competitor candidates came from the brief. Confirm each domain (and whether it is a commercial or search competitor) so paid analysis is not spent on the wrong site.",
      evidence: { competitors: unverified },
      priority: "medium",
      confidence: "verified",
      fingerprint: fp,
    });
  }
  const gaps = await db.all<{ keyword: string; volume: number | null; competitors: number; best: number }>(
    `SELECT keyword, MAX(volume) AS volume, COUNT(DISTINCT competitor_id) AS competitors, MIN(position) AS best
       FROM competitor_keywords WHERE project_id = ? AND gap_type = 'missing' AND volume IS NOT NULL
       GROUP BY keyword HAVING COUNT(DISTINCT competitor_id) >= 2 ORDER BY MAX(volume) DESC LIMIT 10`,
    [projectId],
  );
  for (const g of gaps) {
    const fp = `competitors:gap:${g.keyword.toLowerCase()}`;
    keep.push(fp);
    await upsertRecommendation(db, projectId, {
      source: "competitors",
      module: "competitor_intelligence",
      title: `Content gap: "${g.keyword}" (${g.competitors} competitors rank, we do not)`,
      detail: "Review search intent and decide whether an existing product page should target it or a new page/article is needed. Add it to the keyword list to track.",
      evidence: { ...g, volumeSource: "dataforseo", gapType: GAP_LABELS.missing },
      priority: (g.volume ?? 0) >= 500 ? "high" : "medium",
      confidence: "verified",
      fingerprint: fp,
    });
  }
  await resolveMissingRecommendations(db, projectId, "competitors", keep);
}

export async function runScheduledRefresh(ctx: JobContext): Promise<Record<string, unknown>> {
  const { db, project } = ctx;
  await requireDataForSeo(db, project.id); // throws integration_not_configured → run recorded as skipped
  const verified = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM competitors WHERE project_id = ? AND is_active = 1 AND verified = 1", [project.id]);
  if (!Number(verified?.c ?? 0)) {
    await refreshCompetitorRecommendations(db, project.id);
    ctx.step("refresh", "skipped", "No verified competitor domains. Verify competitors in Competitor Intelligence first.");
    return { skipped: true, reason: "no_verified_competitors" };
  }
  const settings = parseJson<{ competitors?: { rankedLimit?: number } }>(project.settings, {});
  const res = await refreshCompetitors(db, project, { rankedLimit: settings.competitors?.rankedLimit ?? 200 });
  ctx.step("refresh", res.budgetStop ? "skipped" : "ok", `${(res.analysed as unknown[]).length} competitors analysed${res.budgetStop ? `; stopped: ${res.budgetStop}` : ""}`);
  const disc = await discoverCompetitors(db, project);
  ctx.step("discover", disc.available ? "ok" : "skipped", disc.available ? `${disc.items.length} search competitors found in tracked SERPs` : String(disc.reason));
  return { ...res, discovered: disc.items.length };
}
