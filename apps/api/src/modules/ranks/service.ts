/**
 * Rank tracking: GSC average positions (derived from synced gsc_daily rows) and
 * live DataForSEO SERP ranks, stored as rank_snapshots and rolled up onto keywords.
 */
import { setDataSource } from "../../core/datasources.js";
import { AppError, notConfigured } from "../../core/errors.js";
import type { ProjectRow } from "../../core/request.js";
import type { Db } from "../../db/index.js";
import { dateInTz, nowIso, parseJson, toJson, upsert } from "../../db/helpers.js";
import { liveSerp } from "../../integrations/dataforseo.js";
import { getIntegrationConfig } from "../../integrations/store.js";
import type { JobContext } from "../automation/scheduler.js";
import { gscQueryWindow, rescoreKeywords } from "../keywords/service.js";
import { resolveMissingRecommendations, upsertRecommendation } from "../recommendations/service.js";
import { aggregateGsc, analyzeSerp, bucketFor, classifyMovement, RANK_BUCKETS, type Movement } from "./logic.js";

export type RankSource = "gsc" | "dataforseo";
export type Device = "desktop" | "mobile";

export const SOURCE_INFO = {
  gsc: { label: "GSC average position", note: "Impression-weighted average position over the last 28 days of Search Console data. Not a live rank; averages across all searches, devices and locations." },
  dataforseo: { label: "Live SERP rank (DataForSEO)", note: "Absolute organic position from a live Google.com.pk SERP (Pakistan, English, depth 100) at check time." },
};

interface SnapshotRow {
  id: number;
  keyword_id: number;
  check_date: string;
  checked_at: string;
  position: number | null;
  url: string | null;
  source: string;
  device: string;
  serp_features: string;
  competitors: string;
}

async function hasGscRows(db: Db, projectId: number) {
  return !!(await gscQueryWindow(db, projectId));
}

async function dfsConfig(db: Db, projectId: number) {
  const cfg = await getIntegrationConfig(db, projectId, "dataforseo");
  return cfg && cfg.login && cfg.password ? cfg : null;
}

export async function rankSourcesStatus(db: Db, projectId: number) {
  return {
    gsc: { available: await hasGscRows(db, projectId), ...SOURCE_INFO.gsc, window: await gscQueryWindow(db, projectId) },
    dataforseo: { available: !!(await dfsConfig(db, projectId)), ...SOURCE_INFO.dataforseo },
  };
}

/** Snapshots from GSC query rows for the given keywords. */
export async function checkFromGsc(db: Db, project: ProjectRow, keywords: Array<{ id: number; keyword: string }>) {
  const window = await gscQueryWindow(db, project.id, 28);
  if (!window) throw notConfigured("Google Search Console data", "No GSC query data has been synced yet.");
  const now = nowIso();
  let found = 0;
  for (const k of keywords) {
    const rows = await db.all<{ clicks: number; impressions: number; position: number; key2: string }>(
      "SELECT clicks, impressions, position, key2 FROM gsc_daily WHERE project_id = ? AND dimension_type = 'query' AND LOWER(key1) = LOWER(?) AND date BETWEEN ? AND ?",
      [project.id, k.keyword, window.startDate, window.endDate],
    );
    const agg = aggregateGsc(rows);
    // Top landing page for the query, when the GSC module stores query+page rows.
    const page = await db.get<{ page: string }>(
      `SELECT key2 AS page FROM gsc_daily WHERE project_id = ? AND dimension_type IN ('query_page', 'query') AND LOWER(key1) = LOWER(?) AND key2 <> '' AND date BETWEEN ? AND ?
       GROUP BY key2 ORDER BY SUM(clicks) DESC, SUM(impressions) DESC LIMIT 1`,
      [project.id, k.keyword, window.startDate, window.endDate],
    );
    if (agg.position !== null) found++;
    await upsert(
      db,
      "rank_snapshots",
      {
        project_id: project.id,
        keyword_id: k.id,
        checked_at: now,
        check_date: window.endDate,
        position: agg.position,
        url: page?.page ?? null,
        source: "gsc",
        device: "all",
        location: "All locations (GSC)",
        serp_features: "[]",
        competitors: toJson([]),
      },
      ["keyword_id", "check_date", "source", "device"],
    );
    await db.run("UPDATE keywords SET gsc_clicks = ?, gsc_impressions = ?, gsc_ctr = ?, gsc_position = ? WHERE id = ?", [agg.clicks, agg.impressions, agg.ctr, agg.position, k.id]);
  }
  return { window, checked: keywords.length, withImpressions: found };
}

