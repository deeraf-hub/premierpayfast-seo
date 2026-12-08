import assert from "node:assert/strict";
import { test } from "node:test";
import { buildMetaDescription, buildMetaTitle, buildStrategy, enforceMetaLimits, extractVerifiedClaims, flagUnverifiedClaims } from "../src/modules/products/builder.ts";

const PRODUCTS = [
  { key: "onecheckout", name: "OneCheckout", path: "/onecheckout/", themes: ["online payment gateway", "e-commerce payments"] },
  { key: "paypos", name: "PayPOS", path: "/paypos/", themes: ["retail payment solutions", "POS machines"] },
  { key: "paylink", name: "PayLink", path: "/paylink/", themes: ["payment links"] },
  { key: "1bill", name: "1Bill", path: "/1bill/", themes: ["invoice collection"] },
  { key: "raastpay", name: "RaastPay", path: "/raastpay/", themes: ["Raast merchant payments"] },
];

test("meta title ≤ 60 and description 120-155 for every product", () => {
  for (const p of PRODUCTS) {
    for (const kw of [null, "payment gateway for Shopify Pakistan", "a very long keyword phrase that would never fit inside a title tag at all"]) {
      const t = buildMetaTitle(p, kw, "Premier PayFast");
      assert.ok(t.length <= 60, `${p.key} title ${t.length}: ${t}`);
      const d = buildMetaDescription(p, "a descriptor of moderate length for testing", kw, "Premier PayFast");
      assert.ok(d.length >= 120 && d.length <= 155, `${p.key} description ${d.length}: ${d}`);
    }
  }
});

test("claim guard flags unverified financial claims and accepts verified ones", () => {
  const verified = "OneCheckout is licensed by the State Bank of Pakistan. Merchants can integrate with Shopify.";
  const r = flagUnverifiedClaims("OneCheckout is licensed by the State Bank of Pakistan. Fees start at 1.5% per transaction. Trusted by 10,000 merchants. It is easy to set up.", verified);
  assert.equal(r.flagged.length, 2);
  assert.deepEqual(r.flagged.map((f) => f.types[0]), ["pricing/fees", "volumes/counts"]);
  assert.match(r.text, /1\.5% per transaction\. \[VERIFY/);
  assert.doesNotMatch(r.text, /State Bank of Pakistan\. \[VERIFY/);
  const none = flagUnverifiedClaims("PCI DSS certified and instant settlement.", "");
  assert.equal(none.flagged.length, 1);
  assert.deepEqual(none.flagged[0].types.sort(), ["certification", "speed/guarantee"]);
});

test("verified claims are extracted with their source", () => {
  const c = extractVerifiedClaims("We are PCI DSS compliant. We love customers.", "pasted_page_copy", "2026-12-08T00:00:00Z");
  assert.equal(c.length, 1);
  assert.equal(c[0].source, "pasted_page_copy");
});

test("rule-based strategy uses real keyword data and placeholders for facts", () => {
  const s = buildStrategy({
    product: PRODUCTS[0],
    baseUrl: "https://www.premierpayfast.com",
    brand: "Premier PayFast",
    keywords: [
      { keyword: "payment gateway Pakistan", volume: null, difficulty: null, intent: "commercial", opportunityScore: 96.7, currentPosition: null, businessRelevance: 5 },
      { keyword: "payment gateway for Shopify Pakistan", volume: 90, difficulty: 10, intent: "transactional", opportunityScore: 80, currentPosition: 14, businessRelevance: 5 },
      { keyword: "e-commerce payment gateway", volume: null, difficulty: null, intent: "commercial", opportunityScore: 60, currentPosition: null, businessRelevance: 4 },
    ],
    pageFacts: null,
    verifiedContent: "",
    linkCandidates: [
      { url: "https://www.premierpayfast.com/blog/why-security-matters/", title: "Blog", verified: true },
      { url: "https://www.premierpayfast.com/onecheckout/", title: "Self", verified: true },
      { url: "https://www.premierpayfast.com/developers/", title: null, verified: false },
    ],
  });
  assert.equal(s.keywords.primary?.keyword, "payment gateway Pakistan");
  assert.equal(s.keywords.primary?.volume, null);
  assert.equal(s.keywords.primary?.volumeLabel, "unavailable");
  assert.equal(s.keywords.secondary[0].volumeLabel, "90/month (PK)");
  assert.ok(s.onPage.metaTitle.length <= 60);
  assert.ok(s.onPage.metaDescriptionLength >= 120 && s.onPage.metaDescriptionLength <= 155);
  assert.ok(s.faqs.every((f) => f.answerDraft.includes("[VERIFY")));
  assert.equal(s.internalLinks.length, 2, "self link excluded");
  assert.equal(s.internalLinks[1].pageVerified, false);
  assert.match(JSON.stringify(s.structuredData), /\[VERIFY/);
  assert.ok(s.dataGaps.length >= 2);
  assert.equal(flagUnverifiedClaims(s.onPage.metaDescription, "").flagged.length, 0, "rule-based meta copy makes no claims");
});

test("FAQ drafts come from verified content when it answers the question", () => {
  const s = buildStrategy({
    product: PRODUCTS[0],
    baseUrl: "https://www.premierpayfast.com",
    brand: "Premier PayFast",
    keywords: [],
    pageFacts: null,
    verifiedContent: "OneCheckout offers plugins for Shopify and WooCommerce stores. Contact sales to learn more.",
    linkCandidates: [],
  });
  const faq = s.faqs.find((f) => /Shopify/.test(f.question))!;
  assert.equal(faq.answerSource, "verified_content");
});

test("AI meta tags outside limits fall back to rule-based values", () => {
  const fb = { metaTitle: "Rule title", metaDescription: "x".repeat(130) };
  const r = enforceMetaLimits({ metaTitle: "y".repeat(70), metaDescription: "short" }, fb);
  assert.equal(r.metaTitle, fb.metaTitle);
  assert.equal(r.metaDescription, fb.metaDescription);
  assert.equal(r.notes.length, 2);
});
