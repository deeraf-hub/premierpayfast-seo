import type { Db } from "../../db/index.js";
import { insert, nowIso, parseJson, toJson } from "../../db/helpers.js";
import { setDataSource } from "../../core/datasources.js";
import { recordUsage } from "../../core/usage.js";
import type { ProjectRow } from "../../core/request.js";
import { getIntegrationConfig } from "../../integrations/store.js";
import { runPageSpeed, type PsiResult, type PsiStrategy } from "../../integrations/psi.js";
import { resolveMissingRecommendations, upsertRecommendation } from "../recommendations/service.js";
import type { JobContext } from "../automation/scheduler.js";
import { assessCwv, scoreRating, THRESHOLDS, type FieldInput, type LabInput } from "./cwv.js";

export const STRATEGIES: PsiStrategy[] = ["mobile", "desktop"];

export interface PerformanceRunRow {
  id: number;
  project_id: number;
  url: string;
  strategy: string;
  checked_at: string;
  performance_score: number | null;
  accessibility_score: number | null;
  best_practices_score: number | null;
  seo_score: number | null;
  lcp_ms: number | null;
  fcp_ms: number | null;
  cls: number | null;
  tbt_ms: number | null;
  speed_index_ms: number | null;
  tti_ms: number | null;
  field_data: string | null;
  opportunities: string;
  diagnostics: string;
  source: string;
  error: string | null;
}

export interface Opportunity {
  id: string;
  title: string;
  description: string;
  savingsMs: number | null;
  displayValue: string | null;
  group: string;
}

/** Maps a PSI result to a performance_runs row (pure, testable). */
export function psiResultToRow(projectId: number, url: string, r: PsiResult): Record<string, unknown> {
  return {
    project_id: projectId,
    url,
    strategy: r.strategy,
    checked_at: r.fetchedAt || nowIso(),
    performance_score: r.scores.performance,
    accessibility_score: r.scores.accessibility,
    best_practices_score: r.scores.bestPractices,
    seo_score: r.scores.seo,
    lcp_ms: r.lab.lcpMs,
    fcp_ms: r.lab.fcpMs,
    cls: r.lab.cls,
    tbt_ms: r.lab.tbtMs,
    speed_index_ms: r.lab.speedIndexMs,
    tti_ms: r.lab.ttiMs,
    field_data: toJson({ ...r.field, finalUrl: r.finalUrl, lighthouseVersion: r.lighthouseVersion }),
    opportunities: toJson(r.opportunities.slice(0, 40)),
    diagnostics: toJson([
      ...r.diagnostics.slice(0, 40),
      ...r.seoAudits.slice(0, 20).map((a) => ({ ...a, group: "seo-audit" })),
    ]),
    source: "psi",
    error: null,
  };
}

/** Converts a stored row into the dashboard DTO, keeping lab and field data strictly separate. */
export function runToDto(row: PerformanceRunRow, opts: { includeDetails?: boolean } = {}) {
  const field = parseJson<(FieldInput & { finalUrl?: string; lighthouseVersion?: string | null }) | null>(row.field_data, null);
  const lab: LabInput | null = row.error
    ? null
    : { lcpMs: row.lcp_ms, fcpMs: row.fcp_ms, cls: row.cls, tbtMs: row.tbt_ms, speedIndexMs: row.speed_index_ms };
  const assessment = row.error ? null : assessCwv(lab, field);
  const opportunities = parseJson<Opportunity[]>(row.opportunities, []);
  return {
    id: row.id,
    url: row.url,
    strategy: row.strategy,
    checkedAt: row.checked_at,
    source: row.source,
    error: row.error,
    scores: {
      performance: row.performance_score,
      accessibility: row.accessibility_score,
      bestPractices: row.best_practices_score,
      seo: row.seo_score,
      performanceRating: scoreRating(row.performance_score),
    },
    lab: row.error
      ? null
      : {
          kind: "lab" as const,
          note: "Lighthouse lab test: one simulated page load. Diagnostic only, not used by Google for ranking.",
          lcpMs: row.lcp_ms,
          fcpMs: row.fcp_ms,
          cls: row.cls,
          tbtMs: row.tbt_ms,
          speedIndexMs: row.speed_index_ms,
          ttiMs: row.tti_ms,
        },
    field: row.error
      ? null
      : {
          kind: "field" as const,
          available: !!field?.available,
          scope: field?.scope ?? null,
          overallCategory: field?.overallCategory ?? null,
          note: field?.available
            ? field.scope === "origin"
              ? "Chrome UX Report data for the whole origin (this URL has too little traffic for page-level data)."
              : "Chrome UX Report data for this URL: real Chrome users, 75th percentile, last 28 days."
            : "Field data unavailable: the Chrome UX Report has insufficient real-user data for this URL and origin.",
          lcp: field?.lcp ?? null,
          inp: field?.inp ?? null,
          cls: field?.cls ?? null,
          fcp: field?.fcp ?? null,
          ttfb: field?.ttfb ?? null,
        },
    finalUrl: field?.finalUrl ?? null,
    lighthouseVersion: field?.lighthouseVersion ?? null,
    assessment,
    opportunitiesCount: opportunities.length,
    topOpportunities: opportunities.slice(0, 3),
    ...(opts.includeDetails ? { opportunities, diagnostics: parseJson<unknown[]>(row.diagnostics, []) } : {}),
  };
}