/** Live SERP checks through DataForSEO. Stops cleanly when the budget is exhausted. */
export async function checkFromSerp(db: Db, project: ProjectRow, keywords: Array<{ id: number; keyword: string }>, devices: Device[], maxCalls: number) {
  const cfg = await dfsConfig(db, project.id);
  if (!cfg) throw notConfigured("DataForSEO", "Add DataForSEO credentials to run live SERP rank checks.");
  const today = dateInTz(new Date(), project.timezone || "Asia/Karachi");
  let calls = 0;
  let found = 0;
  let budgetStop: string | null = null;
  const errors: Array<{ keyword: string; error: string }> = [];
  outer: for (const k of keywords) {
    for (const device of devices) {
      if (calls >= maxCalls) break outer;
      try {
        const serp = await liveSerp(db, project.id, cfg, k.keyword, device, 100);
        calls++;
        const a = analyzeSerp(serp, project.domain);
        if (a.position !== null) found++;
        await upsert(
          db,
          "rank_snapshots",
          {
            project_id: project.id,
            keyword_id: k.id,
            checked_at: nowIso(),
            check_date: today,
            position: a.position,
            url: a.url,
            source: "dataforseo",
            device,
            location: "Pakistan",
            serp_features: toJson(a.features),
            competitors: toJson(a.competitors),
          },
          ["keyword_id", "check_date", "source", "device"],
        );
      } catch (err) {
        if (err instanceof AppError && err.code === "budget_exceeded") {
          budgetStop = err.message;
          break outer;
        }
        errors.push({ keyword: k.keyword, error: err instanceof Error ? err.message : String(err) });
        if (calls === 0 && errors.length >= 5) break outer; // provider failing on everything: stop spending retries
      }
    }
  }
  return { date: today, serpCalls: calls, found, budgetStop, errors };
}

/** Copies the preferred source's latest two snapshots onto the keyword row. */
export async function rollupKeyword(db: Db, keywordId: number): Promise<void> {
  const pick = async (source: string, device: string) =>
    db.all<SnapshotRow>("SELECT * FROM rank_snapshots WHERE keyword_id = ? AND source = ? AND device = ? ORDER BY check_date DESC LIMIT 2", [keywordId, source, device]);
  let rows = await pick("dataforseo", "desktop");
  let source = "dataforseo";
  if (!rows.length) rows = await pick("dataforseo", "mobile");
  if (!rows.length) {
    rows = await pick("gsc", "all");
    source = "gsc";
  }
  if (!rows.length) return;
  const [cur, prev] = rows;
  await db.run("UPDATE keywords SET current_position = ?, current_url = ?, previous_position = ?, position_source = ?, last_rank_check_at = ?, updated_at = ? WHERE id = ?", [
    cur.position,
    cur.url,
    prev ? prev.position : null,
    source,
    cur.checked_at,
    nowIso(),
    keywordId,
  ]);
}

export interface RankCheckOptions {
  source?: "auto" | RankSource;
  devices?: Device[];
  keywordIds?: number[];
  maxSerpCalls?: number;
}

