import type { Severity } from "./catalog.js";
import type { RedirectHop } from "./fetcher.js";
import type { ParsedPage } from "./parser.js";
import type { RobotsInfo } from "./robots.js";
import type { GrammarIssue, SpellingIssue } from "./spelling.js";

export type FoundVia = "seed" | "link" | "sitemap" | "canonical" | "redirect" | "resource";

export interface PageRecord {
  /** Normalised URL that was requested (or discovered). */
  url: string;
  finalUrl: string;
  /** null = never fetched (for example blocked by robots.txt). */
  status: number | null;
  chain: RedirectHop[];
  headers: Record<string, string>;
  contentType: string;
  responseMs: number;
  bytes: number;
  error: string | null;
  wafBlocked: boolean;
  redirectLoop: boolean;
  /** True when the request redirected to a different URL; content is analysed on the target record. */
  isRedirect: boolean;
  parsed: ParsedPage | null;
  depth: number;
  foundVia: FoundVia;
  inSitemap: boolean;
  inlinks: Set<string>;
  isHtml: boolean;
  robotsAllowed: boolean;
  spelling: SpellingIssue[];
  grammar: GrammarIssue[];
  imagesLarge: Array<{ src: string; bytes: number }>;
  imagesBroken: Array<{ src: string; status: number }>;
  isIndexable: boolean;
  indexabilityReason: string | null;
}

export interface SitemapInfo {
  url: string;
  status: number;
  valid: boolean;
  urlCount: number;
  childCount: number;
  error: string | null;
}

export interface ProbeResult {
  url: string;
  status: number;
  finalUrl: string;
  chain: RedirectHop[];
  error: string | null;
  wafBlocked: boolean;
  headers: Record<string, string>;
  /** For HTML probes: noindex via meta robots or X-Robots-Tag. */
  noindex: boolean;
  title: string | null;
}

export interface SiteProbes {
  httpRedirect: ProbeResult | null;
  altHost: ProbeResult | null;
  stagingHosts: ProbeResult[];
  legacyDomains: ProbeResult[];
  homepageHeaders: Record<string, string>;
}

export interface CrawlSettings {
  maxPages: number;
  concurrency: number;
  delayMs: number;
  timeoutMs: number;
  userAgent: string;
  checkExternalLinks: boolean;
  checkImages: boolean;
  spellCheck: boolean;
  /** Hostnames treated as staging/UAT copies of the site. */
  stagingHosts: string[];
  /** Previous domains that should 301 to the current site. */
  legacyDomains: string[];
  /** Old brand strings that should no longer appear in content. */
  legacyTerms: string[];
  /** Extra spelling allow-list words. */
  allowlist: string[];
  /** URL substrings that are never crawled. */
  excludePatterns: string[];
  /** Path fragments that identify product/service pages (for schema expectations). */
  productPaths: string[];
  /** Maximum external links to probe. */
  maxExternalProbes: number;
  /** Maximum images to probe for size/availability. */
  maxImageProbes: number;
}

export interface CrawlContext {
  siteHost: string;
  baseUrl: string;
  pages: Map<string, PageRecord>;
  robots: RobotsInfo | null;
  sitemaps: SitemapInfo[];
  sitemapUrls: Set<string>;
  externalLinkStatus: Map<string, ProbeResult>;
  siteProbes: SiteProbes;
  wafBlocked: boolean;
  settings: CrawlSettings;
}

export interface RaisedIssue {
  type: string;
  url: string | null;
  evidence: Record<string, unknown>;
  /** Extra discriminator for the fingerprint when several issues of one type can exist per URL. */
  evidenceKey?: string;
  severity?: Severity;
  description?: string;
  fixVars?: Record<string, unknown>;
}

export type CheckStatus = "pass" | "fail" | "unverified" | "skipped";

export interface SiteCheck {
  key: string;
  label: string;
  status: CheckStatus;
  detail: string;
  evidence?: Record<string, unknown>;
}
