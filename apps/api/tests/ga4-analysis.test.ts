import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeGa4Window,
  findNoConversionPages,
  ga4Date,
  mapEventRows,
  mapTrafficRows,
  merchantLeads,
  sumTraffic,
  trafficDeltas,
} from "../src/modules/ga4/analysis.js";
import { periodLength } from "../src/modules/gsc/analysis.js";

test("GA4 window ends yesterday and covers 13 months on first sync", () => {
  const w = computeGa4Window({ today: "2026-12-08", lastStoredDate: null });
  assert.equal(w.endDate, "2026-12-07");
  assert.equal(periodLength(w.startDate, w.endDate), 395);
  const inc = computeGa4Window({ today: "2026-12-08", lastStoredDate: "2026-12-07" });
  assert.equal(inc.startDate, "2026-12-04");
});

test("parses GA4 dates", () => {
  assert.equal(ga4Date("20261201"), "2026-12-01");
  assert.equal(ga4Date("2026-12-01"), "2026-12-01");
  assert.equal(ga4Date("(other)"), null);
});

test("maps traffic rows; engagement time is per active user", () => {
  const recs = mapTrafficRows([{ dimensions: ["20261201", "/onecheckout/"], metrics: [100, 80, 40, 60, 0.6, 4000, 5, 900] }, { dimensions: ["x", "/"], metrics: [1, 1, 1, 1, 1, 1, 1, 1] }], "landing_page");
  assert.equal(recs.length, 1);
  assert.deepEqual(recs[0], {
    date: "2026-12-01", dimension_type: "landing_page", key1: "/onecheckout/", key2: "",
    sessions: 100, active_users: 80, new_users: 40, engaged_sessions: 60, engagement_rate: 0.6, avg_engagement_time: 50, key_events: 5, event_count: 900,
  });
  assert.equal(mapTrafficRows([{ dimensions: ["20261201"], metrics: [0, 0, 0, 0, 0, 0, 0, 0] }], "date")[0].avg_engagement_time, 0);
});

test("maps event rows", () => {
  const recs = mapEventRows([{ dimensions: ["20261201", "generate_lead"], metrics: [7, 7] }, { dimensions: ["20261201", ""], metrics: [1, 0] }]);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].key1, "generate_lead");
  assert.equal(recs[0].event_count, 7);
  assert.equal(recs[0].key_events, 7);
});

test("merchant leads sum primary merchant_lead mappings only", () => {
  const res = merchantLeads(
    [{ event: "generate_lead", eventCount: 12, keyEvents: 0 }, { event: "form_submit", eventCount: 30, keyEvents: 30 }, { event: "file_download", eventCount: 9, keyEvents: 0 }],
    [
      { event_name: "generate_lead", business_objective: "merchant_lead", label: "Lead", is_primary: 1 },
      { event_name: "form_submit", business_objective: "merchant_lead", label: "Form", is_primary: 0 },
      { event_name: "file_download", business_objective: "engagement", label: "DL", is_primary: 1 },
      { event_name: "sign_up", business_objective: "merchant_lead", label: "Signup", is_primary: true },
    ],
  );
  assert.equal(res.total, 12);
  assert.deepEqual(res.mappedEvents, ["generate_lead", "sign_up"]);
  assert.equal(res.byEvent[1].count, 0);
});

test("sums traffic and computes deltas", () => {
  const row = (s: number, u: number, e: number, t: number, k: number) => ({ sessions: s, active_users: u, new_users: 0, engaged_sessions: e, avg_engagement_time: t, key_events: k });
  const t = sumTraffic([row(100, 50, 60, 30, 2), row(100, 150, 40, 10, 0)]);
  assert.equal(t.sessions, 200);
  assert.equal(t.engagementRate, 0.5);
  assert.equal(t.avgEngagementTime, (30 * 50 + 10 * 150) / 200);
  assert.equal(t.days, 2);
  assert.equal(sumTraffic([]).engagementRate, null);
  const d = trafficDeltas(t, sumTraffic([row(400, 100, 100, 10, 4)]));
  assert.equal(d?.sessions, -50);
  assert.equal(d?.engagementRatePts, 25);
  assert.equal(trafficDeltas(t, sumTraffic([])), null);
});

test("finds landing pages with sessions but no key events", () => {
  const out = findNoConversionPages([
    { page: "/a", sessions: 500, keyEvents: 0, engagementRate: 0.5 },
    { page: "/b", sessions: 50, keyEvents: 0, engagementRate: 0.5 },
    { page: "/c", sessions: 900, keyEvents: 3, engagementRate: 0.5 },
    { page: "(not set)", sessions: 900, keyEvents: 0, engagementRate: 0.5 },
    { page: "/d", sessions: 1000, keyEvents: 0, engagementRate: 0.5 },
  ]);
  assert.deepEqual(out.map((p) => p.page), ["/d", "/a"]);
});
