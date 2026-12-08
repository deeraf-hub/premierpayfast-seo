import { test } from "node:test";
import assert from "node:assert/strict";
import { detect, excerpt, sourceDomains } from "../src/modules/ai-visibility/detect.js";
import { evaluateEntityChecks, type EntitySnapshot } from "../src/modules/ai-visibility/service.js";

const base = {
  brandTerms: ["Premier PayFast", "PayFast", "OneCheckout", "PayPOS"],
  ownDomains: ["premierpayfast.com", "gopayfast.com"],
  competitors: [
    { name: "Safepay", domain: "getsafepay.com" },
    { name: "JazzCash", domain: "jazzcash.com.pk" },
  ],
};

test("strong brand mention and citation via grounding title", () => {
  const r = detect({ ...base, text: "Options in Pakistan include Premier PayFast and Safepay.", sources: [{ uri: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc", title: "premierpayfast.com" }] });
  assert.equal(r.brandMentioned, true);
  assert.equal(r.mentionStrength, "strong");
  assert.equal(r.brandCited, true);
  assert.deepEqual(r.competitorsMentioned, ["Safepay"]);
});

test("ambiguous 'PayFast' only counts with Pakistan context and not South Africa", () => {
  assert.equal(detect({ ...base, text: "PayFast is a popular gateway in South Africa (payfast.co.za).", sources: [] }).brandMentioned, false);
  assert.equal(detect({ ...base, text: "PayFast offers card acceptance.", sources: [] }).brandMentioned, false);
  const pk = detect({ ...base, text: "In Pakistan, PayFast and JazzCash support merchants.", sources: [] });
  assert.equal(pk.brandMentioned, true);
  assert.equal(pk.mentionStrength, "ambiguous");
  assert.deepEqual(pk.competitorsMentioned, ["JazzCash"]);
});

test("legacy domain and inline URLs count as citations; partial words do not match", () => {
  const r = detect({ ...base, text: "See https://www.gopayfast.com/onecheckout/ for details.", sources: [] });
  assert.equal(r.brandCited, true);
  assert.equal(detect({ ...base, text: "Safepayment systems are common.", sources: [] }).competitorsMentioned.length, 0);
  assert.deepEqual(sourceDomains({ uri: "https://jazzcash.com.pk/x", title: "JazzCash" }), ["jazzcash.com.pk"]);
});

test("excerpt centres on the mention", () => {
  const text = `${"x ".repeat(500)}Premier PayFast is listed${" y".repeat(500)}`;
  assert.match(excerpt(text, ["Premier PayFast"], 200), /Premier PayFast/);
});

const snapshot = (over: Partial<EntitySnapshot> = {}): EntitySnapshot => ({
  realCrawl: null,
  baselineChecks: [{ key: "ai_agents", status: "fail", detail: "blocked" }, { key: "staging:uat.premierpayfast.com", status: "fail" }],
  openIssues: {
    robots_blocks_ai_agents: [{ id: 1, url: null }],
    structured_data_missing: [{ id: 2, url: "https://premierpayfast.com/" }],
    structured_data_type_missing: [{ id: 3, url: "https://premierpayfast.com/faqs/" }],
    legacy_brand_reference: [{ id: 4, url: "https://premierpayfast.com/" }],
    staging_host_indexable: [{ id: 5, url: "https://uat.premierpayfast.com/" }],
    thin_content: [{ id: 6, url: "https://premierpayfast.com/1bill/" }],
  },
  pages: [],
  productPaths: [{ key: "1bill", name: "1Bill", path: "/1bill/" }, { key: "paypos", name: "PayPOS", path: "/paypos/" }],
  baseUrl: "https://premierpayfast.com",
  ...over,
});

test("entity checks from the baseline audit fail with evidence", () => {
  const checks = Object.fromEntries(evaluateEntityChecks(snapshot()).map((c) => [c.key, c]));
  for (const k of ["ai_crawler_access", "organization_schema", "website_schema", "faq_schema", "product_information_structure", "brand_consistency", "staging_duplicate_exposure", "knowledge_graph_sameas"]) assert.equal(checks[k].status, "fail", k);
  assert.deepEqual((checks.brand_consistency.evidence.issueIds as number[]), [4]);
});

test("entity checks are unverified without data and pass on a clean crawl", () => {
  const empty = evaluateEntityChecks(snapshot({ baselineChecks: [], openIssues: {} }));
  assert.ok(empty.filter((c) => c.key !== "staging_duplicate_exposure").every((c) => c.status === "unverified"));
  const clean = Object.fromEntries(
    evaluateEntityChecks(
      snapshot({
        baselineChecks: [],
        openIssues: {},
        realCrawl: { id: 9, status: "completed", wafBlocked: false, htmlPages: 40, robotsStatus: 200, blockedAgents: [], finishedAt: null },
        pages: [
          { url: "https://premierpayfast.com/", jsonLdTypes: ["Organization", "WebSite"], source: "crawler" },
          { url: "https://premierpayfast.com/faqs/", jsonLdTypes: ["FAQPage"], source: "crawler" },
          { url: "https://premierpayfast.com/1bill/", jsonLdTypes: ["Service"], source: "crawler" },
          { url: "https://premierpayfast.com/paypos/", jsonLdTypes: ["Service"], source: "crawler" },
        ],
      }),
    ).map((c) => [c.key, c.status]),
  );
  assert.deepEqual(clean, { ai_crawler_access: "pass", organization_schema: "pass", website_schema: "pass", faq_schema: "pass", product_information_structure: "pass", brand_consistency: "pass", staging_duplicate_exposure: "pass", knowledge_graph_sameas: "unverified" });
});
