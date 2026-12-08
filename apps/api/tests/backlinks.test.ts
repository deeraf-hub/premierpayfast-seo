import { test } from "node:test";
import assert from "node:assert/strict";
import {
  backlinkSignals,
  canTransition,
  classifyAnchor,
  detectProhibitedTactic,
  diffBacklinks,
  growth,
} from "../src/modules/backlinks/analysis.js";

const L = (s: string, t = "https://premierpayfast.com/", extra: Record<string, unknown> = {}) => ({ source_url: s, target_url: t, ...extra });

test("diffBacklinks detects new and lost links on a complete list", () => {
  const previous = [L("https://a.com/1"), L("https://b.com/1")];
  const current = [L("https://a.com/1"), L("https://c.com/1")];
  const d = diffBacklinks({ previous, current, complete: true });
  assert.deepEqual(d.newLinks.map((l) => l.source_url), ["https://c.com/1"]);
  assert.deepEqual(d.lostLinks.map((l) => l.source_url), ["https://b.com/1"]);
  assert.equal(d.unchanged, 1);
});

test("diffBacklinks does not treat absence from a truncated list as lost", () => {
  const d = diffBacklinks({ previous: [L("https://b.com/1")], current: [L("https://a.com/1")], complete: false });
  assert.equal(d.lostLinks.length, 0);
  assert.equal(d.newLinks.length, 1);
});

test("diffBacklinks honours the provider lost flag", () => {
  const d = diffBacklinks({ previous: [L("https://b.com/1")], current: [L("https://b.com/1", undefined, { is_lost: true })], complete: false });
  assert.equal(d.lostLinks.length, 1);
  assert.equal(d.newLinks.length, 0);
});

test("growth returns null when either side is unavailable", () => {
  assert.deepEqual(growth(120, 100), { delta: 20, pct: 20 });
  assert.deepEqual(growth(null, 100), { delta: null, pct: null });
  assert.deepEqual(growth(10, null), { delta: null, pct: null });
});

test("classifyAnchor", () => {
  const brand = ["premier payfast", "payfast"];
  assert.equal(classifyAnchor("Premier PayFast", brand), "branded");
  assert.equal(classifyAnchor("https://premierpayfast.com", brand), "url");
  assert.equal(classifyAnchor("premierpayfast.com", brand), "url");
  assert.equal(classifyAnchor("click here", brand), "generic");
  assert.equal(classifyAnchor("best payment gateway in pakistan", brand, ["payment gateway"]), "keyword");
  assert.equal(classifyAnchor("", brand), "empty");
  assert.equal(classifyAnchor("an article", brand), "other");
});

test("backlinkSignals flags only rule matches from provided data", () => {
  const base = { anchor: "Premier PayFast", domain_rank: 120, is_dofollow: 1, status: "active" };
  const links = [
    { ...base, source_url: "https://news.pk/a", source_domain: "news.pk" },
    { ...base, source_url: "https://spam.xyz/casino", source_domain: "spam.xyz", anchor: "online casino", domain_rank: 0 },
    { ...base, source_url: "https://lost.com/a", source_domain: "lost.com", anchor: "casino", status: "lost" },
  ];
  const s = Object.fromEntries(backlinkSignals(links).map((x) => [x.rule, x.count]));
  assert.equal(s.spam_terms, 1);
  assert.equal(s.low_trust_tld, 1);
  assert.equal(s.zero_domain_rank, 1);
  assert.equal(s.sitewide, 0);
});

test("prohibited tactics are detected", () => {
  assert.ok(detectProhibitedTactic("We could buy backlinks from this network"));
  assert.ok(detectProhibitedTactic("PBN outreach"));
  assert.ok(detectProhibitedTactic(null, "automated blog comment links"));
  assert.equal(detectProhibitedTactic("Shopify app directory listing for OneCheckout"), null);
});

test("opportunity status transitions", () => {
  assert.ok(canTransition("identified", "drafted"));
  assert.ok(canTransition("approved", "contacted"));
  assert.ok(!canTransition("drafted", "contacted"));
  assert.ok(!canTransition("identified", "approved"));
  assert.ok(!canTransition("won", "identified"));
});
