import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addDays, defaultPeriod, pctChange, previousComparable, previousMonth, previousPeriod, previousWeek } from "../src/modules/reports/period.js";
import { createDb } from "../src/db/index.js";
import { runMigrations } from "../src/db/migrate.js";
import { insert, nowIso } from "../src/db/helpers.js";
import { buildSnapshot } from "../src/modules/reports/snapshot.js";
import { pdfSafe, renderCsv, renderPdf, renderXlsx } from "../src/modules/reports/render.js";
import type { ProjectRow } from "../src/core/request.js";

test("period math", () => {
  assert.deepEqual(previousMonth("2026-12-08"), { start: "2026-11-01", end: "2026-11-30" });
  assert.deepEqual(previousMonth("2026-03-01"), { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(previousMonth("2026-01-15"), { start: "2025-12-01", end: "2025-12-31" });
  // 2026-12-08 is a Tuesday: previous week is Mon 30 Nov - Sun 6 Dec.
  assert.deepEqual(previousWeek("2026-12-08"), { start: "2026-11-30", end: "2026-12-06" });
  assert.deepEqual(previousWeek("2026-12-07"), { start: "2026-11-30", end: "2026-12-06" });
  assert.deepEqual(previousPeriod({ start: "2026-11-30", end: "2026-12-06" }), { start: "2026-11-23", end: "2026-11-29" });
  assert.deepEqual(previousComparable({ start: "2026-03-01", end: "2026-03-31" }), { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(previousComparable({ start: "2026-03-05", end: "2026-03-11" }), { start: "2026-02-26", end: "2026-03-04" });
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.deepEqual(defaultPeriod("executive", "2026-12-01"), { start: "2026-11-01", end: "2026-11-30" });
  assert.equal(pctChange(110, 100), 10);
  assert.equal(pctChange(5, 0), null);
  assert.equal(pctChange(null, 3), null);
});

test("pdfSafe replaces characters outside WinAnsi", () => {
  assert.equal(pdfSafe("A → B — “x”"), 'A -> B - "x"');
  assert.equal(pdfSafe("اردو"), "????");
});

async function seededDb() {
  const db = await createDb("sqlite://:memory:");
  await runMigrations(db);
  const now = nowIso();
  const projectId = await insert(db, "projects", {
    name: "Premier PayFast", domain: "premierpayfast.com", base_url: "https://premierpayfast.com", timezone: "Asia/Karachi",
    brand_terms: '["premier payfast"]', settings: "{}", is_active: 1, created_at: now, updated_at: now,
  });
  const crawlId = await insert(db, "crawls", {
    project_id: projectId, status: "completed", mode: "baseline", finished_at: "2026-12-08T05:00:00Z", pages_crawled: 18, issues_count: 2, health_score: 60,
    score_breakdown: JSON.stringify({ categories: [{ label: "Indexability", weight: 25, penaltyPct: 40, points: 15, issues: 2 }], method: "test method" }), created_at: now,
  });
  for (const [sev, type] of [["critical", "canonical_to_staging"], ["high", "meta_description_missing"]]) {
    await insert(db, "issues", {
      project_id: projectId, crawl_id: crawlId, issue_type: type, category: "indexability", severity: sev, url: "https://premierpayfast.com/x/", title: type, description: "d",
      fingerprint: type, first_seen_at: now, last_seen_at: now, created_at: now, updated_at: now,
    });
  }
  await insert(db, "keywords", { project_id: projectId, keyword: "payment gateway pakistan", product: "onecheckout", is_tracked: 1, is_seed: 1, created_at: now, updated_at: now });
  await insert(db, "gsc_daily", { project_id: projectId, date: "2026-11-10", dimension_type: "date", clicks: 100, impressions: 2000, ctr: 0.05, position: 12 });
  await insert(db, "gsc_daily", { project_id: projectId, date: "2026-10-10", dimension_type: "date", clicks: 80, impressions: 1600, ctr: 0.05, position: 14 });
  const project = (await db.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", [projectId]))!;
  return { db, project };
}

test("snapshot assembly tags verified, estimated and unavailable data", async () => {
  const { db, project } = await seededDb();
  const snap = await buildSnapshot(db, project, "executive", { start: "2026-11-01", end: "2026-11-30" }, { today: "2026-12-08" });
  const byKey = Object.fromEntries(snap.sections.map((s) => [s.key, s]));
  assert.equal(snap.sections[0].key, "summary");
  assert.deepEqual(snap.comparisonPeriod, { start: "2026-10-01", end: "2026-10-31" });

  const tech = byKey.technical;
  assert.equal(tech.status, "verified");
  assert.match(tech.source, /Manual inspection/);
  assert.equal(tech.metrics.find((m) => m.label === "Open critical issues")?.value, 1);

  const gsc = byKey.search_console;
  assert.equal(gsc.status, "verified");
  const clicks = gsc.metrics.find((m) => m.label === "Organic clicks")!;
  assert.equal(clicks.value, 100);
  assert.equal(clicks.previous, 80);
  assert.equal(clicks.change, 25);

  assert.equal(byKey.analytics.status, "unavailable");
  assert.match(byKey.analytics.note ?? "", /Connection pending/);
  assert.equal(byKey.backlinks.status, "unavailable");
  assert.equal(byKey.performance.status, "unavailable");
  // Keywords exist but no positions: rankings unavailable, never zero.
  const kw = byKey.keywords;
  assert.equal(kw.metrics.find((m) => m.label === "Top 10 positions")?.value, null);
  assert.equal(kw.metrics.find((m) => m.label === "Top 10 positions")?.status, "unavailable");

  const summary = byKey.summary;
  assert.equal(summary.metrics.find((m) => m.label === "Organic sessions (GA4)")?.status, "unavailable");
  assert.equal(summary.metrics.find((m) => m.label === "Website health score")?.value, 60);
  assert.equal(snap.dataAvailability.length, snap.sections.length);
  await db.close();
});

test("renderers produce valid PDF, XLSX and CSV files", async () => {
  const { db, project } = await seededDb();
  const snap = await buildSnapshot(db, project, "technical_audit", { start: "2026-11-10", end: "2026-12-07" }, { today: "2026-12-08" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ppf-report-"));
  try {
    await renderPdf(snap, path.join(dir, "r.pdf"));
    await renderXlsx(snap, path.join(dir, "r.xlsx"));
    const pdf = fs.readFileSync(path.join(dir, "r.pdf"));
    const xlsx = fs.readFileSync(path.join(dir, "r.xlsx"));
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.ok(pdf.length > 1500);
    assert.equal(xlsx.subarray(0, 2).toString(), "PK");
    const csv = renderCsv(snap);
    assert.ok(csv.startsWith("﻿section,table"));
    assert.match(csv, /canonical_to_staging/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    await db.close();
  }
});
