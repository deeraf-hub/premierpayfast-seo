/**
 * Baseline technical findings recorded by manual browser inspection of
 * https://premierpayfast.com on 2026-12-08, because the automated crawler is
 * blocked by Cloudflare bot protection until a WAF skip rule is added.
 *
 * Only facts that were directly observed in the browser are listed. Each issue
 * uses the same fingerprint scheme as the crawler, so a later automated crawl
 * reconciles (confirms or resolves) these entries automatically.
 */
import type { Severity } from "../modules/crawler/catalog.js";

export const BASELINE_DATE = "2026-12-08";
export const BASELINE_METHOD = "Manual browser inspection on 2026-12-08 (Chrome, logged-out). Automated crawl blocked by Cloudflare challenge.";

const S = "https://premierpayfast.com";
const M = { method: "manual_inspection", inspectedAt: BASELINE_DATE };

export interface BaselineIssue {
  type: string;
  url: string | null;
  evidence: Record<string, unknown>;
  evidenceKey?: string;
  severity?: Severity;
  fixVars?: Record<string, unknown>;
}

/** URLs that were opened and inspected. */
export const BASELINE_PAGES = [
  `${S}/`,
  `${S}/about-us/`,
  `${S}/onecheckout/`,
  `${S}/apple-pay/`,
  `${S}/paypos/`,
  `${S}/paylink/`,
  `${S}/1bill/`,
  `${S}/raastpay/`,
  `${S}/security/`,
  `${S}/developers/`,
  `${S}/clients/`,
  `${S}/faqs/`,
  `${S}/press/`,
  `${S}/blogs/`,
  `${S}/contact-us/`,
  `${S}/signup/`,
  `${S}/press_release/payfast-unveils-new-identity-as-premier-payfast-marking-a-new-chapter-in-digital-payments/`,
  `${S}/blog/why-security-matters/`,
];

const allPages = BASELINE_PAGES;
const footerLegacy = { ...M, count: "2–5 per page", samples: [{ term: "gopayfast", where: "text", sample: "cs@gopayfast.com (footer contact email)" }, { term: "gopayfast", where: "link", sample: "Footer social profile links still reference the legacy brand" }], note: "Shared footer, observed on every inspected page" };

