import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  aggregate,
  computeSyncWindow,
  ctrBaseline,
  deltas,
  findDrops,
  findLowCtr,
  findStrikingDistance,
  keyPageUrls,
  mapGscRows,
  mapInspection,
  periodLength,
  positionBucket,
  previousPeriod,
  reportingRange,
  toCsv,
  totalsFromSums,
  type KeyedTotals,
} from "../src/modules/gsc/analysis.js";

test("date arithmetic crosses month and year boundaries", () => {
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addDays("2024-03-01", -1), "2024-02-29");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(periodLength("2026-11-01", "2026-11-28"), 28);
  assert.deepEqual(previousPeriod("2026-11-01", "2026-11-28"), { startDate: "2026-10-04", endDate: "2026-10-31" });
});

test("first sync covers 16 months ending 3 days ago with a 90-day detail window", () => {
  const w = computeSyncWindow({ today: "2026-12-08", lastStoredDate: null });
  assert.equal(w.mode, "full");
  assert.equal(w.endDate, "2026-12-05");
  assert.equal(periodLength(w.startDate, w.endDate), 486);
  assert.equal(periodLength(w.detailStartDate, w.endDate), 90);
});

test("incremental sync restarts 3 days before the last stored date", () => {
  const w = computeSyncWindow({ today: "2026-12-08", lastStoredDate: "2026-12-04" });
  assert.equal(w.mode, "incremental");
  assert.equal(w.startDate, "2026-12-01");
  assert.equal(w.detailStartDate, "2026-12-01");
  assert.equal(w.endDate, "2026-12-05");
});

test("custom days and full override; window never exceeds retention", () => {
  assert.equal(computeSyncWindow({ today: "2026-12-08", lastStoredDate: "2026-12-04", days: 7 }).startDate, "2026-11-29");
  assert.equal(computeSyncWindow({ today: "2026-12-08", lastStoredDate: "2026-12-04", full: true }).mode, "full");
  const w = computeSyncWindow({ today: "2026-12-08", lastStoredDate: "2020-01-01" });
  assert.equal(periodLength(w.startDate, w.endDate), 486);
});

test("reporting range ends on the latest data date by default", () => {
  assert.deepEqual(reportingRange({}, "2026-12-05", "2026-12-08"), { startDate: "2026-11-08", endDate: "2026-12-05" });
  assert.deepEqual(reportingRange({ days: 7 }, null, "2026-12-08"), { startDate: "2026-12-02", endDate: "2026-12-08" });
  assert.deepEqual(reportingRange({ startDate: "2026-12-05", endDate: "2026-12-01" }, null, "x"), { startDate: "2026-12-01", endDate: "2026-12-05" });
});

test("aggregation recomputes CTR and weights position by impressions", () => {
  const t = aggregate([
    { clicks: 10, impressions: 100, position: 2 },
    { clicks: 0, impressions: 300, position: 10 },
  ]);
  assert.equal(t.clicks, 10);
  assert.equal(t.impressions, 400);
  assert.equal(t.ctr, 0.025);
  assert.equal(t.position, 8);
  assert.deepEqual(aggregate([]), { clicks: 0, impressions: 0, ctr: null, position: null });
  assert.deepEqual(totalsFromSums("5", "50", "250"), { clicks: 5, impressions: 50, ctr: 0.1, position: 5 });
});

test("deltas: percent changes, CTR points and position improvement sign", () => {
  const d = deltas({ clicks: 150, impressions: 1000, ctr: 0.15, position: 5 }, { clicks: 100, impressions: 1000, ctr: 0.1, position: 8 });
  assert.deepEqual(d, { clicks: 50, impressions: 0, ctrPts: 5, position: 3 });
  assert.equal(deltas({ clicks: 1, impressions: 1, ctr: 1, position: 1 }, null), null);
  assert.equal(deltas({ clicks: 5, impressions: 0, ctr: null, position: null }, { clicks: 0, impressions: 0, ctr: null, position: null })?.clicks, null);
});

const k = (key: string, clicks: number, impressions: number, position: number): KeyedTotals => ({ key, clicks, impressions, ctr: impressions ? clicks / impressions : null, position });

