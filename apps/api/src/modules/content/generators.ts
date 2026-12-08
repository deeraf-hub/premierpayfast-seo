/**
 * Deterministic (rule-based) content generators. They only rearrange data that already
 * exists in the platform (keywords, crawled pages, issues, product themes) into briefs,
 * outlines and suggestions. They never invent facts: anything that needs a business
 * fact (fees, licences, integrations, numbers) is emitted as a [VERIFY: ...] placeholder.
 */

export const CONTENT_TYPES = [
  "blog_ideas",
  "content_brief",
  "outline",
  "article_draft",
  "meta_titles",
  "meta_descriptions",
  "product_page_recommendations",
  "faq",
  "internal_links",
  "image_alt_text",
  "content_refresh",
  "structured_data",
] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

export const CONTENT_STATUSES = ["draft", "in_review", "approved", "rejected", "published", "archived"] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];

export const INTENTS = ["informational", "commercial", "transactional", "navigational"] as const;
export type Intent = (typeof INTENTS)[number];

export interface ContentTypeDef {
  key: ContentType;
  label: string;
  description: string;
  ruleBased: boolean;
}

export const CONTENT_TYPE_DEFS: ContentTypeDef[] = [
  { key: "blog_ideas", label: "Blog ideas", description: "Topic ideas mapped to keywords, intent and products.", ruleBased: true },
  { key: "content_brief", label: "Content brief", description: "Writer brief: keyword, intent, audience, structure, links, CTA, meta and schema.", ruleBased: true },
  { key: "outline", label: "Outline", description: "Heading structure (H1/H2/H3) for a new page or article.", ruleBased: true },
  { key: "article_draft", label: "First-draft article", description: "Full first draft for editorial review. Needs an AI provider.", ruleBased: false },
  { key: "meta_titles", label: "Meta titles", description: "Title tag variants with length checks.", ruleBased: true },
  { key: "meta_descriptions", label: "Meta descriptions", description: "Meta description variants with length checks.", ruleBased: true },
  { key: "product_page_recommendations", label: "Product page recommendations", description: "Improvements for a product page from audit issues and keyword data.", ruleBased: true },
  { key: "faq", label: "FAQ content", description: "Question set with answer placeholders and FAQPage schema.", ruleBased: true },
  { key: "internal_links", label: "Internal linking suggestions", description: "Relevant internal pages and anchor text.", ruleBased: true },
  { key: "image_alt_text", label: "Image alt text", description: "Alt text drafts for images that are missing it.", ruleBased: true },
  { key: "content_refresh", label: "Content refresh recommendations", description: "Refresh plan for an existing page from audit and search data.", ruleBased: true },
  { key: "structured_data", label: "Structured data suggestions", description: "JSON-LD templates with [VERIFY] placeholders.", ruleBased: true },
];

export interface ProductInfo {
  key: string;
  name: string;
  path: string;
  themes: string[];
}

export interface KeywordInfo {
  keyword: string;
  intent: string | null;
  product: string | null;
  cluster: string | null;
  volume: number | null;
  difficulty: number | null;
  relevance: number | null;
  targetUrl: string | null;
  currentPosition: number | null;
}

export interface PageInfo {
  url: string;
  title: string | null;
  metaDescription: string | null;
  h1: string[];
  wordCount: number | null;
  imagesMissingAlt: string[];
  jsonLdTypes: string[];
  source: "crawler" | "manual_inspection";
}

export interface SitePage {
  url: string;
  title: string | null;
}

export interface IssueInfo {
  id: number;
  type: string;
  severity: string;
  url: string | null;
  title: string;
  recommendation: string | null;
  evidence: Record<string, unknown>;
}

export interface GenContext {
  brand: string;
  siteUrl: string;
  type: ContentType;
  targetKeyword: string | null;
  topic: string | null;
  product: ProductInfo | null;
  intent: Intent | null;
  audience: string | null;
  keyword: KeywordInfo | null;
  supportingKeywords: string[];
  page: PageInfo | null;
  sitePages: SitePage[];
  issues: IssueInfo[];
  questions: string[];
  count: number;
}

export interface InternalLink {
  url: string;
  anchor: string;
  reason: string;
}

export interface ContentMeta {
  targetKeyword: string | null;
  searchIntent: Intent;
  targetAudience: string;
  pageStructure: string[];
  supportingKeywords: string[];
  internalLinks: InternalLink[];
  cta: string;
  metaTitle: string;
  metaDescription: string;
  schemaSuggestion: { types: string[]; jsonLd: Record<string, unknown> };
  generatedBy: "rule_based" | "ai";
  provider?: string | null;
  model?: string | null;
  url?: string | null;
  product?: string | null;
  dataNotes: string[];
  verifyPlaceholders: number;
  [k: string]: unknown;
}

export interface GeneratedContent {
  type: ContentType;
  title: string;
  body: string;
  meta: ContentMeta;
}

// ---------------------------------------------------------------- small helpers