export const BASELINE_ISSUES: BaselineIssue[] = [
  // ---------------------------------------------------------------- site level
  {
    type: "blocked_by_waf",
    url: null,
    evidence: { ...M, userAgent: "PremierPayFast-SEO-Intelligence/1.0", observed: "Every URL returned HTTP 403 with a Cloudflare 'Just a moment…' challenge page to the declared audit user agent; browser requests succeed." },
  },
  {
    type: "robots_blocks_ai_agents",
    url: null,
    evidence: { ...M, agents: ["ChatGPT-User", "Claude-User", "Perplexity-User", "Google-Extended"], observed: "robots.txt contains Disallow: / groups for these agents (Cloudflare managed robots.txt with content signals)." },
  },
  {
    type: "staging_host_indexable",
    url: "https://uat.premierpayfast.com/",
    evidenceKey: "uat.premierpayfast.com",
    evidence: { ...M, status: 200, title: "Online Payment Gateaway in Pakistan | Secure Payment Solution", robotsMeta: "max-image-preview:large", canonical: "https://uat.premierpayfast.com/ (self-referencing)", observed: "Full copy of the production site is publicly reachable and indexable." },
    fixVars: { stagingHost: "uat.premierpayfast.com", host: "premierpayfast.com" },
  },

  // ---------------------------------------------------------------- canonical duplicated by theme + plugin (every page)
  ...allPages.map<BaselineIssue>((url) => ({
    type: "canonical_multiple",
    url,
    evidence: { ...M, count: 2, conflicting: false, observed: "Two identical <link rel=\"canonical\"> elements in <head> (theme and SEO plugin both output one)." },
    severity: "medium",
    fixVars: { url },
  })),

  // ---------------------------------------------------------------- no JSON-LD anywhere
  ...allPages.map<BaselineIssue>((url) => ({
    type: "structured_data_missing",
    url,
    evidence: { ...M, observed: "No <script type=\"application/ld+json\"> on the page.", expected: expectedFor(url) },
  })),

  // ---------------------------------------------------------------- legacy brand in shared footer
  ...allPages.map<BaselineIssue>((url) => ({ type: "legacy_brand_reference", url, evidence: footerLegacy })),

  // ---------------------------------------------------------------- home
  { type: "title_typo", url: `${S}/`, evidence: { ...M, title: "Online Payment Gateaway in Pakistan | Secure Payment Solution", words: [{ word: "Gateaway", suggestions: ["Gateway"] }] } },
  { type: "staging_assets", url: `${S}/`, evidence: { ...M, hosts: ["uat.premierpayfast.com"], observed: "og:image and several <img> sources are served from https://uat.premierpayfast.com/wp-content/uploads/…" }, fixVars: { stagingHost: "uat.premierpayfast.com", host: "premierpayfast.com" } },
  { type: "og_image_external_host", url: `${S}/`, evidence: { ...M, host: "uat.premierpayfast.com", staging: true }, severity: "medium" },

  // ---------------------------------------------------------------- product & company pages
  { type: "staging_assets", url: `${S}/onecheckout/`, evidence: { ...M, hosts: ["uat.premierpayfast.com"], observed: "Images referenced from the UAT host." }, fixVars: { stagingHost: "uat.premierpayfast.com", host: "premierpayfast.com" } },
  { type: "meta_description_too_long", url: `${S}/onecheckout/`, evidence: { ...M, length: 208 } },
  { type: "meta_description_missing", url: `${S}/apple-pay/`, evidence: { ...M }, fixVars: { suggestedDescription: "Accept Apple Pay on your Pakistani online store with Premier PayFast's OneCheckout. [VERIFY wording against the live page]" } },
  { type: "title_default", url: `${S}/apple-pay/`, evidence: { ...M, observed: "Title is the site-wide default rather than an Apple Pay specific title." }, fixVars: { suggestedTitle: "Apple Pay for Online Payments in Pakistan | Premier PayFast" } },
  { type: "not_in_sitemap", url: `${S}/apple-pay/`, evidence: { ...M, observed: "Not listed in the static sitemap.xml." } },
  { type: "h1_multiple", url: `${S}/1bill/`, evidence: { ...M, count: 2, observed: "Two <h1> elements on the page." } },
  { type: "thin_content", url: `${S}/1bill/`, evidence: { ...M, wordCount: 184 }, severity: "low" },
  { type: "meta_description_too_long", url: `${S}/raastpay/`, evidence: { ...M, length: 180 } },
  { type: "thin_content", url: `${S}/raastpay/`, evidence: { ...M, wordCount: 193 }, severity: "low" },
  { type: "meta_description_too_long", url: `${S}/security/`, evidence: { ...M, length: 195 } },
  { type: "thin_content", url: `${S}/security/`, evidence: { ...M, wordCount: 125 }, severity: "medium" },
  { type: "canonical_to_staging", url: `${S}/developers/`, evidence: { ...M, canonical: "https://uat.premierpayfast.com/developers/" }, fixVars: { url: `${S}/developers/` } },
  { type: "not_in_sitemap", url: `${S}/developers/`, evidence: { ...M, observed: "Not listed in the static sitemap.xml." } },
  { type: "meta_description_too_short", url: `${S}/clients/`, evidence: { ...M, length: 69 } },
  { type: "thin_content", url: `${S}/clients/`, evidence: { ...M, wordCount: 71 }, severity: "medium" },
  { type: "structured_data_type_missing", url: `${S}/faqs/`, evidence: { ...M, present: [], missing: ["FAQPage"], observed: "FAQ page without FAQPage schema." } },

  // ---------------------------------------------------------------- archives
  { type: "h1_duplicate", url: `${S}/press/`, evidence: { ...M, observed: "Archive H1 shows the latest press release title instead of 'Press & Media'." } },
  { type: "meta_description_too_long", url: `${S}/press/`, evidence: { ...M, length: 176 } },
  { type: "h1_duplicate", url: `${S}/blogs/`, evidence: { ...M, observed: "Archive H1 shows the latest blog post title instead of 'Blog'." } },
  { type: "meta_description_too_long", url: `${S}/blogs/`, evidence: { ...M, length: 176 } },

  // ---------------------------------------------------------------- articles
  { type: "meta_description_missing", url: `${S}/press_release/payfast-unveils-new-identity-as-premier-payfast-marking-a-new-chapter-in-digital-payments/`, evidence: { ...M } },
  { type: "heading_hierarchy_broken", url: `${S}/press_release/payfast-unveils-new-identity-as-premier-payfast-marking-a-new-chapter-in-digital-payments/`, evidence: { ...M, outline: "H1 H2 H4 H4 H4 H4 H4 H4", problems: ["H2 → H4 skips a level"] } },
  { type: "image_missing_alt", url: `${S}/press_release/payfast-unveils-new-identity-as-premier-payfast-marking-a-new-chapter-in-digital-payments/`, evidence: { ...M, count: 4, total: 13 } },
  { type: "title_too_long", url: `${S}/press_release/payfast-unveils-new-identity-as-premier-payfast-marking-a-new-chapter-in-digital-payments/`, evidence: { ...M, length: 133, title: "PayFast Unveils New Identity as Premier PayFast, Marking a New Chapter in Digital Payments – PayFast Online Payment Gateway in Pakistan" } },
  { type: "meta_description_missing", url: `${S}/blog/why-security-matters/`, evidence: { ...M } },
  { type: "heading_hierarchy_broken", url: `${S}/blog/why-security-matters/`, evidence: { ...M, outline: "H1 H2 H4 H4 H4 H4 H4 H4", problems: ["H2 → H4 skips a level"] } },
  { type: "image_missing_alt", url: `${S}/blog/why-security-matters/`, evidence: { ...M, count: 3, total: 12 } },
  { type: "not_in_sitemap", url: `${S}/blog/why-security-matters/`, evidence: { ...M, observed: "Recent post missing from the static sitemap.xml." } },
  { type: "not_in_sitemap", url: `${S}/blog/powering-pakistans-digital-commerce-through-a-scalable-aggregator-network/`, evidence: { ...M, observed: "Recent post missing from the static sitemap.xml." } },
];

