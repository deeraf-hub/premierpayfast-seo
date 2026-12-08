/**
 * Rule-based 90-day content planner. Spreads publishing slots across products and keyword
 * clusters, prioritising business relevance and (where a data source supplied it) the
 * opportunity score. It never invents metrics: missing volumes are reported as unavailable.
 */
import { inferIntent, titleCase, type Intent, type ProductInfo } from "../content/generators.js";

export const CAL_FORMATS = ["blog", "guide", "how_to", "comparison", "faq", "landing_page_update"] as const;
export type CalFormat = (typeof CAL_FORMATS)[number];
export const REVIEW_STATUSES = ["not_started", "drafting", "in_review", "changes_requested", "approved"] as const;
export const PUBLISH_STATUSES = ["planned", "in_progress", "scheduled", "published", "cancelled"] as const;
export const CAL_PRIORITIES = ["critical", "high", "medium", "low"] as const;

export interface PlannerKeyword {
  keyword: string;
  intent: string | null;
  product: string | null;
  cluster: string | null;
  relevance: number | null;
  opportunity: number | null;
  volume: number | null;
}

export interface PlannedItem {
  publishDate: string;
  title: string;
  targetKeyword: string;
  intent: Intent;
  product: string | null;
  format: CalFormat;
  outline: string[];
  priority: "high" | "medium" | "low";
  assigneeTeam: "content" | "seo";
  keywordSource: "keyword_list" | "product_theme";
  cluster: string | null;
  notes: string;
}

export interface PlanInput {
  startDate: string;
  days: number;
  perWeek: number;
  keywords: PlannerKeyword[];
  products: ProductInfo[];
  /** Keywords already covered by content or future calendar entries (lower-case). */
  exclude?: Set<string>;
  /** Product keys to include; empty = all. */
  productFilter?: string[];
}

const WEEKDAY_SLOTS: Record<number, number[]> = { 1: [3], 2: [2, 4], 3: [1, 3, 5], 4: [1, 2, 4, 5], 5: [1, 2, 3, 4, 5] };

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Publishing dates (YYYY-MM-DD) in [start, start+days) on the weekday slots for the cadence. */
export function publishSlots(startDate: string, days: number, perWeek: number): string[] {
  const weekdays = WEEKDAY_SLOTS[Math.max(1, Math.min(5, Math.round(perWeek)))];
  const out: string[] = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(startDate, i);
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (weekdays.includes(dow)) out.push(d);
  }
  return out;
}

function score(k: PlannerKeyword): number {
  return (k.opportunity ?? 0) + (k.relevance ?? 3) * 20 + (k.volume ? Math.log10(k.volume + 1) : 0);
}

export function chooseFormat(intent: Intent, firstForProduct: boolean, index: number): CalFormat {
  if (firstForProduct && intent !== "informational") return "landing_page_update";
  if (index % 7 === 6) return "faq";
  if (intent === "informational") return index % 2 ? "guide" : "blog";
  if (intent === "transactional") return "how_to";
  return index % 2 ? "comparison" : "blog";
}

export function titleFor(format: CalFormat, keyword: string, productName: string | null): string {
  const kw = titleCase(keyword);
  const p = productName ?? "Premier PayFast";
  switch (format) {
    case "landing_page_update":
      return `Update ${p} page for "${keyword}"`;
    case "how_to":
      return `How to Get Started with ${kw}`;
    case "guide":
      return `${kw}: A Practical Guide for Pakistani Businesses`;
    case "comparison":
      // "Choosing <noun>" reads badly for verb-led keywords ("accept online payments"), so use a neutral frame.
      return `${kw}: What Pakistani Merchants Should Compare`;
    case "faq":
      return `${kw}: Frequently Asked Questions`;
    default:
      return `${kw}: What Businesses in Pakistan Need to Know`;
  }
}

export function outlineFor(format: CalFormat, keyword: string, productName: string | null): string[] {
  const p = productName ?? "Premier PayFast";
  const base: Record<CalFormat, string[]> = {
    landing_page_update: [`Answer "${keyword}" in the first 100 words`, "How it works (3–5 steps)", "Key features [VERIFY]", "FAQs with FAQPage schema", "Primary CTA above the fold"],
    how_to: ["Who this is for", "Before you start: requirements [VERIFY]", "Step-by-step setup", "Troubleshooting", `How ${p} helps`, "FAQs"],
    guide: [`What is ${keyword}?`, "Why it matters", "How it works", "Common mistakes", `Where ${p} fits`, "FAQs", "Next steps"],
    comparison: ["Selection criteria", "Payment methods and customer experience", "Integration effort", "Security and compliance checklist [VERIFY]", `How ${p} fits`, "FAQs"],
    faq: ["Getting started", "Payments and settlement [VERIFY]", "Integration", "Security", "Support and contact"],
    blog: ["Introduction and context", "Key points for merchants", "Practical examples [VERIFY]", `How ${p} helps`, "Conclusion and CTA"],
  };
  return base[format];
}

