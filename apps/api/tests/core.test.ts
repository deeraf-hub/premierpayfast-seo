// Tests for scheduling (cron in Asia/Karachi), credential encryption and password hashing.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeCron, isValidCron, nextCronRun } from "../src/modules/automation/cron.js";
import { JOBS } from "../src/modules/automation/jobs.js";
import { decryptJson, encryptJson } from "../src/core/crypto.js";
import { hashPassword, verifyPassword } from "../src/core/auth.js";

describe("cron schedule", () => {
  it("validates expressions", () => {
    assert.equal(isValidCron("0 9 * * *"), true);
    assert.equal(isValidCron("*/15 9-17 * * mon-fri"), true);
    assert.equal(isValidCron("0 9 * *"), false);
    assert.equal(isValidCron("61 9 * * *") && nextCronRun("61 9 * * *", "UTC") !== null, false);
  });

  it("computes the next daily 09:00 Asia/Karachi run (UTC+5)", () => {
    const from = new Date("2026-12-08T10:00:00Z"); // 15:00 PKT
    assert.equal(nextCronRun("0 9 * * *", "Asia/Karachi", from)?.toISOString(), "2026-12-09T04:00:00.000Z");
  });

  it("computes the next Monday 10:00 PKT run", () => {
    const from = new Date("2026-12-08T10:00:00Z"); // Tuesday
    assert.equal(nextCronRun("0 10 * * 1", "Asia/Karachi", from)?.toISOString(), "2026-12-14T05:00:00.000Z");
  });

  it("computes the next 1st-of-month 09:00 PKT run", () => {
    const from = new Date("2026-12-08T10:00:00Z");
    assert.equal(nextCronRun("0 9 1 * *", "Asia/Karachi", from)?.toISOString(), "2027-01-01T04:00:00.000Z");
  });

  it("describes common schedules", () => {
    assert.equal(describeCron("45 9 * * *"), "Daily at 09:45");
    assert.equal(describeCron("0 10 * * 1"), "Every Monday at 10:00");
    assert.equal(describeCron("0 9 1 * *"), "Monthly on day 1 at 09:00");
  });

  it("every default job has a valid cron and the brief's timing", () => {
    for (const j of JOBS) assert.ok(isValidCron(j.cron), `${j.key} has invalid cron`);
    const byKey = Object.fromEntries(JOBS.map((j) => [j.key, j.cron]));
    assert.equal(byKey.daily_site_check, "0 9 * * *");
    assert.equal(byKey.weekly_full_crawl, "0 10 * * 1");
    assert.equal(byKey.monthly_report, "0 9 1 * *");
  });
});

describe("security primitives", () => {
  it("encrypts credentials with AES-256-GCM and detects tampering", () => {
    const secret = { api_key: "test-key-123", login: "user" };
    const enc = encryptJson(secret);
    assert.ok(!enc.includes("test-key-123"));
    assert.deepEqual(decryptJson(enc), secret);
    const tampered = enc.slice(0, -4) + (enc.endsWith("AAAA") ? "BBBB" : "AAAA");
    assert.throws(() => decryptJson(tampered));
  });

  it("hashes passwords with a per-hash salt", () => {
    const h1 = hashPassword("correct horse battery");
    const h2 = hashPassword("correct horse battery");
    assert.notEqual(h1, h2);
    assert.equal(verifyPassword("correct horse battery", h1), true);
    assert.equal(verifyPassword("wrong password!!", h1), false);
  });
});