export async function runRankCheck(db: Db, project: ProjectRow, opts: RankCheckOptions = {}) {
  const settings = parseJson<{ rankCheck?: { devices?: Device[]; maxSerpCallsPerRun?: number } }>(project.settings, {});
  const where = ["project_id = ?"];
  const params: unknown[] = [project.id];
  if (opts.keywordIds?.length) {
    where.push(`id IN (${opts.keywordIds.map(() => "?").join(",")})`);
    params.push(...opts.keywordIds);
  } else where.push("is_tracked = 1");
  const keywords = await db.all<{ id: number; keyword: string }>(`SELECT id, keyword FROM keywords WHERE ${where.join(" AND ")} ORDER BY is_seed DESC, opportunity_score DESC, id`, params);
  const src = opts.source ?? "auto";
  const gscOk = await hasGscRows(db, project.id);
  const dfsOk = !!(await dfsConfig(db, project.id));
  if (src === "gsc" && !gscOk) throw notConfigured("Google Search Console data", "No GSC query data has been synced yet.");
  if (src === "dataforseo" && !dfsOk) throw notConfigured("DataForSEO", "Add DataForSEO credentials to run live SERP rank checks.");
  if (src === "auto" && !gscOk && !dfsOk) throw notConfigured("Rank tracking sources (Google Search Console or DataForSEO)", "Connect GSC (free, average positions) and/or DataForSEO (paid, live SERP ranks) on the Integrations page.");
  const out: Record<string, unknown> = { keywords: keywords.length };
  if ((src === "auto" || src === "gsc") && gscOk) out.gsc = await checkFromGsc(db, project, keywords);
  if ((src === "auto" || src === "dataforseo") && dfsOk) {
    const devices = opts.devices?.length ? opts.devices : settings.rankCheck?.devices?.length ? settings.rankCheck.devices : (["desktop"] as Device[]);
    out.dataforseo = await checkFromSerp(db, project, keywords, devices, Math.min(opts.maxSerpCalls ?? settings.rankCheck?.maxSerpCallsPerRun ?? 50, 500));
  }
  for (const k of keywords) await rollupKeyword(db, k.id);
  await rescoreKeywords(db, project.id, keywords.map((k) => k.id));
  const movements = await computeMovements(db, project.id, {});
  await refreshRankRecommendations(db, project.id, movements.items);
  await setDataSource(db, project.id, "ranks", "live", { lastCheck: { at: nowIso(), keywords: keywords.length, gsc: !!out.gsc, dataforseo: !!out.dataforseo } });
  return out;
}

// ------------------------------------------------------------------ reporting
export interface MovementItem {
  keywordId: number;
  keyword: string;
  product: string | null;
  source: string;
  device: string;
  current: number | null;
  previous: number | null;
  currentDate: string | null;
  previousDate: string | null;
  change: number | null;
  movement: Movement;
  url: string | null;
  bucket: string;
}

/** Compares each tracked keyword's latest snapshot with an earlier one (the previous check, or the last one at least `days` older). */
export async function computeMovements(db: Db, projectId: number, opts: { days?: number; source?: string; device?: string; threshold?: number }) {
  const keywords = await db.all<{ id: number; keyword: string; product: string | null; position_source: string | null }>("SELECT id, keyword, product, position_source FROM keywords WHERE project_id = ? AND is_tracked = 1", [projectId]);
  const items: MovementItem[] = [];
  for (const k of keywords) {
    const source = opts.source ?? k.position_source;
    if (!source) continue;
    const device = opts.device ?? (source === "gsc" ? "all" : "desktop");
    const latest = await db.get<SnapshotRow>("SELECT * FROM rank_snapshots WHERE keyword_id = ? AND source = ? AND device = ? ORDER BY check_date DESC LIMIT 1", [k.id, source, device]);
    if (!latest) continue;
    let prev: SnapshotRow | undefined;
    if (opts.days) {
      const cutoff = new Date(new Date(`${latest.check_date}T00:00:00Z`).getTime() - opts.days * 86400000).toISOString().slice(0, 10);
      prev = await db.get<SnapshotRow>("SELECT * FROM rank_snapshots WHERE keyword_id = ? AND source = ? AND device = ? AND check_date <= ? ORDER BY check_date DESC LIMIT 1", [k.id, source, device, cutoff]);
    } else {
      prev = await db.get<SnapshotRow>("SELECT * FROM rank_snapshots WHERE keyword_id = ? AND source = ? AND device = ? AND check_date < ? ORDER BY check_date DESC LIMIT 1", [k.id, source, device, latest.check_date]);
    }
    const m = prev ? classifyMovement(latest.position, prev.position, opts.threshold ?? 1) : { movement: "unknown" as Movement, change: null };
    items.push({
      keywordId: k.id,
      keyword: k.keyword,
      product: k.product,
      source,
      device,
      current: latest.position,
      previous: prev?.position ?? null,
      currentDate: latest.check_date,
      previousDate: prev?.check_date ?? null,
      change: m.change,
      movement: m.movement,
      url: latest.url,
      bucket: bucketFor(latest.position),
    });
  }
  const pick = (mv: Movement) => items.filter((i) => i.movement === mv);
  return {
    items,
    gainers: pick("improved").sort((a, b) => (b.change ?? 0) - (a.change ?? 0)),
    losers: pick("declined").sort((a, b) => (a.change ?? 0) - (b.change ?? 0)),
    new: pick("new"),
    lost: pick("lost"),
    stable: pick("stable").length,
    noComparison: pick("unknown").length,
  };
}