/** Builds the plan. Pure and deterministic for a given input. */
export function buildPlan(input: PlanInput): PlannedItem[] {
  const slots = publishSlots(input.startDate, input.days, input.perWeek);
  const exclude = input.exclude ?? new Set<string>();
  const products = input.products.filter((p) => !input.productFilter?.length || input.productFilter.includes(p.key));
  const productNames = new Map(products.map((p) => [p.key, p.name]));

  // Queues per product (null = brand/general) sorted by score; clusters interleaved inside.
  const queues = new Map<string, PlannerKeyword[]>();
  for (const k of input.keywords) {
    if (exclude.has(k.keyword.toLowerCase())) continue;
    const key = k.product ?? "general";
    if (key !== "general" && !productNames.has(key)) continue;
    if (key === "general" && input.productFilter?.length) continue;
    queues.set(key, [...(queues.get(key) ?? []), k]);
  }
  for (const [key, list] of queues) {
    list.sort((a, b) => score(b) - score(a));
    // Interleave clusters so consecutive items for a product do not share a cluster.
    const byCluster = new Map<string, PlannerKeyword[]>();
    for (const k of list) byCluster.set(k.cluster ?? "", [...(byCluster.get(k.cluster ?? "") ?? []), k]);
    const out: PlannerKeyword[] = [];
    while (out.length < list.length) for (const l of byCluster.values()) if (l.length) out.push(l.shift()!);
    queues.set(key, out);
  }
  // Product themes as fallback topics once a product's keywords are used up.
  const themeQueues = new Map(products.map((p) => [p.key, p.themes.filter((t) => !exclude.has(t.toLowerCase()))]));
  const order = [...products.map((p) => p.key), ...(queues.has("general") ? ["general"] : [])].sort((a, b) => score(queues.get(b)?.[0] ?? ({} as PlannerKeyword)) - score(queues.get(a)?.[0] ?? ({} as PlannerKeyword)));

  const firstSeen = new Set<string>();
  const items: PlannedItem[] = [];
  let cursor = 0;
  let guard = 0;
  while (items.length < slots.length && guard < slots.length * (order.length + 1) + 10) {
    guard++;
    const key = order[cursor % order.length];
    cursor++;
    if (!key) break;
    const q = queues.get(key);
    let kw: PlannerKeyword | undefined = q?.shift();
    let source: PlannedItem["keywordSource"] = "keyword_list";
    if (!kw) {
      const theme = themeQueues.get(key)?.shift();
      if (!theme) continue;
      kw = { keyword: theme, intent: null, product: key, cluster: null, relevance: null, opportunity: null, volume: null };
      source = "product_theme";
    }
    const intent = (kw.intent as Intent) ?? inferIntent(kw.keyword);
    const productKey = key === "general" ? null : key;
    const first = productKey !== null && !firstSeen.has(productKey) && source === "keyword_list";
    if (productKey) firstSeen.add(productKey);
    const format = chooseFormat(intent, first, items.length);
    const pname = productKey ? productNames.get(productKey) ?? null : null;
    const dayIndex = items.length;
    const notes = [
      source === "product_theme" ? "Topic from product themes (no keyword data yet)." : `Keyword from list${kw.cluster ? ` · cluster: ${kw.cluster}` : ""}.`,
      `Search volume: ${kw.volume ?? "unavailable"}.`,
      "Draft requires human review before publishing.",
    ].join(" ");
    items.push({
      publishDate: slots[dayIndex],
      title: titleFor(format, kw.keyword, pname),
      targetKeyword: kw.keyword,
      intent,
      product: productKey,
      format,
      outline: outlineFor(format, kw.keyword, pname),
      priority: source === "product_theme" ? "low" : (kw.relevance ?? 0) >= 5 && dayIndex < Math.ceil(slots.length / 3) ? "high" : (kw.relevance ?? 0) >= 4 ? "medium" : "low",
      assigneeTeam: format === "landing_page_update" ? "seo" : "content",
      keywordSource: source,
      cluster: kw.cluster,
      notes,
    });
  }
  return items;
}
