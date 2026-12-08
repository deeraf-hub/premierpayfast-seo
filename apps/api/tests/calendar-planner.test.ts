import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, buildPlan, publishSlots, type PlannerKeyword } from "../src/modules/calendar/planner.js";

const products = [
  { key: "onecheckout", name: "OneCheckout", path: "/onecheckout/", themes: ["online payment gateway", "checkout solutions"] },
  { key: "paypos", name: "PayPOS", path: "/paypos/", themes: ["POS machines", "card acceptance"] },
  { key: "raastpay", name: "RaastPay", path: "/raastpay/", themes: ["Raast merchant payments"] },
];

const kw = (keyword: string, product: string | null, cluster: string, relevance = 4, intent: string | null = null): PlannerKeyword => ({ keyword, product, cluster, relevance, intent, opportunity: null, volume: null });

const keywords = [
  kw("payment gateway Pakistan", "onecheckout", "core", 5, "commercial"),
  kw("online payment gateway Pakistan", "onecheckout", "core", 5, "commercial"),
  kw("payment gateway for Shopify Pakistan", "onecheckout", "ecom", 5, "transactional"),
  kw("POS machine Pakistan", "paypos", "pos", 5, "commercial"),
  kw("card payment solutions Pakistan", "paypos", "pos", 4, "commercial"),
  kw("Raast payment gateway", "raastpay", "raast", 5, "commercial"),
  kw("digital payment solutions Pakistan", null, "core", 4, "commercial"),
];

test("date helpers", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  const slots = publishSlots("2026-12-07", 14, 2); // Monday
  assert.deepEqual(slots, ["2026-12-08", "2026-12-10", "2026-12-15", "2026-12-17"]); // Tue/Thu
  for (const s of publishSlots("2026-12-09", 90, 3)) assert.ok([1, 3, 5].includes(new Date(`${s}T00:00:00Z`).getUTCDay()));
});

test("90-day plan fills slots, stays in range and spreads across products", () => {
  const plan = buildPlan({ startDate: "2026-12-09", days: 90, perWeek: 2, keywords, products });
  const slots = publishSlots("2026-12-09", 90, 2);
  assert.ok(plan.length > 0 && plan.length <= slots.length);
  assert.ok(plan.every((p) => p.publishDate >= "2026-12-09" && p.publishDate <= addDays("2026-12-09", 89)));
  const first6 = new Set(plan.slice(0, 6).map((p) => p.product));
  assert.ok(first6.size >= 3, "first items should rotate across products");
  // Every keyword is used at most once.
  const kws = plan.filter((p) => p.keywordSource === "keyword_list").map((p) => p.targetKeyword);
  assert.equal(new Set(kws).size, kws.length);
  // Volumes are never invented.
  assert.ok(plan.every((p) => /Search volume: unavailable/.test(p.notes)));
  // First commercial item per product is a landing page update for SEO.
  const firstOne = plan.find((p) => p.product === "onecheckout")!;
  assert.equal(firstOne.format, "landing_page_update");
  assert.equal(firstOne.assigneeTeam, "seo");
});

test("product themes fill in once keywords run out and exclusions are honoured", () => {
  const plan = buildPlan({ startDate: "2026-12-09", days: 30, perWeek: 3, keywords, products, exclude: new Set(["payment gateway pakistan"]) });
  assert.ok(!plan.some((p) => p.targetKeyword === "payment gateway Pakistan"));
  assert.ok(plan.some((p) => p.keywordSource === "product_theme"));
  assert.ok(plan.filter((p) => p.keywordSource === "product_theme").every((p) => p.priority === "low"));
});

test("product filter restricts the plan", () => {
  const plan = buildPlan({ startDate: "2026-12-09", days: 30, perWeek: 2, keywords, products, productFilter: ["paypos"] });
  assert.ok(plan.length > 0);
  assert.ok(plan.every((p) => p.product === "paypos"));
});

test("empty inputs do not loop forever", () => {
  assert.deepEqual(buildPlan({ startDate: "2026-12-09", days: 30, perWeek: 2, keywords: [], products: [] }), []);
});
