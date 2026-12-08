/**
 * Pure helpers for the Backlink Monitor: snapshot diffing, anchor
 * classification and data-derived review flags. Nothing here invents a score:
 * every flag is a rule applied to data returned by the backlink provider.
 */

export interface LinkKeyed {
  source_url: string;
  target_url: string;
}

export const linkKey = (l: LinkKeyed) => `${l.source_url}\u0000${l.target_url}`;

export interface DiffInput<T extends LinkKeyed> {
  /** Links known as active (or broken) before this sync. */
  previous: T[];
  /** Links returned by the provider in this sync, with the provider's lost flag. */
  current: Array<T & { is_lost?: boolean }>;
  /** True when the provider returned the complete list (not truncated by the limit). */
  complete: boolean;
}

export interface DiffResult<T extends LinkKeyed> {
  newLinks: T[];
  lostLinks: T[];
  unchanged: number;
}

/**
 * New = live in this sync and not previously known.
 * Lost = flagged lost by the provider, or previously known and absent from a
 * complete (untruncated) result. Absence from a truncated list is not treated
 * as a loss, because it may only mean the link fell outside the limit.
 */
export function diffBacklinks<T extends LinkKeyed>(input: DiffInput<T>): DiffResult<T> {
  const prev = new Map(input.previous.map((l) => [linkKey(l), l]));
  const live = input.current.filter((l) => !l.is_lost);
  const liveKeys = new Set(live.map(linkKey));
  const newLinks = live.filter((l) => !prev.has(linkKey(l)));
  const lostMap = new Map<string, T>();
  for (const l of input.current) {
    if (l.is_lost && prev.has(linkKey(l))) lostMap.set(linkKey(l), l);
  }
  if (input.complete) {
    for (const [k, l] of prev) if (!liveKeys.has(k) && !lostMap.has(k)) lostMap.set(k, l);
  }
  const unchanged = live.length - newLinks.length;
  return { newLinks, lostLinks: Array.from(lostMap.values()), unchanged };
}

export function growth(current: number | null | undefined, previous: number | null | undefined) {
  if (current === null || current === undefined) return { delta: null, pct: null };
  if (previous === null || previous === undefined) return { delta: null, pct: null };
  const delta = current - previous;
  return { delta, pct: previous ? Math.round((delta / previous) * 1000) / 10 : null };
}

export type AnchorClass = "branded" | "url" | "generic" | "keyword" | "empty" | "other";

const GENERIC = new Set([
  "click here", "here", "website", "this website", "visit", "visit website", "read more", "more", "link", "this", "learn more",
  "source", "homepage", "home", "official website", "site", "this link", "view", "details", "go", "continue",
]);

export function classifyAnchor(anchor: string | null | undefined, brandTerms: string[], keywords: string[] = []): AnchorClass {
  const a = (anchor ?? "").trim().toLowerCase();
  if (!a) return "empty";
  if (/^(https?:\/\/|www\.)/.test(a) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/.test(a)) return "url";
  if (brandTerms.some((b) => b && a.includes(b.toLowerCase()))) return "branded";
  if (GENERIC.has(a)) return "generic";
  if (keywords.some((k) => k && a.includes(k.toLowerCase()))) return "keyword";
  return "other";
}

/** Terms that commonly appear on spam / link-scheme pages. Used only to flag links for manual review. */
const SPAM_TERMS = [
  "casino", "betting", "bet365", "slot", "poker", "gambling", "viagra", "cialis", "porn", "xxx", "escort", "replica",
  "payday loan", "cheap backlinks", "buy backlinks", "seo links", "essay writing", "crack", "keygen", "torrent",
];

const LOW_TRUST_TLDS = [".xyz", ".top", ".click", ".loan", ".work", ".buzz", ".gq", ".tk", ".ml", ".cf", ".ga"];

export interface SignalLink {
  id?: number;
  source_url: string;
  source_domain: string;
  anchor: string | null;
  domain_rank: number | null;
  is_dofollow: number | boolean;
  status: string;
}

export interface LinkSignal {
  rule: string;
  label: string;
  description: string;
  count: number;
  examples: Array<{ sourceUrl: string; sourceDomain: string; anchor: string | null; domainRank: number | null }>;
}

/**
 * Rule-based review flags derived from the stored backlink data. These are
 * prompts for a human to look at the links, not a toxicity score; the
 * provider's own spam metrics are not available through this integration.
 */
