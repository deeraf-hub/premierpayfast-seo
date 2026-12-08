import { test } from "node:test";
import assert from "node:assert/strict";
import { altFromFilename, generateRuleBased, inferIntent, mergeAiOutput, metaDescriptionVariants, metaTitleVariants, truncateWords, type GenContext } from "../src/modules/content/generators.js";

const product = { key: "onecheckout", name: "OneCheckout", path: "/onecheckout/", themes: ["online payment gateway", "e-commerce payments"] };

function ctx(over: Partial<GenContext> = {}): GenContext {
  return {
    brand: "Premier PayFast",
    siteUrl: "https://premierpayfast.com",
    type: "content_brief",
    targetKeyword: "payment gateway Pakistan",
    topic: null,
    product,
    intent: null,
    audience: null,
    keyword: { keyword: "payment gateway Pakistan", intent: "commercial", product: "onecheckout", cluster: "Payment gateway (core)", volume: null, difficulty: null, relevance: 5, targetUrl: null, currentPosition: null },
    supportingKeywords: ["online payment gateway Pakistan", "best payment gateway in Pakistan"],
    page: null,
    sitePages: [
      { url: "https://premierpayfast.com/onecheckout/", title: "OneCheckout | Premier PayFast" },
      { url: "https://premierpayfast.com/developers/", title: "Developers – payment gateway API" },
      { url: "https://premierpayfast.com/blog/why-security-matters/", title: "Why security matters" },
    ],
    issues: [],
    questions: ["Which payment gateways in Pakistan support Shopify?"],
    count: 5,
    ...over,
  };
}

test("intent inference", () => {
  assert.equal(inferIntent("how to accept online payments"), "informational");
  assert.equal(inferIntent("best payment gateway in Pakistan"), "commercial");
  assert.equal(inferIntent("payment gateway for Shopify Pakistan"), "transactional");
  assert.equal(inferIntent("premier payfast login"), "navigational");
});

test("brief contains every required meta field and never fabricates volume", () => {
  const out = generateRuleBased(ctx())!;
  const m = out.meta;
  for (const k of ["targetKeyword", "searchIntent", "targetAudience", "pageStructure", "supportingKeywords", "internalLinks", "cta", "metaTitle", "metaDescription", "schemaSuggestion"]) assert.ok(m[k] !== undefined && m[k] !== null, `missing ${k}`);
  assert.equal(m.generatedBy, "rule_based");
  assert.match(out.body, /Search volume: unavailable/);
  assert.ok(m.dataNotes.some((n) => /volume unavailable/i.test(n)));
  assert.ok(m.verifyPlaceholders > 0);
  assert.equal(m.internalLinks[0].url, "https://premierpayfast.com/onecheckout/");
});

test("meta title/description lengths are measured", () => {
  for (const t of metaTitleVariants("payment gateway Pakistan", product)) assert.equal(t.length, t.text.length);
  for (const d of metaDescriptionVariants("payment gateway Pakistan", product, "commercial")) assert.ok(d.text.length <= 160);
  assert.ok(truncateWords("a ".repeat(100), 20).length <= 20);
});

test("every rule-based type produces output; article drafts need AI", () => {
  const types = ["blog_ideas", "content_brief", "outline", "meta_titles", "meta_descriptions", "product_page_recommendations", "faq", "internal_links", "image_alt_text", "content_refresh", "structured_data"] as const;
  for (const type of types) {
    const out = generateRuleBased(ctx({ type }));
    assert.ok(out && out.title && out.body, type);
  }
  assert.equal(generateRuleBased(ctx({ type: "article_draft" })), null);
});

test("blog ideas respect count and FAQ answers stay placeholders", () => {
  const ideas = generateRuleBased(ctx({ type: "blog_ideas", count: 4 }))!;
  assert.equal((ideas.meta.ideas as unknown[]).length, 4);
  const faq = generateRuleBased(ctx({ type: "faq" }))!;
  for (const f of faq.meta.faq as Array<{ answer: string }>) assert.match(f.answer, /^\[VERIFY/);
});

test("content refresh uses verified issue evidence", () => {
  const out = generateRuleBased(
    ctx({
      type: "content_refresh",
      page: { url: "https://premierpayfast.com/1bill/", title: "1Bill", metaDescription: null, h1: ["a", "b"], wordCount: 184, imagesMissingAlt: [], jsonLdTypes: [], source: "crawler" },
      issues: [{ id: 42, type: "thin_content", severity: "low", url: "https://premierpayfast.com/1bill/", title: "Thin content", recommendation: null, evidence: { wordCount: 184 } }],
    }),
  )!;
  const actions = out.meta.actions as Array<{ issueId: number; basis: string }>;
  assert.ok(actions.some((a) => a.issueId === 42 && a.basis === "verified"));
  assert.match(out.body, /issue #42/);
});

test("alt text from filename is cautious", () => {
  assert.equal(altFromFilename("https://x.com/wp-content/uploads/pos-machine-retail-1024x768.png", null), "Pos machine retail");
  assert.match(altFromFilename("https://x.com/IMG_1234.jpg", "POS"), /VERIFY/);
});

test("AI output is merged over rule-based meta and labelled", () => {
  const base = generateRuleBased(ctx())!.meta;
  const merged = mergeAiOutput("article_draft", base, { title: "T", body: "Body [VERIFY: fee]", meta: { metaTitle: "AI title" } }, "gemini", "gemini-2.5-flash")!;
  assert.equal(merged.meta.generatedBy, "ai");
  assert.equal(merged.meta.metaTitle, "AI title");
  assert.equal(merged.meta.cta, base.cta);
  assert.equal(merged.meta.verifyPlaceholders, 1);
  assert.equal(mergeAiOutput("outline", base, { title: "", body: "" }, "gemini", "m"), null);
});