test("striking distance: positions 4-20 with at least 100 impressions, sorted by impressions", () => {
  const out = findStrikingDistance([k("a", 1, 500, 3), k("b", 2, 800, 7), k("c", 0, 90, 9), k("d", 1, 1200, 15), k("e", 0, 400, 25)]);
  assert.deepEqual(out.map((r) => r.key), ["d", "b"]);
});

test("low CTR uses the site's own bucket baseline", () => {
  assert.equal(positionBucket(3.4), "1-3");
  assert.equal(positionBucket(3.6), "4-6");
  assert.equal(positionBucket(15), "11-20");
  const items = [k("good", 100, 1000, 5), k("bad", 10, 1000, 5), k("small", 0, 100, 5)];
  const base = ctrBaseline(items);
  assert.ok(Math.abs((base["4-6"] ?? 0) - 110 / 2100) < 1e-9);
  const low = findLowCtr(items, base);
  assert.deepEqual(low.map((r) => r.key), ["bad"]);
  assert.equal(low[0].clickGap, Math.round(1000 * (110 / 2100) - 10));
  assert.deepEqual(findLowCtr(items, {}), []);
});

test("drops require a meaningful base and the threshold", () => {
  const out = findDrops(new Map([["/a", 10], ["/b", 90], ["/d", 5]]), new Map([["/a", 100], ["/b", 100], ["/c", 50], ["/d", 20]]));
  assert.deepEqual(out.map((d) => d.key), ["/a", "/c"]);
  assert.equal(out[0].changePct, -90);
  assert.equal(out[1].current, 0);
});

test("maps API rows into daily records", () => {
  const recs = mapGscRows([
    { keys: ["2026-12-01", "payment gateway pakistan"], clicks: 3, impressions: 120, ctr: 0.025, position: 8.4 },
    { keys: ["bad-date", "x"], clicks: 1, impressions: 1, ctr: 1, position: 1 },
  ], "query");
  assert.equal(recs.length, 1);
  assert.deepEqual(recs[0], { date: "2026-12-01", dimension_type: "query", key1: "payment gateway pakistan", key2: "", clicks: 3, impressions: 120, ctr: 0.025, position: 8.4 });
  const pair = mapGscRows([{ keys: ["2026-12-01", "q", "https://x/p"], clicks: 1, impressions: 2, ctr: 0.5, position: 3 }], "query_page");
  assert.equal(pair[0].key2, "https://x/p");
  assert.equal(mapGscRows([{ keys: ["2026-12-01"], clicks: 1, impressions: 2, ctr: 0.5, position: 3 }], "date")[0].key1, "");
});

test("maps URL Inspection results", () => {
  const rec = mapInspection("https://example.com/", {
    indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed", indexingState: "INDEXING_ALLOWED", robotsTxtState: "ALLOWED", lastCrawlTime: "2026-12-01T00:00:00Z", googleCanonical: "https://example.com/", userCanonical: "https://example.com/" },
    mobileUsabilityResult: { verdict: "VERDICT_UNSPECIFIED" },
    richResultsResult: { verdict: "PASS", detectedItems: [{ richResultType: "FAQ" }] },
  });
  assert.equal(rec.verdict, "PASS");
  assert.equal(rec.coverage_state, "Submitted and indexed");
  assert.deepEqual(JSON.parse(rec.rich_results), { verdict: "PASS", types: ["FAQ"] });
  const empty = mapInspection("https://example.com/x", null);
  assert.equal(empty.verdict, null);
});

test("key page URLs and CSV escaping", () => {
  assert.deepEqual(keyPageUrls("https://premierpayfast.com", ["/", "/onecheckout/", "/", "https://premierpayfast.com/x"]), [
    "https://premierpayfast.com/",
    "https://premierpayfast.com/onecheckout/",
    "https://premierpayfast.com/x",
  ]);
  const csv = toCsv(["a", "b"], [{ a: '=HYPERLINK("x")', b: -5 }, { a: 'say "hi"', b: null }]);
  assert.ok(csv.startsWith("﻿a,b\r\n"));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")","-5"`));
  assert.ok(csv.includes(`"say ""hi""",""`));
});
