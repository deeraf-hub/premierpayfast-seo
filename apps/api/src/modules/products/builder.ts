/**
 * Deterministic (rule-based) product SEO strategy builder and claim guard.
 * Pure functions, unit-tested. Any product fact not found in verified content
 * is emitted with a [VERIFY] marker; nothing about licences, certifications,
 * fees, volumes or merchant counts is ever asserted.
 */

export interface ProductDef {
  key: string;
  name: string;
  path: string;
  themes: string[];
}

export interface StrategyKeyword {
  keyword: string;
  volume: number | null;
  difficulty: number | null;
  intent: string | null;
  opportunityScore: number | null;
  currentPosition: number | null;
  businessRelevance: number | null;
}

export interface PageFacts {
  url: string;
  title: string | null;
  metaDescription: string | null;
  h1: string[];
  h2: string[];
  source: "crawl" | "baseline" | "none";
  crawledAt: string | null;
}

export interface LinkCandidate {
  url: string;
  title: string | null;
  verified: boolean;
}

export interface StrategyInput {
  product: ProductDef;
  baseUrl: string;
  brand: string;
  keywords: StrategyKeyword[];
  pageFacts: PageFacts | null;
  verifiedContent: string;
  linkCandidates: LinkCandidate[];
}

const PRODUCT_COPY: Record<string, { h1: string; descriptor: string; sections: string[]; faqs: string[]; blogTopics: string[]; ctas: Array<{ label: string; path: string; purpose: string }>; serviceType: string }> = {
  onecheckout: {
    h1: "OneCheckout: Online Payment Gateway for Businesses in Pakistan",
    descriptor: "an online payment gateway for websites, apps and e-commerce stores",
    serviceType: "Online payment gateway",
    sections: ["What OneCheckout is and who it is for", "Accepted payment methods", "Integrations: Shopify, WooCommerce and custom API", "How checkout works for your customers", "Security and compliance", "Settlement and reporting", "How to get started", "FAQs"],
    faqs: [
      "Which payment methods can customers use with OneCheckout?",
      "Does OneCheckout integrate with Shopify and WooCommerce?",
      "Is there an API for custom websites and mobile apps?",
      "How long does merchant onboarding take?",
      "How are payments settled to my bank account?",
      "What documents are required to sign up?",
    ],
    blogTopics: ["How to choose a payment gateway in Pakistan: a checklist for online stores", "Shopify payments in Pakistan: integration guide", "WooCommerce payment gateway setup for Pakistani merchants", "Reducing checkout drop-off for Pakistani e-commerce", "Payment gateway API integration: a developer walkthrough"],
    ctas: [
      { label: "Become a merchant", path: "/signup/", purpose: "Primary conversion (merchant lead)" },
      { label: "Talk to sales", path: "/contact-us/", purpose: "Lead for larger merchants" },
      { label: "View developer docs", path: "/developers/", purpose: "Integration intent" },
    ],
  },
  paypos: {
    h1: "PayPOS: POS Machines and Card Payment Solutions for Pakistani Retailers",
    descriptor: "POS and in-store card acceptance for retailers",
    serviceType: "Point-of-sale card acceptance",
    sections: ["What PayPOS offers retailers", "Supported cards and payment types", "Device options", "Who PayPOS is for (retail, restaurants, pharmacies)", "Setup and support", "Settlement and reporting", "How to apply", "FAQs"],
    faqs: ["How can my shop get a POS machine?", "Which cards does PayPOS accept?", "Does PayPOS support contactless (tap) payments?", "What are the requirements to apply?", "How does settlement work?", "What support is available if a terminal stops working?"],
    blogTopics: ["POS machines in Pakistan: what retailers should compare", "Card acceptance for small shops: a getting-started guide", "Contactless payments at the counter explained", "Reconciling card sales: tips for retailers"],
    ctas: [
      { label: "Request a POS machine", path: "/signup/", purpose: "Primary conversion (merchant lead)" },
      { label: "Talk to sales", path: "/contact-us/", purpose: "Lead" },
    ],
  },
  paylink: {
    h1: "PayLink: Collect Payments in Pakistan with a Payment Link",
    descriptor: "payment links for collecting payments remotely, including over WhatsApp and social media",
    serviceType: "Payment link service",
    sections: ["What a payment link is", "Who PayLink is for (businesses without a website, social sellers, service providers)", "How to create and share a link", "How customers pay", "Tracking payments", "How to get started", "FAQs"],
    faqs: ["Do I need a website to use PayLink?", "Can I send a payment link on WhatsApp?", "How do customers pay through a link?", "How do I know when a link has been paid?", "Which payment methods are supported?", "How do I sign up?"],
    blogTopics: ["How to collect payments on WhatsApp in Pakistan", "Payment links vs. bank transfers for small businesses", "Selling on Instagram and Facebook: getting paid safely", "Invoicing freelance clients with payment links"],
    ctas: [
      { label: "Start collecting with PayLink", path: "/signup/", purpose: "Primary conversion (merchant lead)" },
      { label: "Talk to sales", path: "/contact-us/", purpose: "Lead" },
    ],
  },
  "1bill": {
    h1: "1Bill: Online Billing and Payment Collection for Pakistani Businesses",
    descriptor: "bill and invoice payment collection, including recurring payments",
    serviceType: "Bill payment and collection service",
    sections: ["What 1Bill does", "Who uses 1Bill (billers, schools, utilities, subscriptions)", "How customers pay their bills", "Recurring and invoice collection", "Reconciliation and reporting", "Integration options", "How to get started", "FAQs"],
    faqs: ["How can customers pay bills through 1Bill?", "Can 1Bill collect recurring payments?", "Which organisations can use 1Bill?", "How is reconciliation handled?", "How long does integration take?", "How do I get started?"],
    blogTopics: ["Digitising fee and bill collection in Pakistan", "Recurring payments for subscription businesses in Pakistan", "Reducing late payments with online billing", "Reconciling bill payments automatically"],
    ctas: [
      { label: "Get started with 1Bill", path: "/signup/", purpose: "Primary conversion (merchant lead)" },
      { label: "Talk to sales", path: "/contact-us/", purpose: "Lead" },
    ],
  },
  raastpay: {
    h1: "RaastPay: Accept Raast Payments as a Merchant in Pakistan",
    descriptor: "Raast-based merchant payments, including QR and account-to-account transfers",
    serviceType: "Raast merchant payment service",
    sections: ["What Raast is", "How RaastPay works for merchants", "QR and account-to-account payments", "Who RaastPay is for", "Settlement", "How to get started", "FAQs"],
    faqs: ["What is Raast?", "How do merchants accept Raast payments?", "Can customers pay by scanning a QR code?", "How quickly are Raast payments received?", "Which banks support Raast payments?", "How do I sign up for RaastPay?"],
    blogTopics: ["What is Raast? A guide for Pakistani merchants", "Raast QR payments explained", "Raast vs. card payments: what merchants should know", "Account-to-account payments for small businesses"],
    ctas: [
      { label: "Start accepting Raast payments", path: "/signup/", purpose: "Primary conversion (merchant lead)" },
      { label: "Talk to sales", path: "/contact-us/", purpose: "Lead" },
    ],
  },
};

