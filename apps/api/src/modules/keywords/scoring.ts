/**
 * Pure keyword logic: opportunity score, priority, rule-based clustering and
 * intent heuristics. Nothing here invents data: missing inputs are reported,
 * never filled with assumed values.
 */

export type Priority = "high" | "medium" | "low";
export type Intent = "informational" | "commercial" | "transactional" | "navigational";

export interface OpportunityInput {
  volume: number | null;
  difficulty: number | null;
  position: number | null;
  /** True when a rank check ran and the domain was not found in the top 100. */
  notRanking?: boolean;
  relevance: number | null;
  intent: string | null;
  isBranded?: boolean;
}

export interface ScoreComponent {
  key: "demand" | "ease" | "headroom" | "relevance" | "intent";
  label: string;
  weight: number;
  available: boolean;
  /** 0..1 contribution before weighting; null when the input is unavailable. */
  value: number | null;
  input: string;
}

export interface OpportunityResult {
  score: number | null;
  priority: Priority | null;
  /** Share (0..1) of the total weight that was backed by real inputs. */
  coverage: number;
  confidence: "complete" | "partial" | "insufficient";
  provisional: boolean;
  missing: string[];
  components: ScoreComponent[];
}

export const SCORE_WEIGHTS = { demand: 30, ease: 20, headroom: 20, relevance: 20, intent: 10 } as const;

export const SCORING_METHOD = {
  name: "Opportunity score (0-100)",
  formula:
    "score = 100 × Σ(weight × value) ÷ Σ(weight of available inputs). Unavailable inputs are excluded rather than guessed, and coverage shows how much of the total weight was backed by data.",
  components: [
    { key: "demand", weight: SCORE_WEIGHTS.demand, value: "log10(volume + 1) ÷ log10(10,001), capped at 1 (10,000+ monthly searches = 1). Source: DataForSEO / Google Ads volume." },
    { key: "ease", weight: SCORE_WEIGHTS.ease, value: "(100 − keyword difficulty) ÷ 100. Source: DataForSEO Labs." },
    { key: "headroom", weight: SCORE_WEIGHTS.headroom, value: "Ranking headroom from current position: 1-3 → 0.15, 4-10 → 0.75, 11-20 → 1.0, 21-50 → 0.6, 51-100 → 0.4, not in top 100 (checked) → 0.35. Source: rank tracker (DataForSEO SERP or GSC average position)." },
    { key: "relevance", weight: SCORE_WEIGHTS.relevance, value: "Business relevance 1-5 ÷ 5 (set by the team)." },
    { key: "intent", weight: SCORE_WEIGHTS.intent, value: "transactional 1.0, commercial 0.9, informational 0.5, navigational 0.3." },
  ],
  priority: "high ≥ 70, medium ≥ 45, otherwise low. When coverage < 50% the priority is capped at medium and marked provisional. Branded keywords are capped at medium.",
  notes: "CPC is displayed but not scored because Pakistan CPC data are sparse. A null score means fewer than two inputs were available.",
};

const INTENT_VALUE: Record<string, number> = { transactional: 1, commercial: 0.9, informational: 0.5, navigational: 0.3 };

export function headroomValue(position: number | null, notRanking = false): number | null {
  if (position === null || position === undefined || !Number.isFinite(position) || position <= 0) return notRanking ? 0.35 : null;
  if (position <= 3) return 0.15;
  if (position <= 10) return 0.75;
  if (position <= 20) return 1;
  if (position <= 50) return 0.6;
  if (position <= 100) return 0.4;
  return 0.35;
}

export function demandValue(volume: number | null): number | null {
  if (volume === null || volume === undefined || !Number.isFinite(volume) || volume < 0) return null;
  return Math.min(1, Math.log10(volume + 1) / Math.log10(10001));
}

export function computeOpportunity(input: OpportunityInput): OpportunityResult {
  const relevance = input.relevance !== null && input.relevance !== undefined && input.relevance >= 1 ? Math.min(5, input.relevance) : null;
  const intentKey = input.intent ? input.intent.toLowerCase() : null;
  const components: ScoreComponent[] = [
    { key: "demand", label: "Search demand", weight: SCORE_WEIGHTS.demand, value: demandValue(input.volume), available: false, input: input.volume === null ? "volume unavailable" : `${input.volume}/month` },
    {
      key: "ease",
      label: "Ranking ease",
      weight: SCORE_WEIGHTS.ease,
      value: input.difficulty === null || input.difficulty === undefined ? null : Math.max(0, Math.min(1, (100 - input.difficulty) / 100)),
      available: false,
      input: input.difficulty === null || input.difficulty === undefined ? "difficulty unavailable" : `KD ${input.difficulty}`,
    },
    {
      key: "headroom",
      label: "Ranking headroom",
      weight: SCORE_WEIGHTS.headroom,
      value: headroomValue(input.position, input.notRanking),
      available: false,
      input: input.position ? `position ${Math.round(input.position * 10) / 10}` : input.notRanking ? "not in top 100" : "ranking unavailable",
    },
    { key: "relevance", label: "Business relevance", weight: SCORE_WEIGHTS.relevance, value: relevance === null ? null : relevance / 5, available: false, input: relevance === null ? "relevance not set" : `${relevance}/5` },
    { key: "intent", label: "Search intent", weight: SCORE_WEIGHTS.intent, value: intentKey && intentKey in INTENT_VALUE ? INTENT_VALUE[intentKey] : null, available: false, input: intentKey ?? "intent unknown" },
  ];
  let wSum = 0;
  let acc = 0;
  const missing: string[] = [];
  for (const c of components) {
    c.available = c.value !== null;
    if (c.value === null) {
      missing.push(c.key === "demand" ? "volume" : c.key === "ease" ? "difficulty" : c.key === "headroom" ? "ranking" : c.key);
      continue;
    }
    wSum += c.weight;
    acc += c.weight * c.value;
  }
  const total = Object.values(SCORE_WEIGHTS).reduce((a, b) => a + b, 0);
  const coverage = wSum / total;
  const availableCount = components.filter((c) => c.available).length;
  if (availableCount < 2 || wSum === 0) {
    return { score: null, priority: null, coverage, confidence: "insufficient", provisional: true, missing, components };
  }
  const score = Math.round((acc / wSum) * 1000) / 10;
  let priority: Priority = score >= 70 ? "high" : score >= 45 ? "medium" : "low";
  const provisional = coverage < 0.5;
  if ((provisional || input.isBranded) && priority === "high") priority = "medium";
  return { score, priority, coverage: Math.round(coverage * 100) / 100, confidence: missing.length ? "partial" : "complete", provisional, missing, components };
}