export function titleCase(s: string): string {
  const small = new Set(["a", "an", "and", "as", "at", "for", "in", "of", "on", "or", "the", "to", "vs", "with", "by"]);
  const keepCase = /^(POS|API|QR|PK|SBP|1Bill|PayPOS|PayLink|RaastPay|OneCheckout|WooCommerce|Shopify|Raast|Pakistan|Apple|Pay)$/i;
  return s
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) => {
      if (/[A-Z].*[A-Z]/.test(w) || /\d/.test(w)) return w; // already styled (e.g. PayPOS, 1Bill, API)
      if (keepCase.test(w)) return w.charAt(0).toUpperCase() + w.slice(1);
      if (i > 0 && small.has(w.toLowerCase())) return w.toLowerCase();
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

/** Truncates at a word boundary without exceeding `max` characters. */
export function truncateWords(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  const idx = cut.lastIndexOf(" ");
  return (idx > max * 0.6 ? cut.slice(0, idx) : s.slice(0, max)).replace(/[\s,;:–-]+$/, "");
}

export function countVerify(text: string): number {
  return (text.match(/\[VERIFY/g) ?? []).length;
}

export function inferIntent(keyword: string | null | undefined): Intent {
  const k = (keyword ?? "").toLowerCase();
  if (!k) return "informational";
  if (/\b(login|sign in|contact|customer care|helpline)\b/.test(k)) return "navigational";
  if (/\b(how|what|why|when|guide|meaning|explained|tutorial|api|docs?)\b/.test(k)) return "informational";
  if (/\b(buy|price|pricing|fees?|charges|sign ?up|apply|get|for shopify|for woocommerce|integration|plugin)\b/.test(k)) return "transactional";
  if (/\b(best|top|vs|versus|compare|comparison|review|alternatives?)\b/.test(k)) return "commercial";
  return "commercial";
}

function normalizeIntent(v: string | null | undefined, keyword: string | null): Intent {
  return (INTENTS as readonly string[]).includes(String(v)) ? (v as Intent) : inferIntent(keyword);
}

export function defaultAudience(product: ProductInfo | null, intent: Intent): string {
  const base: Record<string, string> = {
    onecheckout: "Pakistani e-commerce merchants and developers choosing an online payment gateway",
    paypos: "Retailers, restaurants and shops in Pakistan that accept card payments in store",
    paylink: "Small businesses and social sellers in Pakistan that collect payments without a website",
    "1bill": "Billers, schools, utilities and service businesses collecting invoices and recurring payments",
    raastpay: "Merchants in Pakistan who want to accept instant Raast account-to-account and QR payments",
  };
  const who = (product && base[product.key]) || "Business owners, finance teams and developers in Pakistan evaluating digital payment solutions";
  return intent === "informational" ? `${who} (research stage)` : who;
}

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/https?:\/\/[^/]+/, "")
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 2 && !["the", "and", "for", "with", "pakistan", "www", "com", "html"].includes(t));
}