/** Patterns for claims that must never appear unverified in financial copy. */
export const CLAIM_PATTERNS: Array<{ key: string; pattern: RegExp }> = [
  { key: "licence/regulator", pattern: /\b(licen[cs]ed|licen[cs]e|regulated|authori[sz]ed by|approved by|state bank|\bsbp\b)/i },
  { key: "certification", pattern: /\b(pci[- ]?dss|iso ?\d{4,5}|certified|certification|compliant)\b/i },
  { key: "pricing/fees", pattern: /(\b(fee|fees|pricing|price|charges?|commission|mdr|free)\b|\brs\.?\s?\d|\bpkr\s?\d|\d+(\.\d+)?\s?%)/i },
  { key: "volumes/counts", pattern: /\b\d[\d,.]*\s?(\+|k|m|million|billion|thousand)?\s?(merchants|businesses|customers|transactions|users|banks|partners)\b/i },
  { key: "speed/guarantee", pattern: /\b(instant|guaranteed?|same[- ]day|real[- ]time settlement|24\/7|100%|best|leading|largest|fastest|no\.? ?1|number one)\b/i },
];

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9%.]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Splits text into sentences (simple heuristic). */
export function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
}

/**
 * Flags sentences containing claim-like statements that are not supported by the
 * verified text. A claim counts as supported when the verified text contains the
 * same sentence or all of its significant words.
 */
