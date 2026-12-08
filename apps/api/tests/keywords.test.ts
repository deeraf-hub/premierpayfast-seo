import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyKeyword, computeOpportunity, headroomValue, inferIntent, isBrandedKeyword, parseKeywordList } from "../src/modules/keywords/scoring.ts";

test("opportunity score uses only available inputs and reports missing ones", () => {
  const r = computeOpportunity({ volume: null, difficulty: null, position: null, relevance: 5, intent: "commercial" });
  assert.equal(r.score, Math.round(((20 * 1 + 10 * 0.9) / 30) * 1000) / 10);
  assert.deepEqual(r.missing.sort(), ["difficulty", "ranking", "volume"]);
  assert.equal(r.coverage, 0.3);
  assert.equal(r.provisional, true);
  assert.equal(r.priority, "medium", "provisional scores are capped at medium");
  assert.equal(r.confidence, "partial");
});

test("opportunity score with complete data", () => {
  const r = computeOpportunity({ volume: 1000, difficulty: 30, position: 12, relevance: 5, intent: "transactional" });
  const demand = Math.log10(1001) / Math.log10(10001);
  const expected = Math.round(((30 * demand + 20 * 0.7 + 20 * 1 + 20 * 1 + 10 * 1) / 100) * 1000) / 10;
  assert.equal(r.score, expected);
  assert.equal(r.confidence, "complete");
  assert.equal(r.priority, "high");
  assert.equal(r.provisional, false);
});

test("insufficient data gives a null score, never an invented one", () => {
  const r = computeOpportunity({ volume: null, difficulty: null, position: null, relevance: null, intent: "commercial" });
  assert.equal(r.score, null);
  assert.equal(r.priority, null);
  assert.equal(r.confidence, "insufficient");
});

test("branded keywords are capped at medium priority", () => {
  const r = computeOpportunity({ volume: 5000, difficulty: 5, position: 15, relevance: 5, intent: "transactional", isBranded: true });
  assert.equal(r.priority, "medium");
});

test("headroom favours page-two positions and knows unchecked vs not ranking", () => {
  assert.equal(headroomValue(2), 0.15);
  assert.equal(headroomValue(7), 0.75);
  assert.equal(headroomValue(15), 1);
  assert.equal(headroomValue(null), null);
  assert.equal(headroomValue(null, true), 0.35);
});

test("cluster rules map seed keywords to products", () => {
  assert.equal(classifyKeyword("Raast payment gateway").product, "raastpay");
  assert.equal(classifyKeyword("POS machine Pakistan").product, "paypos");
  assert.equal(classifyKeyword("card payment solutions Pakistan").cluster, "POS & card acceptance");
  assert.equal(classifyKeyword("payment link Pakistan").product, "paylink");
  assert.equal(classifyKeyword("recurring payment solutions").product, "1bill");
  assert.equal(classifyKeyword("WooCommerce payment gateway Pakistan").cluster, "E-commerce integrations");
  assert.equal(classifyKeyword("payment gateway API Pakistan").cluster, "E-commerce integrations");
  assert.equal(classifyKeyword("best payment gateway in Pakistan").cluster, "Payment gateway (core)");
  assert.equal(classifyKeyword("accept online payments Pakistan").cluster, "Payment collection");
  assert.equal(classifyKeyword("weather in lahore").cluster, "Unclustered");
});

test("intent heuristics and branding", () => {
  assert.equal(inferIntent("best payment gateway in Pakistan"), "commercial");
  assert.equal(inferIntent("what is raast"), "informational");
  assert.equal(inferIntent("payfast login", true), "navigational");
  assert.equal(inferIntent("payment gateway charges"), "transactional");
  assert.equal(inferIntent("lahore"), null);
  assert.equal(isBrandedKeyword("premier payfast onecheckout"), true);
  assert.equal(isBrandedKeyword("payment gateway pakistan", ["Premier PayFast", "OneCheckout"]), false);
});

test("pasted keyword lists are split and de-duplicated", () => {
  assert.deepEqual(parseKeywordList("a b\nA B, c;\t d \r\n\"e\""), ["a b", "c", "d", "e"]);
});
