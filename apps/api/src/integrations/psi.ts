import { fetchJson, retry } from "../core/http.js";
import type { IntegrationConfig } from "./store.js";

export type PsiStrategy = "mobile" | "desktop";

export interface PsiFieldMetric {
  percentile: number;
  category: string; // FAST | AVERAGE | SLOW
}

export interface PsiResult {
  url: string;
  finalUrl: string;
  strategy: PsiStrategy;
  fetchedAt: string;
  scores: { performance: number | null; accessibility: number | null; bestPractices: number | null; seo: number | null };
  lab: {
    lcpMs: number | null;
    fcpMs: number | null;
    cls: number | null;
    tbtMs: number | null;
    speedIndexMs: number | null;
    ttiMs: number | null;
  };
  field: {
    available: boolean;
    scope: "url" | "origin" | null;
    overallCategory: string | null;
    lcp?: PsiFieldMetric;
    inp?: PsiFieldMetric;
    cls?: PsiFieldMetric;
    fcp?: PsiFieldMetric;
    ttfb?: PsiFieldMetric;
  };
  opportunities: Array<{
    id: string;
    title: string;
    description: string;
    savingsMs: number | null;
    displayValue: string | null;
    group: string;
  }>;
  diagnostics: Array<{ id: string; title: string; displayValue: string | null; score: number | null; group: string }>;
  seoAudits: Array<{ id: string; title: string; score: number | null; displayValue: string | null }>;
  lighthouseVersion: string | null;
}

const AUDIT_GROUPS: Record<string, string> = {
  "render-blocking-resources": "scripts & css",
  "unused-javascript": "scripts",
  "unused-css-rules": "css",
  "unminified-javascript": "scripts",
  "unminified-css": "css",
  "uses-optimized-images": "images",
  "modern-image-formats": "images",
  "uses-responsive-images": "images",
  "offscreen-images": "images",
  "efficient-animated-content": "images",
  "server-response-time": "server",
  "uses-long-cache-ttl": "caching",
  "uses-text-compression": "server",
  "third-party-summary": "third-party",
  "third-party-facades": "third-party",
  "font-display": "fonts",
  "legacy-javascript": "scripts",
  "dom-size": "html",
  "bootup-time": "scripts",
  "mainthread-work-breakdown": "scripts",
  "largest-contentful-paint-element": "images",
  "layout-shift-elements": "layout",
  "uses-rel-preconnect": "network",
  redirects: "network",
  "duplicated-javascript": "scripts",
  "total-byte-weight": "network",
  "lcp-lazy-loaded": "images",
  "prioritize-lcp-image": "images",
  "critical-request-chains": "network",
  viewport: "mobile",
};