export function flagUnverifiedClaims(text: string, verifiedText: string): { text: string; flagged: Array<{ sentence: string; types: string[] }> } {
  if (!text) return { text, flagged: [] };
  const vNorm = norm(verifiedText);
  const vWords = new Set(vNorm.split(" "));
  const flagged: Array<{ sentence: string; types: string[] }> = [];
  const out = sentences(text).map((s) => {
    if (/\[VERIFY/i.test(s)) return s;
    const types = CLAIM_PATTERNS.filter((p) => p.pattern.test(s)).map((p) => p.key);
    if (!types.length) return s;
    const sn = norm(s);
    const significant = sn.split(" ").filter((w) => w.length > 3 || /\d/.test(w));
    const supported = !!vNorm && (vNorm.includes(sn) || (significant.length > 0 && significant.every((w) => vWords.has(w))));
    if (supported) return s;
    flagged.push({ sentence: s, types });
    return `${s} [VERIFY: ${types.join(", ")} not found in verified page content]`;
  });
  return { text: out.join(" "), flagged };
}

/** Extracts claim-like sentences from verified content so reviewers can see what is supported. */
export function extractVerifiedClaims(verifiedText: string, source: string, at: string): Array<{ text: string; types: string[]; source: string; verifiedAt: string }> {
  return sentences(verifiedText)
    .map((s) => ({ text: s, types: CLAIM_PATTERNS.filter((p) => p.pattern.test(s)).map((p) => p.key) }))
    .filter((c) => c.types.length)
    .slice(0, 50)
    .map((c) => ({ ...c, source, verifiedAt: at }));
}

function titleCase(s: string): string {
  const small = new Set(["a", "an", "and", "as", "at", "for", "in", "of", "on", "or", "the", "to", "with"]);
  return s
    .split(/\s+/)
    .map((w, i) => {
      if (/^(api|pos|qr|sdk|pk)$/i.test(w)) return w.toUpperCase();
      if (/[A-Z]/.test(w.slice(1))) return w; // keep brand casing (WooCommerce, PayPOS)
      if (i > 0 && small.has(w.toLowerCase())) return w.toLowerCase();
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

function rankKeywords(list: StrategyKeyword[]): StrategyKeyword[] {
  return [...list].sort((a, b) => {
    const s = (b.opportunityScore ?? -1) - (a.opportunityScore ?? -1);
    if (s) return s;
    const r = (b.businessRelevance ?? 0) - (a.businessRelevance ?? 0);
    if (r) return r;
    return (b.volume ?? -1) - (a.volume ?? -1);
  });
}

export function buildMetaTitle(product: ProductDef, primary: string | null, brand: string): string {
  const pk = primary ? titleCase(primary) : null;
  const candidates = [
    pk ? `${product.name}: ${pk} | ${brand}` : null,
    pk ? `${pk} | ${product.name} by ${brand}` : null,
    pk ? `${product.name}: ${pk}` : null,
    `${product.name} | ${titleCase(product.themes[0] ?? "Payments")} | ${brand}`,
    `${product.name} | ${brand}`,
  ].filter((c): c is string => !!c);
  return candidates.find((c) => c.length <= 60) ?? candidates[candidates.length - 1].slice(0, 60);
}

export function buildMetaDescription(product: ProductDef, descriptor: string, primary: string | null, brand: string): string {
  const base = `${product.name} by ${brand} provides ${descriptor} in Pakistan.`;
  const extras = [
    primary ? ` Learn how it supports ${primary.toLowerCase()} needs.` : "",
    " See features, integration steps and how to get started.",
    " Contact our team today.",
  ];
  let out = base;
  for (const e of extras) {
    if ((out + e).length <= 155) out += e;
  }
  if (out.length > 155) out = out.slice(0, 152).replace(/\s+\S*$/, "") + "...";
  if (out.length < 120) out = (out + " Get started with Premier PayFast.").slice(0, 155);
  return out;
}

export function buildStrategy(input: StrategyInput, now = new Date().toISOString()) {
  const copy = PRODUCT_COPY[input.product.key] ?? {
    h1: `${input.product.name} | ${input.brand}`,
    descriptor: input.product.themes.join(", "),
    sections: ["Overview", "Features", "How it works", "Who it is for", "Get started", "FAQs"],
    faqs: [`What is ${input.product.name}?`, `How do I get started with ${input.product.name}?`],
    blogTopics: input.product.themes.map((t) => `${titleCase(t)} in Pakistan: a guide`),
    ctas: [{ label: "Become a merchant", path: "/signup/", purpose: "Primary conversion" }],
    serviceType: input.product.themes[0] ?? "Payment service",
  };
  const ranked = rankKeywords(input.keywords);
  const primary = ranked[0] ?? null;
  const secondary = ranked.slice(1, 6);
  const longTail = ranked.filter((k) => k.keyword.trim().split(/\s+/).length >= 4 && k !== primary && !secondary.includes(k)).slice(0, 10);
  const kwOut = (k: StrategyKeyword) => ({
    keyword: k.keyword,
    volume: k.volume,
    volumeLabel: k.volume === null ? "unavailable" : `${k.volume}/month (PK)`,
    difficulty: k.difficulty,
    intent: k.intent,
    opportunityScore: k.opportunityScore,
    currentPosition: k.currentPosition,
  });
  const pageUrl = `${input.baseUrl.replace(/\/$/, "")}${input.product.path}`;
  const verifiedText = [input.verifiedContent, input.pageFacts?.title, input.pageFacts?.metaDescription, ...(input.pageFacts?.h1 ?? []), ...(input.pageFacts?.h2 ?? [])].filter(Boolean).join(". ");
  const vSentences = sentences(input.verifiedContent);

  const faqs = copy.faqs.map((q) => {
    const terms = norm(q)
      .split(" ")
      .filter((w) => w.length > 4 && !["which", "there", "customers", "through", "about"].includes(w));
    const hit = vSentences.find((s) => {
      const n = norm(s);
      return terms.filter((t) => n.includes(t)).length >= Math.min(2, terms.length);
    });
    return hit
      ? { question: q, answerDraft: hit, answerSource: "verified_content", note: "Draft taken from verified page content; review wording before publishing." }
      : { question: q, answerDraft: `[VERIFY: answer to be supplied by the ${input.product.name} product team]`, answerSource: "placeholder", note: "No verified content found for this question." };
  });

  const internalLinks = input.linkCandidates
    .filter((l) => !l.url.replace(/\/$/, "").endsWith(input.product.path.replace(/\/$/, "")))
    .slice(0, 12)
    .map((l, i) => ({
      fromUrl: l.url,
      fromTitle: l.title,
      toUrl: pageUrl,
      suggestedAnchor: (secondary[i % Math.max(secondary.length, 1)] ?? primary)?.keyword ?? input.product.name,
      pageVerified: l.verified,
      note: l.verified ? "Source page seen in a crawl or the baseline inspection." : "From the project's key page list; confirm the page exists before adding the link.",
    }));

  const ctas = copy.ctas.map((c) => ({ ...c, url: `${input.baseUrl.replace(/\/$/, "")}${c.path}` }));
  const structuredData = [
    {
      "@context": "https://schema.org",
      "@type": "Service",
      name: input.product.name,
      serviceType: copy.serviceType,
      description: `[VERIFY: one-sentence description of ${input.product.name} approved by the product team]`,
      provider: { "@type": "Organization", name: input.brand, url: input.baseUrl, logo: "[VERIFY: absolute logo URL]" },
      areaServed: { "@type": "Country", name: "Pakistan" },
      url: pageUrl,
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.question, acceptedAnswer: { "@type": "Answer", text: f.answerSource === "verified_content" ? f.answerDraft : "[VERIFY: approved answer]" } })),
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: input.baseUrl },
        { "@type": "ListItem", position: 2, name: input.product.name, item: pageUrl },
      ],
    },
  ];

  const metaTitle = buildMetaTitle(input.product, primary?.keyword ?? null, input.brand);
  const metaDescription = buildMetaDescription(input.product, copy.descriptor, primary?.keyword ?? null, input.brand);
  const dataGaps: string[] = [];
  if (!input.keywords.length) dataGaps.push("No keywords are assigned to this product yet; add or cluster keywords first.");
  const noVol = input.keywords.filter((k) => k.volume === null).length;
  if (noVol) dataGaps.push(`${noVol} of ${input.keywords.length} product keywords have no search volume (connect DataForSEO).`);
  if (!input.verifiedContent.trim()) dataGaps.push("No verified page copy supplied; product facts remain [VERIFY] placeholders. Paste the live page text to ground the strategy.");
  if (!input.pageFacts || input.pageFacts.source === "none") dataGaps.push("The product page has not been crawled (crawler blocked by Cloudflare); current title/H1 could not be compared.");

  return {
    version: 1,
    generatedAt: now,
    pageUrl,
    keywords: { primary: primary ? kwOut(primary) : null, secondary: secondary.map(kwOut), longTail: longTail.map(kwOut) },
    onPage: {
      metaTitle,
      metaTitleLength: metaTitle.length,
      metaDescription,
      metaDescriptionLength: metaDescription.length,
      h1: copy.h1,
      current: input.pageFacts ? { title: input.pageFacts.title, metaDescription: input.pageFacts.metaDescription, h1: input.pageFacts.h1, source: input.pageFacts.source, crawledAt: input.pageFacts.crawledAt } : null,
    },
    contentStructure: copy.sections.map((s, i) => ({ order: i + 1, heading: i === 0 ? s : s, level: "H2", guidance: i === 0 ? `Open with ${primary ? `"${primary.keyword}"` : "the primary keyword"} in the first 100 words and state who the product is for.` : null })),
    faqs,
    internalLinks,
    structuredData,
    ctas,
    supportingBlogTopics: copy.blogTopics.map((t) => ({ title: t, targetKeyword: longTail.find((k) => norm(t).includes(norm(k.keyword).split(" ")[0]))?.keyword ?? null })),
    claimPolicy: "Licences, certifications, fees, settlement times, transaction volumes and merchant counts must come from verified page content or the product team. Anything else carries a [VERIFY] marker.",
    verifiedTextLength: verifiedText.length,
    dataGaps,
  };
}

export type Strategy = ReturnType<typeof buildStrategy>;

/** Enforces meta length limits on AI output, falling back to the rule-based value. */
export function enforceMetaLimits(ai: { metaTitle?: unknown; metaDescription?: unknown }, fallback: { metaTitle: string; metaDescription: string }) {
  const notes: string[] = [];
  let metaTitle = typeof ai.metaTitle === "string" ? ai.metaTitle.trim() : "";
  let metaDescription = typeof ai.metaDescription === "string" ? ai.metaDescription.trim() : "";
  if (!metaTitle || metaTitle.length > 60) {
    if (metaTitle) notes.push(`AI meta title was ${metaTitle.length} characters (> 60); rule-based title used.`);
    metaTitle = fallback.metaTitle;
  }
  if (!metaDescription || metaDescription.length < 120 || metaDescription.length > 155) {
    if (metaDescription) notes.push(`AI meta description was ${metaDescription.length} characters (outside 120-155); rule-based description used.`);
    metaDescription = fallback.metaDescription;
  }
  return { metaTitle, metaDescription, notes };
}
