import { test } from "node:test";
import assert from "node:assert/strict";
import { assessCwv, classify, cruxCategoryToRating, normalizeFieldValue } from "../src/modules/performance/cwv.js";
import { parsePsiResponse } from "../src/integrations/psi.js";
import { aggregateOpportunities, psiResultToRow, runToDto, type PerformanceRunRow } from "../src/modules/performance/service.js";

test("CWV threshold classification", () => {
  assert.equal(classify("lcp", 2500), "good");
  assert.equal(classify("lcp", 2501), "needs_improvement");
  assert.equal(classify("lcp", 4001), "poor");
  assert.equal(classify("cls", 0.1), "good");
  assert.equal(classify("cls", 0.2), "needs_improvement");
  assert.equal(classify("cls", 0.3), "poor");
  assert.equal(classify("inp", 200), "good");
  assert.equal(classify("inp", 350), "needs_improvement");
  assert.equal(classify("inp", 501), "poor");
  assert.equal(classify("tbt", null), "unavailable");
  assert.equal(cruxCategoryToRating("SLOW"), "poor");
  assert.equal(normalizeFieldValue("cls", 12), 0.12);
});

test("assessCwv passes only on field data and keeps lab separate", () => {
  const lab = { lcpMs: 5000, fcpMs: 2000, cls: 0.02, tbtMs: 900, speedIndexMs: 4000 };
  const noField = assessCwv(lab, { available: false, scope: null });
  assert.equal(noField.fieldStatus, "unavailable");
  assert.equal(noField.labStatus, "poor");
  const good = assessCwv(lab, { available: true, scope: "origin", lcp: { percentile: 2100 }, inp: { percentile: 150 }, cls: { percentile: 5 } });
  assert.equal(good.fieldStatus, "pass");
  assert.equal(good.fieldScope, "origin");
  const bad = assessCwv(null, { available: true, scope: "url", lcp: { percentile: 4200 }, inp: { percentile: 150 }, cls: { percentile: 5 } });
  assert.equal(bad.fieldStatus, "fail");
  assert.equal(bad.labStatus, "unavailable");
});

const fixture = {
  analysisUTCTimestamp: "2026-12-08T04:30:00.000Z",
  loadingExperience: { id: "https://premierpayfast.com/" },
  originLoadingExperience: {
    overall_category: "AVERAGE",
    metrics: {
      LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2900, category: "AVERAGE" },
      INTERACTION_TO_NEXT_PAINT: { percentile: 180, category: "FAST" },
      CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 3, category: "FAST" },
    },
  },
  lighthouseResult: {
    lighthouseVersion: "12.8.0",
    finalDisplayedUrl: "https://premierpayfast.com/",
    categories: {
      performance: { score: 0.47, auditRefs: [{ id: "render-blocking-insight", group: "insights" }, { id: "dom-size", group: "diagnostics" }] },
      accessibility: { score: 0.88 },
      "best-practices": { score: 0.96 },
      seo: { score: 0.92, auditRefs: [{ id: "meta-description" }] },
    },
    audits: {
      "largest-contentful-paint": { id: "largest-contentful-paint", numericValue: 6100 },
      "first-contentful-paint": { id: "first-contentful-paint", numericValue: 2300 },
      "cumulative-layout-shift": { id: "cumulative-layout-shift", numericValue: 0.04 },
      "total-blocking-time": { id: "total-blocking-time", numericValue: 780 },
      "speed-index": { id: "speed-index", numericValue: 5200 },
      interactive: { id: "interactive", numericValue: 9000 },
      "unused-javascript": { id: "unused-javascript", title: "Reduce unused JavaScript", score: 0.3, details: { type: "opportunity", overallSavingsMs: 1200 } },
      "render-blocking-insight": { id: "render-blocking-insight", title: "Render blocking requests", score: 0, metricSavings: { LCP: 800, FCP: 650 }, details: { type: "table" } },
      "dom-size": { id: "dom-size", title: "Avoid an excessive DOM size", score: 0.5, displayValue: "1,900 elements" },
      "meta-description": { id: "meta-description", title: "Document does not have a meta description", score: 0 },
    },
  },
};

test("parsePsiResponse maps lab, origin field data, opportunities and insights", () => {
  const r = parsePsiResponse(fixture, "https://premierpayfast.com/", "mobile");
  assert.equal(r.scores.performance, 47);
  assert.equal(r.lab.lcpMs, 6100);
  assert.equal(r.field.available, true);
  assert.equal(r.field.scope, "origin");
  assert.equal(r.field.lcp?.percentile, 2900);
  assert.deepEqual(r.opportunities.map((o) => o.id), ["unused-javascript", "render-blocking-insight"]);
  assert.equal(r.opportunities[1].savingsMs, 800);
  assert.ok(r.diagnostics.some((d) => d.id === "dom-size"));
  assert.equal(r.seoAudits[0].id, "meta-description");
  assert.equal(r.lighthouseVersion, "12.8.0");
  assert.equal(r.fetchedAt, "2026-12-08T04:30:00.000Z");

  const row = psiResultToRow(1, "https://premierpayfast.com/", r) as Record<string, unknown>;
  const dto = runToDto({ id: 1, error: null, ...row } as unknown as PerformanceRunRow);
  assert.equal(dto.field?.scope, "origin");
  assert.equal(dto.assessment?.fieldStatus, "fail"); // origin LCP 2.9 s is above 2.5 s
  assert.equal(dto.assessment?.labStatus, "poor");
  assert.equal(dto.scores.performanceRating, "poor"); // Lighthouse: 0-49 poor
});

test("parsePsiResponse reports unavailable field data", () => {
  const r = parsePsiResponse({ ...fixture, originLoadingExperience: {} }, "https://premierpayfast.com/x", "desktop");
  assert.equal(r.field.available, false);
  assert.equal(r.field.scope, null);
});

test("aggregateOpportunities counts pages once and sorts by savings", () => {
  const ops = (list: Array<[string, number]>) => JSON.stringify(list.map(([id, s]) => ({ id, title: id, description: "", savingsMs: s, displayValue: null, group: "x" })));
  const agg = aggregateOpportunities([
    { url: "a", strategy: "mobile", opportunities: ops([["js", 500], ["img", 2000]]) },
    { url: "a", strategy: "desktop", opportunities: ops([["js", 100]]) },
    { url: "b", strategy: "mobile", opportunities: ops([["js", 700]]) },
  ]);
  assert.equal(agg[0].id, "img");
  const js = agg.find((a) => a.id === "js")!;
  assert.equal(js.pages, 2);
  assert.equal(js.totalSavingsMs, 1300);
  assert.equal(js.maxSavingsMs, 700);
});