export async function rankDistribution(db: Db, projectId: number) {
  const rows = await db.all<{ current_position: number | null; position_source: string | null; last_rank_check_at: string | null }>("SELECT current_position, position_source, last_rank_check_at FROM keywords WHERE project_id = ? AND is_tracked = 1", [projectId]);
  const counts: Record<string, number> = Object.fromEntries(RANK_BUCKETS.map((b) => [b.key, 0]));
  let unchecked = 0;
  for (const r of rows) {
    if (!r.position_source) {
      unchecked++;
      continue;
    }
    counts[bucketFor(r.current_position)]++;
  }
  const ranked = rows.filter((r) => r.current_position !== null);
  return {
    buckets: RANK_BUCKETS.map((b) => ({ key: b.key, label: b.label, count: counts[b.key] })),
    tracked: rows.length,
    checked: rows.length - unchecked,
    unchecked,
    averagePosition: ranked.length ? Math.round((ranked.reduce((a, r) => a + (r.current_position as number), 0) / ranked.length) * 10) / 10 : null,
    note: unchecked ? `${unchecked} tracked keyword(s) have never been checked; they are not counted as "not ranking".` : null,
  };
}

async function refreshRankRecommendations(db: Db, projectId: number, items: MovementItem[]) {
  const keep: string[] = [];
  const drops = items.filter((i) => (i.movement === "declined" && (i.change ?? 0) <= -3) || (i.movement === "lost" && (i.previous ?? 101) <= 20));
  for (const d of drops.slice(0, 15)) {
    const fp = `ranks:decline:${d.keywordId}`;
    keep.push(fp);
    await upsertRecommendation(db, projectId, {
      source: "ranks",
      module: "rank_tracker",
      title: d.movement === "lost" ? `"${d.keyword}" dropped out of the tracked results (was ${d.previous})` : `"${d.keyword}" fell ${Math.abs(d.change ?? 0)} positions to ${d.current}`,
      detail: "Check the ranking URL for recent content, title or indexing changes, compare with the competitors now above it, and review internal links.",
      evidence: { ...d, sourceLabel: SOURCE_INFO[d.source as RankSource]?.label ?? d.source },
      priority: (d.previous ?? 100) <= 10 ? "high" : "medium",
      confidence: "verified",
      fingerprint: fp,
    });
  }
  await resolveMissingRecommendations(db, projectId, "ranks", keep);
}

export function snapshotToDto(s: SnapshotRow) {
  return {
    checkDate: s.check_date,
    checkedAt: s.checked_at,
    position: s.position,
    url: s.url,
    source: s.source,
    sourceLabel: SOURCE_INFO[s.source as RankSource]?.label ?? s.source,
    device: s.device,
    serpFeatures: parseJson<string[]>(s.serp_features, []),
    competitors: parseJson<unknown[]>(s.competitors, []),
  };
}

// ------------------------------------------------------------------ scheduled job
export async function runScheduledCheck(ctx: JobContext): Promise<Record<string, unknown>> {
  const res = await runRankCheck(ctx.db, ctx.project, { source: "auto" });
  const gsc = res.gsc as { withImpressions: number; checked: number } | undefined;
  const dfs = res.dataforseo as { serpCalls: number; found: number; budgetStop: string | null; errors: unknown[] } | undefined;
  ctx.step("gsc_positions", gsc ? "ok" : "skipped", gsc ? `${gsc.withImpressions}/${gsc.checked} keywords had GSC impressions` : "No GSC query data");
  ctx.step("serp_check", dfs ? (dfs.budgetStop ? "skipped" : "ok") : "skipped", dfs ? `${dfs.serpCalls} SERP calls, found in ${dfs.found}${dfs.budgetStop ? `; stopped: ${dfs.budgetStop}` : ""}` : "DataForSEO not configured");
  return res;
}
