import assert from "node:assert/strict";
import { test } from "node:test";
import { mapRankedKeywordItems } from "../src/integrations/dataforseo.ts";
import { classifyGap, discoverOrganicCompetitors } from "../src/modules/competitors/logic.ts";

test("gap classification", () => {
  assert.equal(classifyGap(4, null), "missing");
  assert.equal(classifyGap(4, 12), "weaker");
  assert.equal(classifyGap(8, 3), "stronger");
  assert.equal(classifyGap(8, 8), "stronger");
  assert.equal(classifyGap(35, null), "outside_top20");
  assert.equal(classifyGap(35, 50), "outside_top20");
  assert.equal(classifyGap(null, 3), null);
});

test("ranked keywords mapping never defaults a missing position to 0", () => {
  // Shape of dataforseo_labs/google/ranked_keywords/live result items (trimmed).
  const items = [
    { keyword_data: { keyword: "online payment", keyword_info: { search_volume: 880, cpc: 0.4 }, keyword_properties: { keyword_difficulty: 22 } }, ranked_serp_element: { serp_item: { rank_absolute: 3, url: "https://c.pk/a" } } },
    { keyword_data: { keyword: "no position", keyword_info: {} }, ranked_serp_element: {} },
    { keyword_data: {} },
  ];
  const r = mapRankedKeywordItems(items);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], { keyword: "online payment", position: 3, url: "https://c.pk/a", search_volume: 880, keyword_difficulty: 22, cpc: 0.4 });
  assert.equal(r[1].position, null);
  assert.equal(r[1].search_volume, null);
});

test("organic competitor discovery counts SERP overlap and excludes us and platforms", () => {
  const snaps = [
    { keyword: "k1", competitors: [{ domain: "a.pk", position: 1 }, { domain: "www.b.com", position: 2 }, { domain: "youtube.com", position: 3 }, { domain: "premierpayfast.com", position: 4 }] },
    { keyword: "k2", competitors: [{ domain: "a.pk", position: 5 }, { domain: "b.com", position: 12 }] },
    { keyword: "k3", competitors: [{ domain: "a.pk", position: 3 }, { domain: "b.com", position: 9 }, { domain: "youtube.com", position: 1 }] },
  ];
  const r = discoverOrganicCompetitors(snaps, "www.premierpayfast.com", ["b.com"]);
  assert.deepEqual(r.map((x) => x.domain), ["a.pk", "b.com"]);
  assert.equal(r[0].overlap, 3);
  assert.equal(r[0].avgPosition, 3);
  assert.equal(r[0].share, 100);
  assert.equal(r[1].overlap, 2, "position 12 is outside the top 10");
  assert.equal(r[1].alreadyTracked, true);
  const withPlatforms = discoverOrganicCompetitors(snaps, "premierpayfast.com", [], { includePlatforms: true });
  assert.ok(withPlatforms.some((x) => x.domain === "youtube.com"));
});