export function backlinkSignals(links: SignalLink[], opts: { sitewideThreshold?: number } = {}): LinkSignal[] {
  const active = links.filter((l) => l.status !== "lost");
  const ex = (ls: SignalLink[]) => ls.slice(0, 10).map((l) => ({ sourceUrl: l.source_url, sourceDomain: l.source_domain, anchor: l.anchor, domainRank: l.domain_rank }));
  const signals: LinkSignal[] = [];

  const spam = active.filter((l) => {
    const hay = `${l.anchor ?? ""} ${l.source_url}`.toLowerCase();
    return SPAM_TERMS.some((t) => hay.includes(t));
  });
  signals.push({
    rule: "spam_terms",
    label: "Spam-associated terms in anchor or source URL",
    description: "The anchor text or linking URL contains terms often found on spam or link-scheme pages. Review the page; disavow only if it is clearly manipulative.",
    count: spam.length,
    examples: ex(spam),
  });

  const tld = active.filter((l) => LOW_TRUST_TLDS.some((t) => l.source_domain.toLowerCase().endsWith(t)));
  signals.push({
    rule: "low_trust_tld",
    label: "Linking domain on a TLD frequently used for spam",
    description: "The linking domain uses a top-level domain with a high share of spam registrations. Many such sites are legitimate; review before acting.",
    count: tld.length,
    examples: ex(tld),
  });

  const zeroRank = active.filter((l) => l.domain_rank !== null && l.domain_rank !== undefined && Number(l.domain_rank) === 0);
  signals.push({
    rule: "zero_domain_rank",
    label: "Linking domain has a provider rank of 0",
    description: "The backlink provider reports a rank of 0 for the linking domain, meaning it has almost no links of its own.",
    count: zeroRank.length,
    examples: ex(zeroRank),
  });

  const byDomain = new Map<string, SignalLink[]>();
  for (const l of active) byDomain.set(l.source_domain, [...(byDomain.get(l.source_domain) ?? []), l]);
  const threshold = opts.sitewideThreshold ?? 50;
  const sitewide = Array.from(byDomain.entries()).filter(([, ls]) => ls.length >= threshold);
  signals.push({
    rule: "sitewide",
    label: `Single domain with ${threshold}+ links (sitewide/footer links)`,
    description: "Large numbers of links from one domain usually come from footers, sidebars or templates. Fine for partners; check they are nofollow if paid or sponsored.",
    count: sitewide.length,
    examples: sitewide.slice(0, 10).map(([d, ls]) => ({ sourceUrl: ls[0].source_url, sourceDomain: d, anchor: `${ls.length} links`, domainRank: ls[0].domain_rank })),
  });

  return signals;
}

// ------------------------------------------------------------------ opportunity policy
export const OPPORTUNITY_TYPES = [
  "industry_association",
  "chamber_of_commerce",
  "partner_directory",
  "integration_directory",
  "fintech_publication",
  "pr_coverage",
  "banking_partner",
  "resource_page",
  "unlinked_mention",
  "broken_link_reclaim",
  "competitor_intersection",
  "event_or_community",
  "other",
] as const;

export const OPPORTUNITY_TYPE_LABELS: Record<(typeof OPPORTUNITY_TYPES)[number], string> = {
  industry_association: "Industry association",
  chamber_of_commerce: "Chamber of commerce",
  partner_directory: "Partner directory",
  integration_directory: "Integration / plugin directory (e.g. Shopify, WooCommerce)",
  fintech_publication: "Fintech / business publication",
  pr_coverage: "PR coverage",
  banking_partner: "Banking partner",
  resource_page: "Resource page",
  unlinked_mention: "Unlinked brand mention",
  broken_link_reclaim: "Broken link reclamation",
  competitor_intersection: "Links to competitors (review relevance)",
  event_or_community: "Event or community",
  other: "Other legitimate opportunity",
};

export const OPPORTUNITY_STATUSES = ["identified", "drafted", "approved", "contacted", "won", "lost"] as const;
export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number];

/** Allowed manual status transitions. "approved" is only reachable via the approval endpoint. */
export const STATUS_TRANSITIONS: Record<OpportunityStatus, OpportunityStatus[]> = {
  identified: ["drafted", "lost"],
  drafted: ["identified", "lost"],
  approved: ["contacted", "drafted", "lost"],
  contacted: ["won", "lost"],
  won: [],
  lost: ["identified"],
};

export function canTransition(from: string, to: string): boolean {
  if (from === to) return true;
  return (STATUS_TRANSITIONS[from as OpportunityStatus] ?? []).includes(to as OpportunityStatus);
}

export const PROHIBITED_TACTICS = [
  { key: "pbn", label: "Private blog networks (PBNs)", pattern: /\bp\.?b\.?n\b|private blog network/i },
  { key: "comments", label: "Automated or bulk blog comment links", pattern: /blog comment|comment link|comment spam|forum spam|forum profile link/i },
  { key: "paid", label: "Buying or selling links that pass ranking credit", pattern: /buy (back)?links?|paid (back)?links?|purchase (back)?links?|sell (back)?links?|link package|dofollow for (cash|money|payment)/i },
  { key: "farms", label: "Link farms, link wheels and automated link building", pattern: /link farm|link wheel|link pyramid|automated link|gsa ser|xrumer|scrapebox|tiered link/i },
  { key: "exchange", label: "Excessive reciprocal link exchanges", pattern: /link exchange|reciprocal link scheme|link swap scheme/i },
  { key: "fake", label: "Deceptive outreach or fake personas", pattern: /fake (persona|identity|review)|pretend to be|impersonat/i },
];

export function detectProhibitedTactic(...texts: Array<string | null | undefined>): { key: string; label: string } | null {
  const hay = texts.filter(Boolean).join("\n");
  for (const t of PROHIBITED_TACTICS) if (t.pattern.test(hay)) return { key: t.key, label: t.label };
  return null;
}

export const LINK_POLICY = {
  summary: "Only legitimate, relevant link building is supported. Outreach drafts are generated for human review; the platform never sends outreach emails automatically.",
  allowed: OPPORTUNITY_TYPES.map((t) => ({ type: t, label: OPPORTUNITY_TYPE_LABELS[t] })),
  prohibited: PROHIBITED_TACTICS.map((t) => t.label),
  rules: [
    "Every outreach draft must be approved by a manager or admin before it is used.",
    "Outreach is sent by a team member from their own mailbox, identifying Premier PayFast honestly.",
    "Never offer payment, gifts or reciprocal links in exchange for followed links. Sponsored placements must use rel=\"sponsored\".",
    "Do not make claims about licences, fees, volumes or partnerships that are not verified.",
  ],
};