type AnyRec = Record<string, any>;

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export async function runPageSpeed(cfg: IntegrationConfig | null, url: string, strategy: PsiStrategy): Promise<PsiResult> {
  const params = new URLSearchParams();
  params.set("url", url);
  params.set("strategy", strategy);
  for (const c of ["performance", "accessibility", "best-practices", "seo"]) params.append("category", c);
  if (cfg?.api_key) params.set("key", String(cfg.api_key));
  const endpoint = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${params.toString()}`;
  const data = await retry(() => fetchJson<AnyRec>(endpoint, { timeoutMs: 120000 }), { attempts: 2, baseDelayMs: 2000 });
  return parsePsiResponse(data, url, strategy);
}

function savingsOf(a: AnyRec): number | null {
  const overall = num(a?.details?.overallSavingsMs);
  if (overall !== null) return overall;
  const ms = a?.metricSavings as AnyRec | undefined;
  if (!ms) return null;
  const vals = [num(ms.LCP), num(ms.FCP)].filter((v): v is number => v !== null);
  return vals.length ? Math.max(...vals) : null;
}

/**
 * Pure mapping of a PageSpeed Insights v5 response. Handles both classic
 * Lighthouse "opportunity" audits and the newer "insights" audits (Lighthouse 12+).
 */
export function parsePsiResponse(data: AnyRec, url: string, strategy: PsiStrategy): PsiResult {
  const lh: AnyRec = data.lighthouseResult ?? {};
  if (data.error) throw new Error(String(data.error?.message ?? "PageSpeed Insights returned an error"));
  const cats: AnyRec = lh.categories ?? {};
  const audits: Record<string, AnyRec> = lh.audits ?? {};
  const score = (c: AnyRec | undefined) => (typeof c?.score === "number" ? Math.round(c.score * 100) : null);
  const metric = (id: string) => num(audits[id]?.numericValue);

  const urlExp: AnyRec | undefined = data.loadingExperience?.metrics ? data.loadingExperience : undefined;
  const originExp: AnyRec | undefined = data.originLoadingExperience?.metrics ? data.originLoadingExperience : undefined;
  const fieldSrc = urlExp ?? originExp ?? null;
  const fieldScope: "url" | "origin" | null = urlExp ? "url" : originExp ? "origin" : null;
  const fm = (key: string): PsiFieldMetric | undefined => {
    const m = fieldSrc?.metrics?.[key];
    return m ? { percentile: m.percentile, category: m.category } : undefined;
  };

  const perfRefs: Array<{ id: string; group?: string }> = cats.performance?.auditRefs ?? [];
  const insightIds = new Set(perfRefs.filter((r) => r.group === "insights").map((r) => r.id));
  const diagnosticIds = new Set([...Object.keys(AUDIT_GROUPS), ...perfRefs.filter((r) => r.group === "diagnostics").map((r) => r.id)]);

  const isFailing = (a: AnyRec) =>
    (typeof a.score === "number" && a.score < 0.9) || (a.score === null && (savingsOf(a) ?? 0) > 0);
  const opportunities = Object.values(audits)
    .filter((a) => a && (a.details?.type === "opportunity" || insightIds.has(a.id)) && a.scoreDisplayMode !== "notApplicable" && isFailing(a))
    .map((a) => ({
      id: String(a.id),
      title: String(a.title),
      description: String(a.description ?? ""),
      savingsMs: savingsOf(a),
      displayValue: (a.displayValue as string | undefined) ?? null,
      group: AUDIT_GROUPS[a.id] ?? (insightIds.has(a.id) ? "insight" : "other"),
    }))
    .sort((a, b) => (b.savingsMs ?? 0) - (a.savingsMs ?? 0));
  const oppIds = new Set(opportunities.map((o) => o.id));

  const diagnostics = Array.from(diagnosticIds)
    .map((id) => audits[id])
    .filter((a) => a && !oppIds.has(a.id) && a.details?.type !== "opportunity" && typeof a.score === "number" && a.score < 0.9)
    .map((a) => ({
      id: String(a.id),
      title: String(a.title),
      displayValue: (a.displayValue as string | undefined) ?? null,
      score: a.score as number,
      group: AUDIT_GROUPS[a.id] ?? "diagnostics",
    }));

  const seoAuditRefs: Array<{ id: string }> = cats.seo?.auditRefs ?? [];
  const seoAudits = seoAuditRefs
    .map((r) => audits[r.id])
    .filter((a) => a && typeof a.score === "number" && a.score < 1 && a.scoreDisplayMode !== "notApplicable")
    .map((a) => ({
      id: String(a.id),
      title: String(a.title),
      score: a.score as number,
      displayValue: (a.displayValue as string | undefined) ?? null,
    }));

  return {
    url,
    finalUrl: lh.finalDisplayedUrl ?? lh.finalUrl ?? url,
    strategy,
    fetchedAt: typeof data.analysisUTCTimestamp === "string" ? data.analysisUTCTimestamp : new Date().toISOString(),
    scores: {
      performance: score(cats.performance),
      accessibility: score(cats.accessibility),
      bestPractices: score(cats["best-practices"]),
      seo: score(cats.seo),
    },
    lab: {
      lcpMs: metric("largest-contentful-paint"),
      fcpMs: metric("first-contentful-paint"),
      cls: metric("cumulative-layout-shift"),
      tbtMs: metric("total-blocking-time"),
      speedIndexMs: metric("speed-index"),
      ttiMs: metric("interactive"),
    },
    field: {
      available: !!fieldSrc,
      scope: fieldScope,
      overallCategory: fieldSrc?.overall_category ?? null,
      lcp: fm("LARGEST_CONTENTFUL_PAINT_MS"),
      inp: fm("INTERACTION_TO_NEXT_PAINT"),
      cls: fm("CUMULATIVE_LAYOUT_SHIFT_SCORE"),
      fcp: fm("FIRST_CONTENTFUL_PAINT_MS"),
      ttfb: fm("EXPERIMENTAL_TIME_TO_FIRST_BYTE"),
    },
    opportunities,
    diagnostics,
    seoAudits,
    lighthouseVersion: lh.lighthouseVersion ?? null,
  };
}

export async function testPsi(cfg: IntegrationConfig) {
  const res = await runPageSpeed(cfg, "https://example.com/", "mobile");
  return { ok: true, message: `PageSpeed API reachable (Lighthouse ${res.lighthouseVersion ?? "?"}).` };
}
