import { test } from "node:test";
import assert from "node:assert/strict";
import { answerRuleBased, classifyIntent, normaliseAiAnswer, SUGGESTED_QUESTIONS, type AssistantContext } from "../src/modules/assistant/answers.js";

function ctx(over: Partial<AssistantContext> = {}): AssistantContext {
  return {
    project: { name: "Premier PayFast", domain: "premierpayfast.com", baseUrl: "https://premierpayfast.com" },
    generatedAt: "2026-12-08T10:00:00.000Z",
    crawl: { id: 1, score: 60, grade: "C", mode: "baseline", finishedAt: "2026-12-08T09:00:00.000Z", wafBlocked: true, pages: 18 },
    issues: {
      openBySeverity: { critical: 1, high: 1, medium: 2, low: 0 },
      top: [
        { id: 10, type: "canonical_to_staging", severity: "critical", title: "Canonical points to staging", url: "https://premierpayfast.com/developers/", recommendation: "Point canonical to production.", impact: "Indexing risk", effort: "low" },
        { id: 11, type: "thin_content", severity: "medium", title: "Thin content", url: "https://premierpayfast.com/1bill/", recommendation: "Expand.", impact: "Relevance", effort: "medium" },
      ],
      byType: [
        { type: "canonical_to_staging", title: "Canonical points to staging", severity: "critical", count: 1, ids: [10] },
        { type: "thin_content", title: "Thin content", severity: "medium", count: 3, ids: [11, 12, 13] },
      ],
    },
    keywords: { total: 18, ranked: 0, rankingsAvailable: false, declining: [], improving: [], opportunities: [{ id: 1, keyword: "payment gateway Pakistan", relevance: 5, opportunity: null, volume: null, position: null, product: "onecheckout", intent: "commercial" }] },
    gsc: { available: false },
    ga4: { available: false },
    tasks: { open: 2, overdue: 1, pendingApproval: 0, byStatus: { todo: 2 } },
    recommendations: [],
    competitors: [{ id: 1, name: "Safepay", domain: "getsafepay.com", metricsSource: null, metrics: {} }],
    competitorGaps: [],
    calendar: { thisWeek: [], next30: 0 },
    content: { inReview: 0, drafts: 1, approved: 0 },
    aiVisibility: { checks: 0, mentionRate: null, citationRate: null, failing: [] },
    products: [
      { key: "1bill", name: "1Bill", url: "https://premierpayfast.com/1bill/", issueCount: 3, issueIds: [11, 14, 15], issueTypes: ["thin_content", "h1_multiple"], keywordCount: 2, bestPosition: null },
      { key: "paypos", name: "PayPOS", url: "https://premierpayfast.com/paypos/", issueCount: 1, issueIds: [16], issueTypes: ["canonical_multiple"], keywordCount: 2, bestPosition: null },
    ],
    performance: [],
    ...over,
  };
}

test("all ten suggested questions route to their intents", () => {
  for (const s of SUGGESTED_QUESTIONS) assert.equal(classifyIntent(s.question), s.intent, s.question);
  assert.equal(classifyIntent("why are our clicks down?"), "traffic_decline");
  assert.equal(classifyIntent("tell me about PayPOS"), "product_page");
  assert.equal(classifyIntent("hello"), "general");
});

test("every intent returns structured, evidenced output without AI", () => {
  for (const s of SUGGESTED_QUESTIONS) {
    const a = answerRuleBased(ctx(), s.question);
    assert.ok(a.answer.length > 10, s.intent);
    for (const r of a.recommendations) {
      assert.ok(["verified", "hypothesis"].includes(r.basis));
      assert.ok(r.evidence.length > 0, `${s.intent}: ${r.title} has evidence`);
    }
  }
});

test("technical priority orders by severity and cites issue ids", () => {
  const a = answerRuleBased(ctx(), "Which technical issues should be fixed first?");
  assert.equal(a.recommendations[0].priority, "critical");
  assert.deepEqual(a.recommendations[0].evidence[0].ids, [10]);
  assert.ok(a.dataGaps.some((g) => /baseline/.test(g)));
});

test("missing data is reported, not invented", () => {
  const t = answerRuleBased(ctx(), "Why did organic traffic decline?");
  assert.match(t.answer, /unavailable/);
  assert.ok(t.dataGaps.length >= 2);
  const k = answerRuleBased(ctx(), "Which keywords are losing rankings?");
  assert.match(k.answer, /unavailable/);
  const c = answerRuleBased(ctx(), "Which competitors are performing better?");
  assert.match(c.answer, /no competitor metrics/);
});

test("product page picks the page with most issues", () => {
  const a = answerRuleBased(ctx(), "Which product page needs improvement?");
  assert.match(a.answer, /1Bill/);
  assert.deepEqual(a.recommendations[0].evidence[0].ids, [11, 14, 15]);
});

test("AI answers without evidence are downgraded to hypotheses", () => {
  const n = normaliseAiAnswer("general", { answer: "Do X", recommendations: [{ title: "A", basis: "verified", evidence: [] }, { title: "B", basis: "verified", priority: "high", evidence: [{ table: "issues", ids: [10] }] }] })!;
  assert.equal(n.recommendations[0].basis, "hypothesis");
  assert.equal(n.recommendations[1].basis, "verified");
  assert.equal(normaliseAiAnswer("general", { nope: true }), null);
});