export function projectSettings(project: ProjectRow): Record<string, any> {
  return parseJson<Record<string, any>>(project.settings, {});
}

/** Absolute key-page URLs for the project (settings.keyPages are paths relative to base_url). */
export function keyPageUrls(project: ProjectRow): string[] {
  const settings = projectSettings(project);
  const paths: string[] = Array.isArray(settings.keyPages) && settings.keyPages.length ? settings.keyPages : ["/"];
  const out: string[] = [];
  for (const p of paths) {
    try {
      const u = new URL(String(p), project.base_url.endsWith("/") ? project.base_url : project.base_url + "/").toString();
      if (!out.includes(u)) out.push(u);
    } catch {
      /* skip invalid */
    }
  }
  return out;
}

export function isProjectUrl(project: ProjectRow, url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
    const domain = project.domain.replace(/^www\./, "").toLowerCase();
    return host === domain || host.endsWith("." + domain);
  } catch {
    return false;
  }
}

const running = new Map<number, { startedAt: string; total: number; done: number; current: string | null }>();

export function getPerformanceStatus(projectId: number) {
  const r = running.get(projectId);
  return r ? { running: true, ...r } : { running: false };
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

/** Runs PSI for one URL/strategy and stores the result (or the error). Never throws. */
export async function runAndStore(db: Db, project: ProjectRow, url: string, strategy: PsiStrategy) {
  const cfg = await getIntegrationConfig(db, project.id, "psi");
  try {
    const result = await runPageSpeed(cfg, url, strategy);
    await recordUsage(db, project.id, "psi", 1, 1, 0);
    const id = await insert(db, "performance_runs", psiResultToRow(project.id, url, result));
    return { id, url, strategy, ok: true as const, error: null };
  } catch (err) {
    // Never persist the API key that may appear in the request URL of an HTTP error.
    const message = (err instanceof Error ? err.message : String(err)).replace(/([?&]key=)[^&\s]+/gi, "$1REDACTED");
    const hint = /429|quota|rate/i.test(message) && !cfg?.api_key ? " (no PageSpeed API key configured: keyless quota is very low)" : "";
    const id = await insert(db, "performance_runs", {
      project_id: project.id,
      url,
      strategy,
      checked_at: nowIso(),
      opportunities: "[]",
      diagnostics: "[]",
      source: "psi",
      error: (message + hint).slice(0, 1000),
    });
    return { id, url, strategy, ok: false as const, error: message + hint };
  }
}

export interface RunChecksOptions {
  urls: string[];
  strategies: PsiStrategy[];
  spacingMs?: number;
  log?: (msg: string) => void;
}

/** Sequential PSI runs with spacing. Refreshes recommendations afterwards. */
export async function runPerformanceChecks(db: Db, project: ProjectRow, opts: RunChecksOptions) {
  if (running.has(project.id)) throw new Error("A performance check is already running for this project.");
  const jobs = opts.urls.flatMap((url) => opts.strategies.map((strategy) => ({ url, strategy })));
  const state = { startedAt: nowIso(), total: jobs.length, done: 0, current: null as string | null };
  running.set(project.id, state);
  const results: Array<Awaited<ReturnType<typeof runAndStore>>> = [];
  try {
    for (let i = 0; i < jobs.length; i++) {
      const j = jobs[i];
      state.current = `${j.url} (${j.strategy})`;
      opts.log?.(`PageSpeed ${j.strategy}: ${j.url}`);
      const r = await runAndStore(db, project, j.url, j.strategy);
      results.push(r);
      if (!r.ok) opts.log?.(`  error: ${r.error}`);
      state.done++;
      if (i < jobs.length - 1) await sleep(opts.spacingMs ?? 1500);
    }
    const ok = results.filter((r) => r.ok).length;
    const failed = results.length - ok;
    if (ok > 0) {
      const recs = await syncPerformanceRecommendations(db, project.id);
      await setDataSource(db, project.id, "performance", "live", { checked: results.length, ok, failed, recommendations: recs });
    } else if (results.length) {
      await setDataSource(db, project.id, "performance", "none", { checked: results.length, ok, failed }, results[0].error ?? "All PageSpeed runs failed");
    }
    return { checked: results.length, ok, failed, results };
  } finally {
    running.delete(project.id);
  }
}

export async function latestRuns(db: Db, projectId: number, opts: { successfulOnly?: boolean } = {}): Promise<PerformanceRunRow[]> {
  const cond = opts.successfulOnly ? "AND error IS NULL" : "";
  return db.all<PerformanceRunRow>(
    `SELECT * FROM performance_runs WHERE id IN (SELECT MAX(id) FROM performance_runs WHERE project_id = ? ${cond} GROUP BY url, strategy) ORDER BY url, strategy`,
    [projectId],
  );
}

export interface AggregatedOpportunity {
  id: string;
  title: string;
  group: string;
  pages: number;
  totalSavingsMs: number;
  maxSavingsMs: number;
  strategies: string[];
  urls: string[];
}

export function aggregateOpportunities(rows: Array<Pick<PerformanceRunRow, "url" | "strategy" | "opportunities">>): AggregatedOpportunity[] {
  const map = new Map<string, AggregatedOpportunity>();
  for (const row of rows) {
    for (const o of parseJson<Opportunity[]>(row.opportunities, [])) {
      const e = map.get(o.id) ?? { id: o.id, title: o.title, group: o.group, pages: 0, totalSavingsMs: 0, maxSavingsMs: 0, strategies: [], urls: [] };
      if (!e.urls.includes(row.url)) {
        e.urls.push(row.url);
        e.pages++;
      }
      if (!e.strategies.includes(row.strategy)) e.strategies.push(row.strategy);
      e.totalSavingsMs += o.savingsMs ?? 0;
      e.maxSavingsMs = Math.max(e.maxSavingsMs, o.savingsMs ?? 0);
      map.set(o.id, e);
    }
  }
  return Array.from(map.values()).sort((a, b) => b.totalSavingsMs - a.totalSavingsMs || b.pages - a.pages);
}

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/** Recommendations for failing field vitals, poor lab performance and large opportunities. */
export async function syncPerformanceRecommendations(db: Db, projectId: number): Promise<number> {
  const rows = await latestRuns(db, projectId, { successfulOnly: true });
  const keep: string[] = [];
  const add = async (key: string, rec: Omit<Parameters<typeof upsertRecommendation>[2], "fingerprint" | "source" | "module">) => {
    const fingerprint = `performance:${key}`;
    keep.push(fingerprint);
    await upsertRecommendation(db, projectId, { ...rec, source: "performance", module: "performance", fingerprint });
  };

  // Field (CrUX) failures, grouped per metric and strategy.
  for (const metric of ["lcp", "inp", "cls"] as const) {
    for (const strategy of ["mobile", "desktop"]) {
      const failing = rows
        .filter((r) => r.strategy === strategy)
        .map((r) => ({ r, a: assessCwv(null, parseJson<FieldInput | null>(r.field_data, null)) }))
        .map(({ r, a }) => ({ r, m: a.metrics.find((m) => m.key === metric)!.field }))
        .filter(({ m }) => m && (m.rating === "poor" || m.rating === "needs_improvement"));
      if (!failing.length) continue;
      const t = THRESHOLDS[metric];
      const anyPoor = failing.some((f) => f.m!.rating === "poor");
      await add(`field-${metric}-${strategy}`, {
        title: `Improve ${t.label} for ${strategy} users (field data)`,
        detail: `${failing.length} page(s) do not meet the "good" ${t.label} threshold (${t.unit === "ms" ? `${t.good} ms` : t.good}) in Chrome UX Report field data at the 75th percentile.`,
        evidence: {
          kind: "field",
          threshold: { good: t.good, poor: t.poor, unit: t.unit },
          pages: failing.map((f) => ({ url: f.r.url, value: f.m!.value, rating: f.m!.rating, checkedAt: f.r.checked_at })),
        },
        priority: anyPoor ? "high" : "medium",
        expectedImpact: "Core Web Vitals are a page experience signal; better field metrics also reduce bounce on merchant sign-up pages.",
        confidence: "verified",
      });
    }
  }

  // Poor lab performance score (diagnostic).
  const poorLab = rows.filter((r) => r.performance_score !== null && r.performance_score < 50);
  if (poorLab.length) {
    await add("lab-score-poor", {
      title: `Lighthouse performance score below 50 on ${poorLab.length} page test(s)`,
      detail: "Lab tests are simulated loads and are diagnostic; use them to find the causes behind slow field metrics.",
      evidence: { kind: "lab", pages: poorLab.map((r) => ({ url: r.url, strategy: r.strategy, score: r.performance_score, checkedAt: r.checked_at })) },
      priority: poorLab.some((r) => r.strategy === "mobile") ? "medium" : "low",
      expectedImpact: "Faster loads for visitors on mobile networks.",
      confidence: "verified",
    });
  }

  // Largest recurring opportunities.
  const agg = aggregateOpportunities(rows).filter((o) => o.maxSavingsMs >= 500 || (o.pages >= 3 && o.totalSavingsMs >= 1000));
  for (const o of agg.slice(0, 6)) {
    await add(`opportunity-${o.id}`, {
      title: `${o.title} (${o.pages} page${o.pages === 1 ? "" : "s"})`,
      detail: `Lighthouse estimates up to ${Math.round(o.maxSavingsMs)} ms of savings on a single page. Pages: ${o.urls.map(pathOf).slice(0, 8).join(", ")}.`,
      evidence: { kind: "lab", auditId: o.id, group: o.group, pages: o.urls, strategies: o.strategies, maxSavingsMs: o.maxSavingsMs, totalSavingsMs: o.totalSavingsMs },
      priority: o.maxSavingsMs >= 1500 ? "high" : "medium",
      expectedImpact: "Estimated lab savings; real-user improvement varies.",
      confidence: "estimated",
    });
  }

  await resolveMissingRecommendations(db, projectId, "performance", keep);
  return keep.length;
}

/** Picks pages whose last mobile check is oldest, so capped daily runs rotate through all key pages. */
export async function pagesDueForCheck(db: Db, project: ProjectRow, cap: number): Promise<string[]> {
  const urls = keyPageUrls(project);
  const last = await db.all<{ url: string; last: string }>(
    "SELECT url, MAX(checked_at) AS last FROM performance_runs WHERE project_id = ? GROUP BY url",
    [project.id],
  );
  const lastMap = new Map(last.map((r) => [r.url, r.last]));
  const home = urls[0];
  const ordered = [...urls].sort((a, b) => (lastMap.get(a) ?? "").localeCompare(lastMap.get(b) ?? ""));
  // Always include the home page.
  const picked = [home, ...ordered.filter((u) => u !== home)].slice(0, Math.max(1, cap));
  return picked;
}

/** Scheduled job: daily 09:30 Asia/Karachi. */
export async function runScheduledCheck(ctx: JobContext) {
  const { db, project } = ctx;
  const settings = projectSettings(project).performance ?? {};
  const cfg = await getIntegrationConfig(db, project.id, "psi");
  const hasKey = !!cfg?.api_key;
  // Without an API key the keyless quota is tiny, so keep runs very small.
  const cap = Number(settings.maxPagesPerRun ?? (hasKey ? 6 : 2));
  const strategies: PsiStrategy[] = Array.isArray(settings.strategies) && settings.strategies.length ? settings.strategies : hasKey ? STRATEGIES : ["mobile"];
  const urls = await pagesDueForCheck(db, project, cap);
  ctx.step("select-pages", "ok", `${urls.length} page(s) Ã— ${strategies.join("+")}${hasKey ? "" : " (keyless PageSpeed quota)"}`);
  const res = await runPerformanceChecks(db, project, { urls, strategies, spacingMs: Number(settings.spacingMs ?? 3000), log: ctx.log });
  ctx.step("pagespeed", res.failed && !res.ok ? "failed" : "ok", `${res.ok} ok, ${res.failed} failed`);
  if (res.ok === 0 && res.failed > 0) throw new Error(`All ${res.failed} PageSpeed runs failed: ${res.results[0]?.error ?? "unknown error"}`);
  return { checked: res.checked, ok: res.ok, failed: res.failed, errors: res.results.filter((r) => !r.ok).map((r) => ({ url: r.url, strategy: r.strategy, error: r.error })) };
}