function expectedFor(url: string): string[] {
  const path = new URL(url).pathname;
  if (path === "/") return ["Organization / FinancialService", "WebSite"];
  if (/faq/.test(path)) return ["FAQPage", "BreadcrumbList"];
  if (/\/(blog|press_release)\/[^/]+\/$/.test(path)) return ["Article / BlogPosting / NewsArticle", "BreadcrumbList"];
  if (/(onecheckout|paypos|paylink|1bill|raastpay|apple-pay)/.test(path)) return ["Service / Product", "BreadcrumbList"];
  return ["BreadcrumbList"];
}

/** Site-level checks as observed manually (feeds the baseline crawl summary). */
export const BASELINE_CHECKS = [
  { key: "crawl_access", label: "Crawler allowed through bot protection", status: "fail", detail: "Cloudflare challenge served to the audit user agent on every URL." },
  { key: "robots", label: "robots.txt reachable", status: "pass", detail: "Cloudflare-managed robots.txt with content-signal comments; Sitemap directive present." },
  { key: "ai_agents", label: "AI answer-engine crawlers allowed", status: "fail", detail: "ChatGPT-User, Claude-User, Perplexity-User and Google-Extended are disallowed." },
  { key: "sitemap", label: "XML sitemap present", status: "pass", detail: "Static sitemap.xml exists but omits /apple-pay/, /developers/ and the two most recent blog posts." },
  { key: "https_redirect", label: "HTTP redirects to HTTPS", status: "unverified", detail: "Could not be verified from a non-browser client (challenge page)." },
  { key: "www_consistency", label: "Single canonical host (www vs non-www)", status: "pass", detail: "https://www.premierpayfast.com/paypos/ resolved to https://premierpayfast.com/paypos/ in the browser." },
  { key: "staging:uat.premierpayfast.com", label: "Staging host uat.premierpayfast.com not public", status: "fail", detail: "Returns 200, indexable, self-referencing canonical, same content as production." },
  { key: "legacy:gopayfast.com", label: "Legacy domain gopayfast.com redirects to premierpayfast.com", status: "unverified", detail: "gopayfast.com and www.gopayfast.com/onecheckout/ returned a Cloudflare challenge (HTTP 403) instead of a redirect in the browser; verify after the challenge or in Cloudflare rules." },
  { key: "not_found", label: "Unknown URLs return HTTP 404", status: "pass", detail: "A random path returned a real 404 status with a 'Page not found' template (no soft 404)." },
  { key: "security_headers", label: "Security headers (HSTS, nosniff, CSP)", status: "unverified", detail: "Response headers not inspectable from the browser session." },
];
