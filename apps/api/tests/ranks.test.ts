import assert from "node:assert/strict";
import { test } from "node:test";
import { mapSerpResult } from "../src/integrations/dataforseo.ts";
import { aggregateGsc, analyzeSerp, bucketFor, classifyMovement, domainMatches } from "../src/modules/ranks/logic.ts";

// Shape of a DataForSEO serp/google/organic/live/regular task result (trimmed).
const SERP_FIXTURE = {
  keyword: "payment gateway pakistan",
  check_url: "https://www.google.com.pk/search?q=payment+gateway+pakistan",
  items: [
    { type: "people_also_ask", rank_absolute: 1 },
    { type: "organic", rank_absolute: 2, domain: "www.example-gateway.pk", url: "https://www.example-gateway.pk/", title: "Example" },
    { type: "organic", rank_absolute: 3, domain: "competitor.com.pk", url: "https://competitor.com.pk/gateway", title: "C" },
    { type: "local_pack", rank_absolute: 4 },
    { type: "organic", rank_absolute: 5, domain: "competitor.com.pk", url: "https://competitor.com.pk/other", title: "C2" },
    { type: "organic", rank_absolute: 7, domain: "premierpayfast.com", url: "https://premierpayfast.com/onecheckout/", title: "OneCheckout" },
    { type: "organic", rank_absolute: 9, domain: "www.premierpayfast.com", url: "https://www.premierpayfast.com/", title: "Home" },
  ],
};

test("SERP mapping keeps organic items and collects features", () => {
  const serp = mapSerpResult("payment gateway pakistan", SERP_FIXTURE);
  assert.equal(serp.items.length, 5);
  assert.deepEqual(serp.features.sort(), ["local_pack", "people_also_ask"]);
  assert.equal(serp.checkUrl, SERP_FIXTURE.check_url);
  assert.deepEqual(mapSerpResult("x", null).items, []);
});

test("SERP analysis finds our best position (www or apex) and dedupes competitors", () => {
  const a = analyzeSerp(mapSerpResult("k", SERP_FIXTURE), "www.premierpayfast.com");
  assert.equal(a.position, 7);
  assert.equal(a.url, "https://premierpayfast.com/onecheckout/");
  assert.deepEqual(a.competitors.map((c) => c.domain), ["example-gateway.pk", "competitor.com.pk"]);
  const none = analyzeSerp(mapSerpResult("k", SERP_FIXTURE), "notpresent.com");
  assert.equal(none.position, null);
});

test("domain matching handles www and subdomains", () => {
  assert.equal(domainMatches("blog.premierpayfast.com", "www.premierpayfast.com"), true);
  assert.equal(domainMatches("premierpayfast.com.evil.pk", "premierpayfast.com"), false);
});

test("rank buckets", () => {
  assert.equal(bucketFor(1), "top3");
  assert.equal(bucketFor(3.4), "top3");
  assert.equal(bucketFor(10), "top10");
  assert.equal(bucketFor(15), "top20");
  assert.equal(bucketFor(40), "top50");
  assert.equal(bucketFor(99), "top100");
  assert.equal(bucketFor(null), "not_ranking");
  assert.equal(bucketFor(120), "not_ranking");
});

test("movement classification", () => {
  assert.deepEqual(classifyMovement(5, 9), { movement: "improved", change: 4 });
  assert.deepEqual(classifyMovement(12, 8), { movement: "declined", change: -4 });
  assert.deepEqual(classifyMovement(8, 8.4), { movement: "stable", change: 0.4 });
  assert.equal(classifyMovement(6, null).movement, "new");
  assert.equal(classifyMovement(null, 6).movement, "lost");
  assert.equal(classifyMovement(null, null).movement, "unknown");
});

test("GSC aggregation is impression-weighted", () => {
  const r = aggregateGsc([
    { clicks: 2, impressions: 100, position: 10 },
    { clicks: 1, impressions: 300, position: 6 },
  ]);
  assert.equal(r.position, 7);
  assert.equal(r.impressions, 400);
  assert.equal(r.ctr, 0.0075);
  assert.equal(aggregateGsc([]).position, null);
});