// ------------------------------------------------------------------ clustering
export interface ClusterRule {
  cluster: string;
  product: string | null;
  pattern: RegExp;
}

/** Ordered rules: the first match wins. Cluster names match the seeded clusters. */
export const CLUSTER_RULES: ClusterRule[] = [
  { cluster: "Raast", product: "raastpay", pattern: /\braast|raastpay|\bqr\b|qr code payment|account[- ]to[- ]account/i },
  { cluster: "Payment links", product: "paylink", pattern: /pay(ment)?[- ]?links?|paylink|whatsapp pay|link payment|pay by link|social commerce/i },
  { cluster: "POS & card acceptance", product: "paypos", pattern: /\bpos\b|paypos|point of sale|card machine|swipe machine|card terminal|soft ?pos|tap to pay|in[- ]store payment|card payment/i },
  { cluster: "Billing & recurring", product: "1bill", pattern: /1bill|\bbilling\b|\bbills?\b|invoice|invoicing|recurring|subscription|utility payment|fee collection/i },
  { cluster: "E-commerce integrations", product: "onecheckout", pattern: /shopify|woocommerce|woo commerce|magento|wordpress|opencart|plugin|\bapi\b|\bsdk\b|integration|developer/i },
  { cluster: "Wallets & Apple Pay", product: "onecheckout", pattern: /apple pay|google pay|samsung pay|digital wallet/i },
  { cluster: "Payment collection", product: null, pattern: /payment collection|collect payments?|accept (online )?payments?|receive payments?/i },
  { cluster: "Payment gateway (core)", product: "onecheckout", pattern: /payment gateway|online payments?|e-?commerce payment|checkout|merchant account|digital payments?|payment solutions?|payment processing|payment service provider|\bpsp\b/i },
];

export const BRAND_PATTERN = /premier ?pay ?fast|\bpay ?fast\b|gopayfast|onecheckout|paypos|paylink|1bill|raastpay/i;

export function isBrandedKeyword(keyword: string, brandTerms: string[] = []): boolean {
  if (BRAND_PATTERN.test(keyword)) return true;
  const k = keyword.toLowerCase().replace(/\s+/g, "");
  // Brand terms are coined names (PayFast, OneCheckout, ...); compare without spaces.
  return brandTerms.some((t) => t && t.length > 3 && k.includes(t.toLowerCase().replace(/\s+/g, "")));
}

export function classifyKeyword(keyword: string): { cluster: string; product: string | null; rule: string } {
  for (const r of CLUSTER_RULES) {
    if (r.pattern.test(keyword)) return { cluster: r.cluster, product: r.product, rule: r.pattern.source };
  }
  return { cluster: "Unclustered", product: null, rule: "none" };
}

/** Heuristic intent from wording. Returned values are labelled 'rule' (not measured). */
export function inferIntent(keyword: string, branded = false): Intent | null {
  const k = keyword.toLowerCase();
  if (branded && !/\b(vs|versus|alternative|review)\b/.test(k)) return "navigational";
  if (/\b(login|log in|sign in|portal|dashboard)\b/.test(k)) return "navigational";
  if (/\b(best|top|vs|versus|compare|comparison|review|reviews|alternatives?|cheapest)\b/.test(k)) return "commercial";
  if (/\b(how|what|why|when|which|guide|meaning|definition|tutorial|is|can|does)\b/.test(k)) return "informational";
  if (/\b(buy|price|pricing|charges?|fees?|cost|apply|sign ?up|register|get|open|order|account|integrate|setup|set up|download)\b/.test(k)) return "transactional";
  if (/\b(solutions?|services?|providers?|companies|gateway|machine|software|platform)\b/.test(k)) return "commercial";
  return null;
}

/** Splits pasted text (newlines, commas, semicolons, tabs) into clean unique keywords. */
export function parseKeywordList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\r\n,;\t]+/)) {
    const k = raw.replace(/\s+/g, " ").trim().replace(/^["']|["']$/g, "");
    if (!k || k.length > 200) continue;
    const key = k.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(k);
  }
  return out;
}