function overlap(a: string[], b: string[]): number {
  const set = new Set(a);
  return b.filter((t) => set.has(t)).length;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function absolute(siteUrl: string, path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return `${siteUrl.replace(/\/$/, "")}${path.startsWith("/") ? "" : "/"}${path}`;
}

// ---------------------------------------------------------------- building blocks

export function suggestInternalLinks(ctx: Pick<GenContext, "targetKeyword" | "topic" | "product" | "sitePages" | "siteUrl" | "page">, limit = 6): InternalLink[] {
  const kwTokens = tokens(`${ctx.targetKeyword ?? ""} ${ctx.topic ?? ""} ${ctx.product?.name ?? ""} ${(ctx.product?.themes ?? []).join(" ")}`);
  const selfPath = ctx.page ? pathOf(ctx.page.url) : null;
  const out: InternalLink[] = [];
  const seen = new Set<string>();
  const push = (url: string, anchor: string, reason: string) => {
    const p = pathOf(url);
    if (seen.has(p) || p === selfPath) return;
    seen.add(p);
    out.push({ url, anchor, reason });
  };
  if (ctx.product) push(absolute(ctx.siteUrl, ctx.product.path), ctx.product.name, "Primary product page for this topic");
  const scored = ctx.sitePages
    .map((p) => ({ p, score: overlap(kwTokens, tokens(`${pathOf(p.url)} ${p.title ?? ""}`)) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  for (const { p } of scored) {
    if (out.length >= limit - 1) break;
    const anchor = (p.title ?? pathOf(p.url)).split(/\s[|–-]\s/)[0].trim();
    push(p.url, anchor || pathOf(p.url), "Shares topic terms with the target keyword");
  }
  push(absolute(ctx.siteUrl, "/contact-us/"), "Contact the Premier PayFast team", "Conversion path for merchant enquiries");
  return out.slice(0, limit);
}

export function buildCta(product: ProductInfo | null, intent: Intent): string {
  if (intent === "informational") return product ? `Explore ${product.name} or contact the Premier PayFast team to discuss your requirements.` : "Contact the Premier PayFast team to discuss the right payment solution for your business.";
  return product ? `Request a ${product.name} consultation or start merchant sign-up with Premier PayFast.` : "Start merchant sign-up or speak to the Premier PayFast sales team.";
}

export function metaTitleVariants(keyword: string, product: ProductInfo | null, brand = "Premier PayFast"): Array<{ text: string; length: number; withinLimit: boolean }> {
  const kw = titleCase(keyword);
  const raw = [
    `${kw} | ${brand}`,
    product ? `${kw} with ${product.name} | ${brand}` : `${kw}: Solutions for Businesses | ${brand}`,
    `${kw} for Pakistani Businesses | ${brand}`,
    product ? `${product.name}: ${kw} | ${brand}` : `${kw} Explained | ${brand}`,
    `${kw} – Features & How to Get Started`,
  ];
  return [...new Set(raw)].map((text) => ({ text, length: text.length, withinLimit: text.length <= 60 }));
}

export function metaDescriptionVariants(keyword: string, product: ProductInfo | null, intent: Intent): Array<{ text: string; length: number; withinLimit: boolean }> {
  const p = product?.name ?? "Premier PayFast";
  const themes = product?.themes.slice(0, 2).join(" and ") ?? "digital payments";
  const raw =
    intent === "informational"
      ? [
          `Learn how ${keyword} works for businesses in Pakistan, the steps involved and what to check before you start. A practical guide from Premier PayFast.`,
          `A clear guide to ${keyword}: key concepts, ${themes}, and how Pakistani businesses can get started with ${p}.`,
          `Understand ${keyword} in plain language. See how ${p} supports ${themes} for Pakistani merchants.`,
        ]
      : [
          `${p} helps Pakistani businesses with ${keyword}. See features, integration options and how to get started with Premier PayFast.`,
          `Looking for ${keyword}? Compare what to look for and explore ${p} for ${themes}. Talk to Premier PayFast today.`,
          `Explore ${keyword} with ${p}: ${themes} for merchants in Pakistan. Check requirements and contact our team to get started.`,
        ];
  return raw.map((t) => {
    const text = truncateWords(t, 158);
    return { text, length: text.length, withinLimit: text.length >= 120 && text.length <= 160 };
  });
}

export function pageStructure(type: ContentType, keyword: string, product: ProductInfo | null, intent: Intent): string[] {
  const kw = titleCase(keyword);
  if (type === "faq") return [`H1: ${kw}: Frequently Asked Questions`, "H2: Getting started", "H2: Payments and settlement [VERIFY: confirm topics with operations]", "H2: Integration and technical questions", "H2: Security and compliance", "H2: Still have questions? (CTA)"];
  if (type === "product_page_recommendations" && product)
    return [
      `H1: ${product.name} – ${titleCase(product.themes[0] ?? keyword)}`,
      "H2: What it is and who it is for",
      "H2: Key features",
      "H2: How it works (3–5 steps)",
      "H2: Supported payment methods [VERIFY: list from product team]",
      "H2: Integrations and developer resources",
      "H2: Security and compliance [VERIFY: only claims confirmed by compliance]",
      "H2: Frequently asked questions",
      "H2: Get started (CTA)",
    ];
  if (intent === "informational")
    return [`H1: ${kw}: A Practical Guide for Pakistani Businesses`, `H2: What is ${keyword}?`, "H2: Why it matters for your business", "H2: How it works step by step", "H2: Requirements and documents [VERIFY: confirm with onboarding team]", "H2: Common mistakes to avoid", product ? `H2: How ${product.name} can help` : "H2: How Premier PayFast can help", "H2: FAQs", "H2: Next steps (CTA)"];
  if (intent === "transactional")
    return [`H1: ${kw}`, "H2: Who this is for", "H2: Setup in steps", "H2: Supported platforms and payment methods [VERIFY]", "H2: Fees and settlement [VERIFY: approved pricing wording only]", "H2: Troubleshooting and support", "H2: FAQs", "H2: Start now (CTA)"];
  return [`H1: ${kw}: What to Look For`, "H2: Key criteria when choosing", "H2: Payment methods and customer experience", "H2: Integration effort and developer support", "H2: Security and compliance checklist", product ? `H2: How ${product.name} fits` : "H2: How Premier PayFast fits", "H2: FAQs", "H2: Talk to the team (CTA)"];
}

export function schemaSuggestion(type: ContentType, ctx: Pick<GenContext, "product" | "siteUrl" | "page" | "targetKeyword">): { types: string[]; jsonLd: Record<string, unknown> } {
  const url = ctx.page?.url ?? (ctx.product ? absolute(ctx.siteUrl, ctx.product.path) : "[VERIFY: final page URL]");
  const path = pathOf(url);
  if (type === "faq" || /faq/.test(path)) {
    return {
      types: ["FAQPage", "BreadcrumbList"],
      jsonLd: { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: [{ "@type": "Question", name: "[VERIFY: question as shown on page]", acceptedAnswer: { "@type": "Answer", text: "[VERIFY: answer exactly as shown on page]" } }] },
    };
  }
  if (ctx.product && (type === "product_page_recommendations" || path.includes(ctx.product.path.replace(/\//g, "")))) {
    return {
      types: ["Service", "BreadcrumbList"],
      jsonLd: {
        "@context": "https://schema.org",
        "@type": "Service",
        name: ctx.product.name,
        serviceType: ctx.product.themes[0] ?? "Payment service",
        url,
        areaServed: { "@type": "Country", name: "Pakistan" },
        provider: { "@type": "Organization", name: "Premier PayFast", url: ctx.siteUrl },
        description: "[VERIFY: one-sentence description matching the page]",
      },
    };
  }
  if (path === "/" || path === "") {
    return {
      types: ["Organization", "WebSite"],
      jsonLd: { "@context": "https://schema.org", "@type": "Organization", name: "Premier PayFast", url: ctx.siteUrl, logo: "[VERIFY: logo URL on production host]", sameAs: ["[VERIFY: official social profile URLs]"] },
    };
  }
  return {
    types: ["BlogPosting", "BreadcrumbList"],
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "BlogPosting",
      headline: ctx.targetKeyword ? titleCase(ctx.targetKeyword) : "[VERIFY: headline]",
      author: { "@type": "Organization", name: "Premier PayFast" },
      publisher: { "@type": "Organization", name: "Premier PayFast", logo: { "@type": "ImageObject", url: "[VERIFY: logo URL]" } },
      datePublished: "[VERIFY: publish date]",
      mainEntityOfPage: url,
    },
  };
}

/** Meta fields every content item carries, built from data only. */
export function baseMeta(ctx: GenContext): ContentMeta {
  const keyword = ctx.targetKeyword ?? ctx.keyword?.keyword ?? ctx.topic ?? ctx.product?.themes[0] ?? null;
  const intent = normalizeIntent(ctx.intent ?? ctx.keyword?.intent, keyword);
  const kwForText = keyword ?? "digital payments in Pakistan";
  const titles = metaTitleVariants(kwForText, ctx.product, ctx.brand);
  const descs = metaDescriptionVariants(kwForText, ctx.product, intent);
  const dataNotes: string[] = [];
  if (ctx.keyword && ctx.keyword.volume === null) dataNotes.push("Search volume unavailable (no DataForSEO/GSC data yet).");
  if (!ctx.keyword && keyword) dataNotes.push("Target keyword is not in the keyword list; no search metrics available.");
  if (ctx.page?.source === "manual_inspection") dataNotes.push("Page data comes from the manual baseline inspection, not a full crawl.");
  return {
    targetKeyword: keyword,
    searchIntent: intent,
    targetAudience: ctx.audience ?? defaultAudience(ctx.product, intent),
    pageStructure: pageStructure(ctx.type, kwForText, ctx.product, intent),
    supportingKeywords: ctx.supportingKeywords.filter((k) => k.toLowerCase() !== (keyword ?? "").toLowerCase()).slice(0, 10),
    internalLinks: suggestInternalLinks(ctx),
    cta: buildCta(ctx.product, intent),
    metaTitle: (titles.find((t) => t.withinLimit) ?? titles[0]).text,
    metaDescription: (descs.find((d) => d.withinLimit) ?? descs[0]).text,
    schemaSuggestion: schemaSuggestion(ctx.type, ctx),
    generatedBy: "rule_based",
    provider: null,
    model: null,
    url: ctx.page?.url ?? null,
    product: ctx.product?.key ?? null,
    dataNotes,
    verifyPlaceholders: 0,
  };
}

function mdList(items: string[]): string {
  return items.map((i) => `- ${i}`).join("\n");
}

function linksMd(links: InternalLink[]): string {
  return links.map((l) => `- [${l.anchor}](${l.url}) — ${l.reason}`).join("\n");
}

function metricLine(k: KeywordInfo | null): string {
  if (!k) return "Keyword metrics: unavailable (keyword not tracked).";
  const vol = k.volume === null ? "unavailable" : String(k.volume);
  const diff = k.difficulty === null ? "unavailable" : String(k.difficulty);
  const pos = k.currentPosition === null ? "not ranking / not yet checked" : String(k.currentPosition);
  return `Search volume: ${vol} · Difficulty: ${diff} · Current position: ${pos}${k.cluster ? ` · Cluster: ${k.cluster}` : ""}`;
}

// ---------------------------------------------------------------- generators

const IDEA_TEMPLATES: Record<Intent, Array<(kw: string, p: string) => { title: string; format: string }>> = {
  informational: [
    (kw) => ({ title: `What Is ${titleCase(kw)}? A Guide for Pakistani Businesses`, format: "guide" }),
    (kw) => ({ title: `${titleCase(kw)}: Step-by-Step for First-Time Merchants`, format: "how_to" }),
    (kw, p) => ({ title: `${titleCase(kw)} Explained: How ${p} Fits In`, format: "blog" }),
  ],
  commercial: [
    (kw) => ({ title: `Choosing ${titleCase(kw)}: A Checklist for Pakistani Merchants`, format: "comparison" }),
    (kw) => ({ title: `${titleCase(kw)}: Features That Matter for Your Business`, format: "blog" }),
    (kw, p) => ({ title: `How ${p} Supports ${titleCase(kw)}`, format: "landing_page_update" }),
  ],
  transactional: [
    (kw) => ({ title: `How to Set Up ${titleCase(kw)}`, format: "how_to" }),
    (kw) => ({ title: `${titleCase(kw)}: Integration Guide and FAQs`, format: "guide" }),
    (kw, p) => ({ title: `Getting Started with ${p}: ${titleCase(kw)}`, format: "how_to" }),
  ],
  navigational: [(kw) => ({ title: `${titleCase(kw)}: Where to Find Help`, format: "faq" })],
};

export function genBlogIdeas(ctx: GenContext): GeneratedContent {
  const meta = baseMeta(ctx);
  const seeds = [ctx.targetKeyword ?? ctx.keyword?.keyword, ...ctx.supportingKeywords, ...(ctx.product?.themes ?? [])].filter((s): s is string => Boolean(s));
  const uniq = [...new Set(seeds.map((s) => s.trim()))];
  const productName = ctx.product?.name ?? "Premier PayFast";
  const ideas: Array<{ title: string; targetKeyword: string; intent: Intent; format: string }> = [];
  let round = 0;
  while (ideas.length < ctx.count && round < 4) {
    for (const kw of uniq) {
      if (ideas.length >= ctx.count) break;
      const intent = inferIntent(kw);
      const tpl = IDEA_TEMPLATES[intent][round % IDEA_TEMPLATES[intent].length];
      const idea = tpl(kw, productName);
      if (!ideas.some((i) => i.title === idea.title)) ideas.push({ ...idea, targetKeyword: kw, intent });
    }
    round++;
  }
  const body = [
    `# Blog ideas${ctx.product ? ` – ${ctx.product.name}` : ""}`,
    "",
    "Generated from the keyword list and product themes. Search volumes are shown only where a data source provided them.",
    "",
    ...ideas.map((i, n) => `${n + 1}. **${i.title}** — keyword: _${i.targetKeyword}_ · intent: ${i.intent} · format: ${i.format}`),
  ].join("\n");
  return { type: "blog_ideas", title: `Blog ideas: ${ctx.product?.name ?? meta.targetKeyword ?? "Premier PayFast"}`, body, meta: { ...meta, ideas } };
}

export function genOutline(ctx: GenContext): GeneratedContent {
  const meta = baseMeta(ctx);
  const kw = meta.targetKeyword ?? "digital payments";
  const lines: string[] = [];
  for (const h of meta.pageStructure) {
    const [level, text] = h.split(/:\s(.+)/);
    const depth = level === "H1" ? "#" : level === "H2" ? "##" : "###";
    lines.push(`${depth} ${text ?? h}`);
    if (level === "H2" && /how it works|step/i.test(text ?? "")) lines.push("### Step 1 [VERIFY: confirm the real onboarding steps]", "### Step 2", "### Step 3");
    if (level === "H2" && /FAQ/i.test(text ?? "")) for (const q of ctx.questions.slice(0, 3)) lines.push(`### ${q}`);
  }
  const body = [`<!-- Target keyword: ${kw} · Intent: ${meta.searchIntent} -->`, ...lines, "", "**Supporting keywords to cover:** " + (meta.supportingKeywords.join(", ") || "none available"), "", "**Internal links:**", linksMd(meta.internalLinks)].join("\n");
  meta.verifyPlaceholders = countVerify(body);
  return { type: "outline", title: `Outline: ${titleCase(kw)}`, body, meta };
}

export function genBrief(ctx: GenContext): GeneratedContent {
  const meta = baseMeta(ctx);
  const kw = meta.targetKeyword ?? "digital payments";
  const facts = ["[VERIFY: fees, pricing or settlement times – only approved wording]", "[VERIFY: regulatory/licence wording approved by compliance]", "[VERIFY: list of supported payment methods and platforms]", ctx.product ? `[VERIFY: ${ctx.product.name} feature list from the product team]` : "[VERIFY: product feature list]"];
  const body = [
    `# Content brief: ${titleCase(kw)}`,
    "",
    "## Objective",
    `Rank for "${kw}" and convert ${meta.searchIntent === "informational" ? "researching visitors into merchant enquiries" : "evaluating merchants into sign-ups or sales conversations"}.`,
    "",
    "## Keyword & intent",
    `- Target keyword: **${kw}**`,
    `- Search intent: ${meta.searchIntent}`,
    `- ${metricLine(ctx.keyword)}`,
    `- Supporting keywords: ${meta.supportingKeywords.join(", ") || "none available yet"}`,
    "",
    "## Audience",
    meta.targetAudience,
    "",
    "## Recommended structure",
    mdList(meta.pageStructure),
    "",
    "## Internal links",
    linksMd(meta.internalLinks),
    "",
    "## Call to action",
    meta.cta,
    "",
    "## Meta",
    `- Title (${meta.metaTitle.length} chars): ${meta.metaTitle}`,
    `- Description (${meta.metaDescription.length} chars): ${meta.metaDescription}`,
    "",
    "## Schema",
    `Types: ${meta.schemaSuggestion.types.join(", ")}`,
    "",
    "## Facts the writer must verify before publishing",
    mdList(facts),
    "",
    "## Editorial rules",
    mdList(["No invented statistics, merchant counts, fees or approvals.", "Use [VERIFY: …] for anything not confirmed by the product, legal or compliance teams.", "Human approval is required before publishing."]),
    ...(meta.dataNotes.length ? ["", "## Data availability", mdList(meta.dataNotes)] : []),
  ].join("\n");
  meta.verifyPlaceholders = countVerify(body);
  return { type: "content_brief", title: `Brief: ${titleCase(kw)}`, body, meta };
}

export function genMetaTitles(ctx: GenContext): GeneratedContent {
  const meta = baseMeta(ctx);
  const kw = meta.targetKeyword ?? "digital payments";
  const variants = metaTitleVariants(kw, ctx.product, ctx.brand);
  const current = ctx.page?.title ? `Current title (${ctx.page.title.length} chars): ${ctx.page.title}` : "Current title: not available";
  const body = [`# Meta title options: ${titleCase(kw)}`, "", current, "", ...variants.map((v, i) => `${i + 1}. ${v.text} — ${v.length} chars${v.withinLimit ? "" : " (over 60, may truncate)"}`)].join("\n");
  return { type: "meta_titles", title: `Meta titles: ${titleCase(kw)}`, body, meta: { ...meta, variants } };
}

export function genMetaDescriptions(ctx: GenContext): GeneratedContent {
  const meta = baseMeta(ctx);
  const kw = meta.targetKeyword ?? "digital payments";
  const variants = metaDescriptionVariants(kw, ctx.product, meta.searchIntent);
  const current = ctx.page ? (ctx.page.metaDescription ? `Current description (${ctx.page.metaDescription.length} chars): ${ctx.page.metaDescription}` : "Current description: missing") : "Current description: not available";
  const body = [`# Meta description options: ${titleCase(kw)}`, "", current, "", ...variants.map((v, i) => `${i + 1}. ${v.text} — ${v.length} chars${v.withinLimit ? "" : " (outside 120–160)"}`)].join("\n");
  return { type: "meta_descriptions", title: `Meta descriptions: ${titleCase(kw)}`, body, meta: { ...meta, variants } };
}

export function genInternalLinks(ctx: GenContext): GeneratedContent {
  const meta = baseMeta(ctx);
  const links = suggestInternalLinks(ctx, 10);
  const target = ctx.page?.url ?? (ctx.product ? absolute(ctx.siteUrl, ctx.product.path) : null);
  const body = [
    `# Internal linking suggestions${target ? ` for ${target}` : ""}`,
    "",
    ctx.sitePages.length ? `Based on ${ctx.sitePages.length} known site pages and the target keyword.` : "No crawled pages available yet; suggestions use product and key pages only.",
    "",
    linksMd(links),
    "",
    "Also link back to this page from the product page and one related blog post using descriptive anchors (not \"click here\").",
  ].join("\n");
  return { type: "internal_links", title: `Internal links: ${meta.targetKeyword ?? target ?? "site"}`, body, meta: { ...meta, internalLinks: links } };
}

export function altFromFilename(src: string, keyword: string | null): string {
  let file = src;
  try {
    file = new URL(src, "https://x.invalid").pathname;
  } catch {
    /* keep raw */
  }
  const base = decodeURIComponent(file.split("/").pop() ?? "")
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[-_]+\d+x\d+$/i, "")
    .replace(/[-_]+(scaled|copy|final|v\d+|\d+)$/gi, "")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = /^(img|image|dsc|screenshot|photo|banner)?\s*\d*$/i.test(base) || base.length < 3 ? "" : base;
  if (!words) return keyword ? `[VERIFY: describe the image] – related to ${keyword}` : "[VERIFY: describe what the image shows]";
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`.slice(0, 120);
}

export function genImageAlt(ctx: GenContext): GeneratedContent {
  const meta = baseMeta(ctx);
  const images = ctx.page?.imagesMissingAlt ?? [];
  const rows = images.slice(0, 50).map((src) => ({ src, alt: altFromFilename(src, meta.targetKeyword) }));
  const body = rows.length
    ? [`# Alt text drafts for ${ctx.page?.url}`, "", "Drafts are derived from file names and must be checked against the actual image before use. Decorative images should use an empty alt attribute instead.", "", "| Image | Draft alt text |", "|---|---|", ...rows.map((r) => `| ${r.src} | ${r.alt} |`)].join("\n")
    : `# Alt text drafts\n\nNo images without alt text are recorded for ${ctx.page?.url ?? "this page"} in the latest crawl data.`;
  meta.verifyPlaceholders = countVerify(body);
  return { type: "image_alt_text", title: `Alt text: ${ctx.page ? pathOf(ctx.page.url) : "page"}`, body, meta: { ...meta, images: rows } };
}

export function genStructuredData(ctx: GenContext): GeneratedContent {
  const meta = baseMeta(ctx);
  const s = meta.schemaSuggestion;
  const present = ctx.page?.jsonLdTypes ?? [];
  const body = [
    `# Structured data suggestion${ctx.page ? ` for ${ctx.page.url}` : ""}`,
    "",
    `Present on page: ${present.length ? present.join(", ") : ctx.page ? "none detected" : "unknown (page not crawled)"}`,
    `Recommended: ${s.types.join(", ")}`,
    "",
    "Replace every [VERIFY] value with information that is visible on the page. Validate with Google's Rich Results Test before release.",
    "",
    "```json",
    JSON.stringify(s.jsonLd, null, 2),
    "```",
  ].join("\n");
  meta.verifyPlaceholders = countVerify(body);
  return { type: "structured_data", title: `Schema: ${ctx.page ? pathOf(ctx.page.url) : s.types[0]}`, body, meta };
}

export function genFaq(ctx: GenContext): GeneratedContent {
  const meta = baseMeta(ctx);
  const kw = meta.targetKeyword ?? ctx.product?.name ?? "Premier PayFast";
  const pname = ctx.product?.name ?? "Premier PayFast";
  const generic = [
    `What is ${pname} and who is it for?`,
    `How do I get started with ${pname}?`,
    `Which payment methods are supported?`,
    `How long does onboarding take?`,
    `Is there a developer integration guide or API?`,
    `How are payments settled to my bank account?`,
    `How is customer payment data protected?`,
    `Who do I contact for support?`,
  ];
  const qs = [...new Set([...ctx.questions, ...generic])].slice(0, Math.max(5, Math.min(ctx.count, 12)));
  const faq = qs.map((q) => ({ question: q, answer: `[VERIFY: answer from the ${pname} product/compliance team]` }));
  const jsonLd = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faq.map((f) => ({ "@type": "Question", name: f.question, acceptedAnswer: { "@type": "Answer", text: f.answer } })) };
  const body = [`# FAQ: ${titleCase(kw)}`, "", "Answers are intentionally left as placeholders: only approved facts may be published.", "", ...faq.flatMap((f) => [`### ${f.question}`, f.answer, ""]), "```json", JSON.stringify(jsonLd, null, 2), "```"].join("\n");
  meta.verifyPlaceholders = countVerify(body);
  return { type: "faq", title: `FAQ: ${titleCase(kw)}`, body, meta: { ...meta, faq, schemaSuggestion: { types: ["FAQPage"], jsonLd } } };
}

const ISSUE_TO_CONTENT_ACTION: Record<string, string> = {
  thin_content: "Expand the page with substantive sections (how it works, use cases, FAQs) aligned to the target keyword.",
  duplicate_content: "Differentiate this page's copy from the duplicate URL or consolidate with a canonical.",
  meta_description_missing: "Write a unique meta description (120–160 characters).",
  meta_description_too_long: "Shorten the meta description to 160 characters or fewer.",
  meta_description_too_short: "Expand the meta description to at least 120 characters.",
  title_too_long: "Shorten the title to about 60 characters with the keyword first.",
  title_too_short: "Expand the title to include the target keyword and brand.",
  title_default: "Replace the default site title with a page-specific title.",
  title_typo: "Fix the spelling error in the title.",
  h1_missing: "Add one descriptive H1 that includes the target keyword.",
  h1_multiple: "Keep a single H1; demote the others to H2.",
  h1_duplicate: "Give the page a unique H1.",
  heading_hierarchy_broken: "Fix heading levels so they do not skip (H2 → H3 → H4).",
  image_missing_alt: "Add descriptive alt text to content images.",
  structured_data_missing: "Add JSON-LD structured data appropriate to the page type.",
  structured_data_type_missing: "Add the missing schema type for this page.",
  legacy_brand_reference: "Replace legacy 'gopayfast' references with Premier PayFast branding.",
  spelling: "Correct spelling errors in visible copy.",
};

export function genContentRefresh(ctx: GenContext): GeneratedContent {
  const meta = baseMeta(ctx);
  const url = ctx.page?.url ?? (ctx.product ? absolute(ctx.siteUrl, ctx.product.path) : null);
  const pageIssues = ctx.issues.filter((i) => !url || i.url === url);
  const actions = pageIssues.filter((i) => ISSUE_TO_CONTENT_ACTION[i.type]).map((i) => ({ issueId: i.id, issueType: i.type, severity: i.severity, action: ISSUE_TO_CONTENT_ACTION[i.type], basis: "verified" as const }));
  if (ctx.page?.wordCount !== null && ctx.page?.wordCount !== undefined && ctx.page.wordCount < 300 && !actions.some((a) => a.issueType === "thin_content")) {
    actions.push({ issueId: 0, issueType: "word_count", severity: "low", action: `Page has ${ctx.page.wordCount} words; expand coverage of "${meta.targetKeyword ?? "the topic"}".`, basis: "verified" });
  }
  const missingKw = meta.supportingKeywords.filter((k) => ctx.page?.title && !ctx.page.title.toLowerCase().includes(k.toLowerCase())).slice(0, 5);
  const body = [
    `# Content refresh plan${url ? `: ${url}` : ""}`,
    "",
    ctx.page ? `Current: title "${ctx.page.title ?? "n/a"}" · words: ${ctx.page.wordCount ?? "unknown"} · H1: ${ctx.page.h1.join(" / ") || "n/a"}` : "Current page data: not available (page not crawled).",
    "",
    "## Fixes from the technical audit (verified)",
    actions.length ? actions.map((a) => `- [${a.severity}] ${a.action}${a.issueId ? ` (issue #${a.issueId})` : ""}`).join("\n") : "- No open content-related audit issues recorded for this URL.",
    "",
    "## Content improvements",
    mdList([
      `Align the H1 and intro with the target keyword "${meta.targetKeyword ?? "n/a"}" (${meta.searchIntent} intent).`,
      `Cover supporting topics: ${missingKw.join(", ") || meta.supportingKeywords.slice(0, 5).join(", ") || "add once keyword research is available"}.`,
      "Add an FAQ section that answers common merchant questions [VERIFY answers].",
      "Add internal links listed below and a clear CTA.",
      "Update any outdated brand references, dates and screenshots.",
    ]),
    "",
    "## Suggested meta",
    `- Title: ${meta.metaTitle}`,
    `- Description: ${meta.metaDescription}`,
    "",
    "## Internal links",
    linksMd(meta.internalLinks),
  ].join("\n");
  meta.verifyPlaceholders = countVerify(body);
  return { type: "content_refresh", title: `Refresh: ${url ? pathOf(url) : meta.targetKeyword ?? "page"}`, body, meta: { ...meta, actions } };
}

export function genProductPage(ctx: GenContext): GeneratedContent {
  const refresh = genContentRefresh(ctx);
  const meta = refresh.meta;
  const p = ctx.product;
  const kwList = [ctx.targetKeyword, ...ctx.supportingKeywords].filter(Boolean) as string[];
  const recs = [
    `Make the page answer "${kwList[0] ?? p?.themes[0] ?? "what is it"}" in the first 100 words.`,
    "Add a 'How it works' section with 3–5 numbered steps.",
    "Add a features grid with short, verifiable statements (no unapproved numbers).",
    "Add a product FAQ block with FAQPage schema.",
    `Add ${meta.schemaSuggestion.types.join(" + ")} structured data.`,
    "Link to developer docs, the sign-up page and related products.",
    "Use one primary CTA above the fold and repeat it at the end.",
  ];
  const body = [
    `# Product page recommendations: ${p?.name ?? meta.targetKeyword ?? "product"}`,
    "",
    `Target keywords: ${kwList.slice(0, 6).join(", ") || "not mapped yet"}`,
    "",
    "## Recommended page structure",
    mdList(meta.pageStructure),
    "",
    "## Recommendations",
    mdList(recs),
    "",
    refresh.body.split("\n").slice(4).join("\n"),
  ].join("\n");
  meta.verifyPlaceholders = countVerify(body);
  return { type: "product_page_recommendations", title: `Product page: ${p?.name ?? meta.targetKeyword ?? "product"}`, body, meta: { ...meta, recommendations: recs } };
}

/** Runs the rule-based generator for a type. Returns null for AI-only types. */
export function generateRuleBased(ctx: GenContext): GeneratedContent | null {
  switch (ctx.type) {
    case "blog_ideas":
      return genBlogIdeas(ctx);
    case "content_brief":
      return genBrief(ctx);
    case "outline":
      return genOutline(ctx);
    case "meta_titles":
      return genMetaTitles(ctx);
    case "meta_descriptions":
      return genMetaDescriptions(ctx);
    case "product_page_recommendations":
      return genProductPage(ctx);
    case "faq":
      return genFaq(ctx);
    case "internal_links":
      return genInternalLinks(ctx);
    case "image_alt_text":
      return genImageAlt(ctx);
    case "content_refresh":
      return genContentRefresh(ctx);
    case "structured_data":
      return genStructuredData(ctx);
    case "article_draft":
      return null;
  }
}

// ---------------------------------------------------------------- AI prompting

const TYPE_INSTRUCTIONS: Record<ContentType, string> = {
  blog_ideas: "Propose blog post ideas. body: a numbered markdown list. meta.ideas: [{title, targetKeyword, intent, format}].",
  content_brief: "Write a complete writer brief in markdown (objective, keyword & intent, audience, structure, internal links, CTA, meta, schema, facts to verify).",
  outline: "Write a detailed H1/H2/H3 outline in markdown with one-line notes under each heading.",
  article_draft: "Write a first-draft article in markdown (900–1400 words) following the page structure. Use [VERIFY: ...] for every fact not present in the context.",
  meta_titles: "Write 5 title tag options of at most 60 characters. meta.variants: [{text, length}].",
  meta_descriptions: "Write 3 meta descriptions of 120–160 characters. meta.variants: [{text, length}].",
  product_page_recommendations: "Write prioritised recommendations to improve the product page, grounded in the issues and page data provided.",
  faq: "Write FAQ questions with concise answers. Answers may only use facts in the context; otherwise use [VERIFY: ...]. meta.faq: [{question, answer}].",
  internal_links: "Suggest internal links (only URLs from sitePages or product paths in the context). meta.internalLinks: [{url, anchor, reason}].",
  image_alt_text: "Write alt text for each image URL listed in page.imagesMissingAlt. meta.images: [{src, alt}].",
  content_refresh: "Write a content refresh plan grounded in the issues and page data provided.",
  structured_data: "Recommend JSON-LD for the page; include the JSON in a fenced block with [VERIFY] placeholders for unknown values.",
};

export function buildAiPrompt(ctx: GenContext, draft: GeneratedContent | null, meta: ContentMeta): { system: string; prompt: string } {
  const system = [
    "You are a senior SEO content strategist for a Pakistani fintech website.",
    "Return JSON only: {\"title\": string, \"body\": string (markdown), \"meta\": object}.",
    "meta must include: targetKeyword, searchIntent, targetAudience, pageStructure (string[]), supportingKeywords (string[]), internalLinks ([{url, anchor, reason}]), cta, metaTitle (<=60 chars), metaDescription (120-160 chars).",
    "Never invent search volumes, rankings, fees, approvals, licences, merchant counts or statistics. Use [VERIFY: ...] placeholders.",
  ].join("\n");
  const context = {
    brand: ctx.brand,
    site: ctx.siteUrl,
    task: ctx.type,
    targetKeyword: meta.targetKeyword,
    searchIntent: meta.searchIntent,
    audience: meta.targetAudience,
    product: ctx.product ? { name: ctx.product.name, path: ctx.product.path, themes: ctx.product.themes } : null,
    keywordMetrics: ctx.keyword ? { volume: ctx.keyword.volume ?? "unavailable", difficulty: ctx.keyword.difficulty ?? "unavailable", position: ctx.keyword.currentPosition ?? "unavailable" } : "unavailable",
    supportingKeywords: meta.supportingKeywords,
    page: ctx.page,
    openIssues: ctx.issues.slice(0, 20).map((i) => ({ id: i.id, type: i.type, severity: i.severity, url: i.url, title: i.title })),
    sitePages: ctx.sitePages.slice(0, 60),
    questions: ctx.questions,
    topic: ctx.topic,
    count: ctx.count,
    ruleBasedDraft: draft ? { title: draft.title, body: draft.body.slice(0, 4000) } : null,
    defaults: { pageStructure: meta.pageStructure, internalLinks: meta.internalLinks, cta: meta.cta, metaTitle: meta.metaTitle, metaDescription: meta.metaDescription },
  };
  const prompt = `${TYPE_INSTRUCTIONS[ctx.type]}\n\nContext (JSON):\n${JSON.stringify(context, null, 2)}`;
  return { system, prompt };
}

/** Merges AI output over the rule-based meta so every field is always present. */
export function mergeAiOutput(type: ContentType, base: ContentMeta, ai: { title?: unknown; body?: unknown; meta?: unknown }, provider: string, model: string): GeneratedContent | null {
  const title = typeof ai.title === "string" && ai.title.trim() ? ai.title.trim().slice(0, 300) : null;
  const body = typeof ai.body === "string" && ai.body.trim() ? ai.body : null;
  if (!title || !body) return null;
  const m = (ai.meta && typeof ai.meta === "object" ? ai.meta : {}) as Record<string, unknown>;
  const strArr = (v: unknown, d: string[]) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 20) : d);
  const links = Array.isArray(m.internalLinks)
    ? (m.internalLinks as Array<Record<string, unknown>>).filter((l) => typeof l?.url === "string").map((l) => ({ url: String(l.url), anchor: String(l.anchor ?? ""), reason: String(l.reason ?? "") }))
    : base.internalLinks;
  const meta: ContentMeta = {
    ...base,
    ...m,
    targetKeyword: typeof m.targetKeyword === "string" ? m.targetKeyword : base.targetKeyword,
    searchIntent: (INTENTS as readonly string[]).includes(String(m.searchIntent)) ? (m.searchIntent as Intent) : base.searchIntent,
    targetAudience: typeof m.targetAudience === "string" ? m.targetAudience : base.targetAudience,
    pageStructure: strArr(m.pageStructure, base.pageStructure),
    supportingKeywords: strArr(m.supportingKeywords, base.supportingKeywords),
    internalLinks: links.length ? links : base.internalLinks,
    cta: typeof m.cta === "string" ? m.cta : base.cta,
    metaTitle: typeof m.metaTitle === "string" ? m.metaTitle : base.metaTitle,
    metaDescription: typeof m.metaDescription === "string" ? m.metaDescription : base.metaDescription,
    schemaSuggestion: base.schemaSuggestion,
    generatedBy: "ai",
    provider,
    model,
    dataNotes: [...base.dataNotes, "AI-generated draft: every factual claim must be verified before approval."],
    verifyPlaceholders: countVerify(body),
  };
  return { type, title, body, meta };
}
