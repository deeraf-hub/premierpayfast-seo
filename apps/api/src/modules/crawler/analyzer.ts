/**
 * Turns the crawl context (fetched pages, link graph, robots, sitemaps, probes)
 * into a list of issues from the catalog, each with page-specific evidence.
 * Pure functions: no I/O, so the rules are unit-testable.
 */
import { ISSUE_CATALOG } from "./catalog.js";
import { isSameSite, normalizeUrl } from "./parser.js";
import type { HeadingNode, ParsedPage } from "./parser.js";
import { blockedAiAgents } from "./robots.js";
import type { CrawlContext, PageRecord, RaisedIssue, SiteCheck } from "./types.js";

const GENERIC_ANCHORS = /^(click here|read more|learn more|more|here|link|this|view|see more|details|continue reading|know more|get started|view more)\.?\s*(→|»|>)?$/i;
const UNVERIFIABLE_STATUSES = new Set([401, 403, 405, 429, 999]);
const SCHEMA_ARTICLE = ["Article", "BlogPosting", "NewsArticle"];
const SCHEMA_PRODUCT = ["Product", "Service", "SoftwareApplication", "FinancialProduct", "FinancialService"];

export function hostOf(u: string): string {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function pathOf(u: string): string {
  try {
    return new URL(u).pathname;
  } catch {
    return "";
  }
}

/** Compares two URLs ignoring protocol, trailing slash and tracking params. */
export function sameUrl(a: string, b: string): boolean {
  const na = normalizeUrl(a);
  const nb = normalizeUrl(b);
  if (!na || !nb) return a === b;
  const strip = (s: string) => s.replace(/^https?:\/\//, "").replace(/\/$/, "").toLowerCase();
  return strip(na) === strip(nb);
}

export function isStagingHost(host: string, ctx: CrawlContext): boolean {
  if (!host) return false;
  if (ctx.settings.stagingHosts.includes(host)) return true;
  const root = ctx.siteHost.replace(/^www\./, "");
  return host.endsWith(`.${root}`) && /^(uat|staging|stage|stg|dev|development|test|testing|qa|beta|demo|preprod|pre-prod|sandbox|old|new)\d*\./i.test(host);
}

interface SiteInfo {
  titleSuffix: string | null;
  siteName: string | null;
}

function deriveSiteInfo(pages: PageRecord[]): SiteInfo {
  const counts = new Map<string, number>();
  let siteName: string | null = null;
  for (const p of pages) {
    const t = p.parsed?.title;
    if (!t) continue;
    const m = t.split(/\s+[|–—-]\s+/);
    if (m.length > 1) {
      const suffix = m[m.length - 1].trim();
      counts.set(suffix, (counts.get(suffix) ?? 0) + 1);
    }
    const og = p.parsed?.og["og:site_name"];
    if (og && !siteName) siteName = og;
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [s, c] of counts) {
    if (c > bestCount) {
      best = s;
      bestCount = c;
    }
  }
  return { titleSuffix: bestCount >= 3 ? best : null, siteName };
}

function isDefaultTitle(title: string, info: SiteInfo): boolean {
  const t = title.trim();
  if (/^(home|homepage|untitled|new page|sample page|hello world!?|page|default title)$/i.test(t)) return true;
  if (info.titleSuffix && t.toLowerCase() === info.titleSuffix.toLowerCase()) return true;
  if (info.siteName && t.toLowerCase() === info.siteName.toLowerCase()) return true;
  return false;
}

function headingHierarchyProblems(headings: HeadingNode[]): string[] {
  const problems: string[] = [];
  if (!headings.length) return problems;
  const firstH1 = headings.findIndex((h) => h.level === 1);
  if (firstH1 > 0) problems.push(`An H${headings[0].level} appears before the first H1`);
  let prev = 0;
  for (const h of headings) {
    if (prev && h.level > prev + 1) problems.push(`H${prev} → H${h.level} skips a level ("${h.text.slice(0, 60)}")`);
    prev = h.level;
  }
  return [...new Set(problems)].slice(0, 5);
}

export function expectedSchemaTypes(url: string, ctx: CrawlContext): string[][] {
  const path = pathOf(url).toLowerCase();
  const expected: string[][] = [];
  if (path === "/" || path === "") {
    expected.push(["Organization", "Corporation", "FinancialService"], ["WebSite"]);
    return expected;
  }
  if (/faq/.test(path)) expected.push(["FAQPage"]);
  if (/\/(blog|press_release|press-release|news|insights|articles?)\/[^/]+\/?$/.test(path)) expected.push(SCHEMA_ARTICLE);
  if (ctx.settings.productPaths.some((pp) => pp && path.includes(pp))) expected.push(SCHEMA_PRODUCT);
  if (/contact/.test(path)) expected.push(["Organization", "LocalBusiness", "ContactPage"]);
  expected.push(["BreadcrumbList"]);
  return expected;
}

export function schemaTemplate(url: string, parsed: ParsedPage, ctx: CrawlContext): string {
  const path = pathOf(url).toLowerCase();
  const name = parsed.h1[0] ?? parsed.title ?? "[VERIFY: page name]";
  const description = parsed.metaDescriptions[0] ?? "[VERIFY: one-sentence description]";
  const org = {
    "@type": "Organization",
    name: "Premier PayFast",
    url: ctx.baseUrl,
    logo: "[VERIFY: absolute URL of the logo on the production host]",
    sameAs: ["[VERIFY: LinkedIn URL]", "[VERIFY: Facebook URL]"],
  };
  let node: Record<string, unknown>;
  if (path === "/" || path === "") {
    node = { ...org, "@context": "https://schema.org", contactPoint: { "@type": "ContactPoint", contactType: "customer support", email: "[VERIFY]", areaServed: "PK" } };
  } else if (/faq/.test(path)) {
    const qs = parsed.headings.filter((h) => h.level >= 2 && /\?/.test(h.text)).slice(0, 3);
    node = {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: (qs.length ? qs : [{ level: 3, text: "[VERIFY: question]" }]).map((q) => ({
        "@type": "Question",
        name: q.text,
        acceptedAnswer: { "@type": "Answer", text: "[VERIFY: answer text exactly as shown on the page]" },
      })),
    };
  } else if (/\/(blog|press_release|press-release|news|insights)\/[^/]+\/?$/.test(path)) {
    node = {
      "@context": "https://schema.org",
      "@type": /press/.test(path) ? "NewsArticle" : "BlogPosting",
      headline: name,
      description,
      url,
      datePublished: "[VERIFY: YYYY-MM-DD]",
      dateModified: "[VERIFY: YYYY-MM-DD]",
      author: { "@type": "Organization", name: "Premier PayFast" },
      publisher: org,
      image: parsed.og["og:image"] ?? "[VERIFY: image URL on the production host]",
    };
  } else if (ctx.settings.productPaths.some((pp) => pp && path.includes(pp))) {
    node = {
      "@context": "https://schema.org",
      "@type": "Service",
      name,
      description,
      url,
      serviceType: "[VERIFY: e.g. Online payment gateway]",
      provider: org,
      areaServed: { "@type": "Country", name: "Pakistan" },
    };
  } else {
    node = { "@context": "https://schema.org", "@type": "WebPage", name, description, url, isPartOf: { "@type": "WebSite", url: ctx.baseUrl, name: "Premier PayFast" } };
  }
  const crumbs = pathOf(url)
    .split("/")
    .filter(Boolean)
    .map((seg, i, arr) => ({
      "@type": "ListItem",
      position: i + 2,
      name: seg.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      item: `${ctx.baseUrl}/${arr.slice(0, i + 1).join("/")}/`,
    }));
  const breadcrumb = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [{ "@type": "ListItem", position: 1, name: "Home", item: `${ctx.baseUrl}/` }, ...crumbs],
  };
  return JSON.stringify(path === "/" || path === "" ? node : [node, breadcrumb], null, 2);
}

function suggestTitle(parsed: ParsedPage, info: SiteInfo): string {
  const base = parsed.h1[0] ?? parsed.og["og:title"] ?? "[VERIFY: page topic]";
  const suffix = info.siteName ?? "Premier PayFast";
  const t = `${base} | ${suffix}`;
  return t.length > 60 ? base : t;
}

function suggestDescription(parsed: ParsedPage): string {
  const text = parsed.text.replace(/\s+/g, " ").trim();
  if (text.length < 70) return "[VERIFY: 120–155 character summary with the primary keyword]";
  const cut = text.slice(0, 150);
  return cut.slice(0, Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(" "))).trim() + " [VERIFY]";
}

function legacyReferences(parsed: ParsedPage, terms: string[]): Array<{ term: string; where: string; sample: string }> {
  if (!terms.length) return [];
  const hits: Array<{ term: string; where: string; sample: string }> = [];
  const lowerText = parsed.text.toLowerCase();
  for (const term of terms) {
    const t = term.toLowerCase();
    if (!t) continue;
    let idx = lowerText.indexOf(t);
    let n = 0;
    while (idx >= 0 && n < 3) {
      hits.push({ term, where: "text", sample: parsed.text.slice(Math.max(0, idx - 40), idx + t.length + 40).replace(/\s+/g, " ") });
      idx = lowerText.indexOf(t, idx + t.length);
      n++;
    }
    for (const l of parsed.links) {
      if (l.href.toLowerCase().includes(t)) hits.push({ term, where: "link", sample: l.href });
    }
    for (const [k, v] of Object.entries(parsed.og)) {
      if (v.toLowerCase().includes(t)) hits.push({ term, where: `meta ${k}`, sample: v.slice(0, 120) });
    }
  }
  return hits.slice(0, 20);
}

class Collector {
  readonly issues: RaisedIssue[] = [];
  add(type: string, url: string | null, evidence: Record<string, unknown> = {}, extra: Partial<RaisedIssue> = {}): void {
    if (!ISSUE_CATALOG[type]) throw new Error(`Unknown issue type ${type}`);
    this.issues.push({ type, url, evidence, ...extra });
  }
}

/** Site-wide checks expressed as pass/fail/unverified so the UI can show what was and was not verifiable. */
export function evaluateSiteChecks(ctx: CrawlContext): SiteCheck[] {
  const checks: SiteCheck[] = [];
  const probes = ctx.siteProbes;
  const r = ctx.robots;

  checks.push(
    ctx.wafBlocked
      ? { key: "crawl_access", label: "Crawler allowed through bot protection", status: "fail", detail: "A Cloudflare challenge page was served to the crawler. Add a WAF skip rule for the audit user agent." }
      : { key: "crawl_access", label: "Crawler allowed through bot protection", status: "pass", detail: "Pages were served to the crawler." },
  );

  if (!r || r.fetchError || r.status === null) checks.push({ key: "robots", label: "robots.txt reachable", status: "unverified", detail: r?.fetchError ?? "robots.txt could not be fetched." });
  else if (r.status >= 400) checks.push({ key: "robots", label: "robots.txt reachable", status: "fail", detail: `robots.txt returned HTTP ${r.status}.` });
  else checks.push({ key: "robots", label: "robots.txt reachable", status: "pass", detail: `${r.groups.length} group(s), ${r.sitemaps.length} sitemap directive(s).`, evidence: { sitemaps: r.sitemaps, blockedAgents: r.blockedAgents } });

  const ai = blockedAiAgents(r);
  checks.push(
    ai.length
      ? { key: "ai_agents", label: "AI answer-engine crawlers allowed", status: "fail", detail: `Blocked: ${ai.join(", ")}.`, evidence: { agents: ai } }
      : { key: "ai_agents", label: "AI answer-engine crawlers allowed", status: r ? "pass" : "unverified", detail: r ? "No AI retrieval agents are disallowed in robots.txt." : "robots.txt unavailable." },
  );

  const validSitemaps = ctx.sitemaps.filter((s) => s.valid);
  checks.push(
    validSitemaps.length
      ? { key: "sitemap", label: "XML sitemap present", status: "pass", detail: `${validSitemaps.length} valid sitemap(s), ${ctx.sitemapUrls.size} URL(s).`, evidence: { sitemaps: ctx.sitemaps } }
      : { key: "sitemap", label: "XML sitemap present", status: ctx.wafBlocked ? "unverified" : "fail", detail: ctx.wafBlocked ? "Could not fetch sitemaps (blocked)." : "No valid sitemap found.", evidence: { sitemaps: ctx.sitemaps } },
  );

  const hp = probes.httpRedirect;
  if (!hp) checks.push({ key: "https_redirect", label: "HTTP redirects to HTTPS", status: "skipped", detail: "Not probed." });
  else if (hp.wafBlocked || hp.error || hp.status === 0) checks.push({ key: "https_redirect", label: "HTTP redirects to HTTPS", status: "unverified", detail: hp.error ?? "Challenge page served.", evidence: { probe: hp.url, status: hp.status } });
  else if (hp.finalUrl.startsWith("https://")) checks.push({ key: "https_redirect", label: "HTTP redirects to HTTPS", status: "pass", detail: `${hp.url} → ${hp.finalUrl} (${hp.chain.map((c) => c.status).join(" → ") || hp.status}).` });
  else checks.push({ key: "https_redirect", label: "HTTP redirects to HTTPS", status: "fail", detail: `${hp.url} returned ${hp.status} without redirecting to HTTPS.`, evidence: { probe: hp } });

  const ap = probes.altHost;
  if (!ap) checks.push({ key: "www_consistency", label: "Single canonical host (www vs non-www)", status: "skipped", detail: "Not probed." });
  else if (ap.wafBlocked || ap.error || ap.status === 0) checks.push({ key: "www_consistency", label: "Single canonical host (www vs non-www)", status: "unverified", detail: ap.error ?? "Challenge page served.", evidence: { probe: ap.url } });
  else if (hostOf(ap.finalUrl) === ctx.siteHost) checks.push({ key: "www_consistency", label: "Single canonical host (www vs non-www)", status: "pass", detail: `${hostOf(ap.url)} redirects to ${ctx.siteHost}.` });
  else checks.push({ key: "www_consistency", label: "Single canonical host (www vs non-www)", status: "fail", detail: `${ap.url} resolves (${ap.status}) without redirecting to ${ctx.siteHost}.`, evidence: { probe: ap } });

  for (const sp of probes.stagingHosts) {
    const h = hostOf(sp.url);
    if (sp.status === 0 && /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(sp.error ?? "")) checks.push({ key: `staging:${h}`, label: `Staging host ${h} not public`, status: "pass", detail: "Hostname does not resolve." });
    else if (sp.wafBlocked || sp.error) checks.push({ key: `staging:${h}`, label: `Staging host ${h} not public`, status: "unverified", detail: sp.error ?? "Challenge page served." });
    else if (sp.status === 200 && !sp.noindex) checks.push({ key: `staging:${h}`, label: `Staging host ${h} not public`, status: "fail", detail: `Returns 200 and is indexable (title: "${sp.title ?? ""}").`, evidence: { probe: sp } });
    else checks.push({ key: `staging:${h}`, label: `Staging host ${h} not public`, status: "pass", detail: sp.status === 200 ? "Reachable but marked noindex." : `Returns HTTP ${sp.status}.` });
  }

  for (const lp of probes.legacyDomains) {
    const h = hostOf(lp.url);
    const finalHost = hostOf(lp.finalUrl);
    const ok = finalHost === ctx.siteHost || finalHost === `www.${ctx.siteHost}` || finalHost.replace(/^www\./, "") === ctx.siteHost.replace(/^www\./, "");
    if (lp.wafBlocked || lp.error || lp.status === 0) checks.push({ key: `legacy:${h}`, label: `Legacy domain ${h} redirects to ${ctx.siteHost}`, status: "unverified", detail: lp.wafBlocked ? "Legacy domain served a bot-protection challenge instead of a redirect; verify in a browser or allow the crawler." : (lp.error ?? "No response.") });
    else if (ok) checks.push({ key: `legacy:${h}`, label: `Legacy domain ${h} redirects to ${ctx.siteHost}`, status: "pass", detail: `${lp.url} → ${lp.finalUrl}.` });
    else checks.push({ key: `legacy:${h}`, label: `Legacy domain ${h} redirects to ${ctx.siteHost}`, status: "fail", detail: `${lp.url} ended at ${lp.finalUrl} (HTTP ${lp.status}).`, evidence: { probe: lp } });
  }

  const hh = probes.homepageHeaders;
  if (Object.keys(hh).length) {
    const missing = ["strict-transport-security", "x-content-type-options", "content-security-policy"].filter((k) => !hh[k]);
    checks.push(
      missing.length
        ? { key: "security_headers", label: "Security headers (HSTS, nosniff, CSP)", status: "fail", detail: `Missing: ${missing.join(", ")}.`, evidence: { missing, present: Object.keys(hh).filter((k) => ["strict-transport-security", "x-content-type-options", "content-security-policy", "x-frame-options", "referrer-policy", "permissions-policy"].includes(k)) } }
        : { key: "security_headers", label: "Security headers (HSTS, nosniff, CSP)", status: "pass", detail: "All three headers present." },
    );
  } else checks.push({ key: "security_headers", label: "Security headers (HSTS, nosniff, CSP)", status: "unverified", detail: "Home page response headers unavailable." });

  return checks;
}

export function analyze(ctx: CrawlContext): RaisedIssue[] {
  const c = new Collector();
  const checks = evaluateSiteChecks(ctx);
  siteLevelIssues(ctx, checks, c);

  const all = [...ctx.pages.values()];
  const contentPages = all.filter((p) => p.status === 200 && p.isHtml && p.parsed && !p.isRedirect && !p.wafBlocked);
  const siteInfo = deriveSiteInfo(contentPages);

  for (const page of all) statusIssues(ctx, page, c);
  for (const page of contentPages) onPageIssues(ctx, page, siteInfo, c);
  crossPageIssues(ctx, contentPages, c);

  return dedupe(c.issues);
}

function siteLevelIssues(ctx: CrawlContext, checks: SiteCheck[], c: Collector): void {
  const byKey = new Map(checks.map((k) => [k.key, k]));
  if (ctx.wafBlocked) {
    c.add("blocked_by_waf", null, { userAgent: ctx.settings.userAgent, robotsStatus: ctx.robots?.status ?? null, hint: "Cloudflare 'Just a moment…' challenge detected" });
  }
  const robots = byKey.get("robots");
  if (robots?.status === "fail") c.add("robots_missing", null, { detail: robots.detail }, { fixVars: { sitemapUrl: `${ctx.baseUrl}/sitemap.xml` } });
  const ai = byKey.get("ai_agents");
  if (ai?.status === "fail") c.add("robots_blocks_ai_agents", null, ai.evidence ?? {});
  const sm = byKey.get("sitemap");
  if (sm?.status === "fail") c.add("sitemap_missing", null, { tried: ctx.sitemaps.map((s) => s.url) });
  for (const s of ctx.sitemaps) {
    if (!s.valid && !ctx.wafBlocked && s.status !== 404) c.add("sitemap_invalid", s.url, { status: s.status, error: s.error }, { evidenceKey: s.url });
  }
  if (byKey.get("https_redirect")?.status === "fail") c.add("http_not_redirected", null, byKey.get("https_redirect")?.evidence ?? {}, { fixVars: { host: ctx.siteHost } });
  if (byKey.get("www_consistency")?.status === "fail") c.add("www_inconsistent", null, byKey.get("www_consistency")?.evidence ?? {});
  for (const k of checks) {
    if (k.key.startsWith("staging:") && k.status === "fail") {
      const h = k.key.slice("staging:".length);
      c.add("staging_host_indexable", `https://${h}/`, k.evidence ?? {}, { evidenceKey: h, fixVars: { stagingHost: h, host: ctx.siteHost } });
    }
    if (k.key.startsWith("legacy:") && k.status === "fail") {
      const h = k.key.slice("legacy:".length);
      c.add("legacy_domain_redirect", `https://${h}/`, k.evidence ?? {}, { evidenceKey: h, fixVars: { host: ctx.siteHost } });
    }
  }
  if (byKey.get("security_headers")?.status === "fail") c.add("security_headers_missing", null, byKey.get("security_headers")?.evidence ?? {});
}

function referrers(page: PageRecord): string[] {
  return [...page.inlinks].slice(0, 10);
}

function statusIssues(ctx: CrawlContext, page: PageRecord, c: Collector): void {
  const url = page.url;
  if (!page.robotsAllowed) {
    c.add("robots_blocks_page", url, { foundVia: page.foundVia, inSitemap: page.inSitemap, referrers: referrers(page) }, { severity: page.inSitemap ? "high" : "medium" });
    return;
  }
  if (page.status === null || page.wafBlocked) return;
  if (page.redirectLoop) {
    c.add("redirect_loop", url, { chain: page.chain, error: page.error });
    return;
  }
  if (page.status === 0 || (page.error && !page.status)) {
    c.add("fetch_error", url, { error: page.error, referrers: referrers(page) });
    return;
  }
  if (page.chain.length >= 2) {
    c.add("redirect_chain", url, { hops: page.chain.map((h) => `${h.status} ${h.url} → ${h.location ?? ""}`), finalUrl: page.finalUrl, referrers: referrers(page) });
  } else if (page.chain.length === 1 && (page.chain[0].status === 302 || page.chain[0].status === 307) && isSameSite(page.finalUrl, ctx.siteHost)) {
    c.add("temporary_redirect", url, { status: page.chain[0].status, target: page.finalUrl, referrers: referrers(page) });
  }
  if (page.status >= 500) {
    c.add("http_5xx", url, { status: page.status, referrers: referrers(page), inSitemap: page.inSitemap });
  } else if (page.status >= 400) {
    const path = pathOf(url);
    c.add(
      "http_4xx",
      url,
      { status: page.status, referrers: referrers(page), inSitemap: page.inSitemap, foundVia: page.foundVia },
      { severity: page.inSitemap || page.inlinks.size > 3 ? "high" : "medium", fixVars: { path, target: "[TODO: most relevant live page]" } },
    );
  }
  if (page.inSitemap && (page.status !== 200 || page.chain.length > 0)) {
    c.add("sitemap_url_not_200", url, { status: page.status, finalUrl: page.finalUrl, redirected: page.chain.length > 0 });
  }
}

function onPageIssues(ctx: CrawlContext, page: PageRecord, info: SiteInfo, c: Collector): void {
  const p = page.parsed as ParsedPage;
  const url = page.url;
  const path = pathOf(url);
  const isHome = path === "/" || path === "";

  // ---- indexability & canonical
  if (page.indexabilityReason === "noindex") {
    const directive = p.metaRobots ?? page.headers["x-robots-tag"] ?? "";
    c.add("noindex_page", url, { directive, source: p.metaRobots ? "meta robots" : "X-Robots-Tag" });
    if (page.inSitemap) c.add("sitemap_url_noindex", url, { directive });
  }
  if (p.canonicals.length === 0 && page.indexabilityReason !== "noindex") c.add("canonical_missing", url, {}, { fixVars: { url: page.finalUrl } });
  if (p.canonicals.length > 1) {
    const distinct = [...new Set(p.canonicals)];
    c.add("canonical_multiple", url, { count: p.canonicals.length, canonicals: p.canonicals, conflicting: distinct.length > 1 }, { severity: distinct.length > 1 ? "high" : "medium", fixVars: { url: page.finalUrl } });
  }
  const canon = p.canonicals[0];
  if (canon) {
    const ch = hostOf(canon);
    if (isStagingHost(ch, ctx)) c.add("canonical_to_staging", url, { canonical: canon }, { fixVars: { url: page.finalUrl } });
    else if (!sameUrl(canon, page.finalUrl)) c.add("canonical_points_elsewhere", url, { canonical: canon }, { fixVars: { url: page.finalUrl } });
    const n = normalizeUrl(canon);
    const target = n ? ctx.pages.get(n) : undefined;
    if (target && target.status !== null && !target.wafBlocked && (target.status !== 200 || target.chain.length > 0) && !sameUrl(canon, page.finalUrl)) {
      c.add("canonical_not_200", url, { canonical: canon, status: target.status, finalUrl: target.finalUrl });
    }
  }

  // ---- staging references, Open Graph
  const assetUrls = [...p.images.map((i) => i.src), ...Object.entries(p.og).filter(([k]) => /image/.test(k)).map(([, v]) => v)];
  const stagingRefs = assetUrls.filter((u) => isStagingHost(hostOf(u), ctx));
  if (stagingRefs.length) {
    const hosts = [...new Set(stagingRefs.map(hostOf))];
    c.add("staging_assets", url, { count: stagingRefs.length, hosts, samples: stagingRefs.slice(0, 10) }, { fixVars: { stagingHost: hosts[0], host: ctx.siteHost } });
  }
  const ogImage = p.og["og:image"];
  const ogMissing = ["og:title", "og:description", "og:image"].filter((k) => !p.og[k]);
  if (ogMissing.length) c.add("og_missing", url, { missing: ogMissing });
  if (ogImage && hostOf(ogImage) && !isSameSite(ogImage, ctx.siteHost)) {
    c.add("og_image_external_host", url, { ogImage, host: hostOf(ogImage), staging: isStagingHost(hostOf(ogImage), ctx) }, { severity: isStagingHost(hostOf(ogImage), ctx) ? "medium" : "low" });
  }

  // ---- legacy brand references
  const legacy = legacyReferences(p, ctx.settings.legacyTerms);
  if (legacy.length) c.add("legacy_brand_reference", url, { count: legacy.length, samples: legacy.slice(0, 8) });

  // ---- title
  if (!p.title) {
    c.add("title_missing", url, {}, { fixVars: { suggestedTitle: suggestTitle(p, info) } });
  } else {
    const len = p.title.length;
    if (p.titles.length > 1) c.add("title_multiple", url, { titles: p.titles });
    if (len > 60) c.add("title_too_long", url, { title: p.title, length: len });
    if (len < 30) c.add("title_too_short", url, { title: p.title, length: len });
    if (isDefaultTitle(p.title, info)) c.add("title_default", url, { title: p.title }, { fixVars: { suggestedTitle: suggestTitle(p, info) } });
    const typos = page.spelling.filter((s) => s.location === "title");
    if (typos.length) c.add("title_typo", url, { title: p.title, words: typos.map((t) => ({ word: t.word, suggestions: t.suggestions })) });
  }

  // ---- meta description
  const md = p.metaDescriptions[0];
  if (!md) {
    c.add("meta_description_missing", url, {}, { fixVars: { suggestedDescription: suggestDescription(p) } });
  } else {
    if (p.metaDescriptions.length > 1) c.add("meta_description_multiple", url, { descriptions: p.metaDescriptions });
    if (md.length > 160) c.add("meta_description_too_long", url, { description: md, length: md.length });
    if (md.length < 70) c.add("meta_description_too_short", url, { description: md, length: md.length });
  }

  // ---- headings
  if (p.h1.length === 0) c.add("h1_missing", url, { title: p.title }, { fixVars: { suggestedH1: (p.title ?? "").split(/\s+[|–—-]\s+/)[0] || "[VERIFY: page topic]" } });
  if (p.h1.length > 1) c.add("h1_multiple", url, { h1: p.h1 });
  const hp = headingHierarchyProblems(p.headings);
  if (hp.length) c.add("heading_hierarchy_broken", url, { problems: hp, outline: p.headings.map((h) => `H${h.level}`).join(" ") });

  // ---- content
  if (page.isIndexable && p.wordCount < 300) {
    c.add("thin_content", url, { wordCount: p.wordCount }, { severity: p.wordCount < 150 ? "medium" : "low" });
  }
  const bodySpelling = page.spelling.filter((s) => s.location !== "title");
  if (bodySpelling.length) {
    c.add("spelling_errors", url, { count: bodySpelling.length, words: bodySpelling.slice(0, 15).map((s) => ({ word: s.word, location: s.location, context: s.context, suggestions: s.suggestions })) });
  }
  if (page.grammar.length) c.add("grammar_issues", url, { count: page.grammar.length, samples: page.grammar.slice(0, 8) });
  if (/-copy(-\d+)?\/?$/i.test(path)) c.add("url_suggests_duplicate", url, { path });
  if (!p.lang) c.add("lang_missing", url, {});

  // ---- links
  const internal = p.links.filter((l) => l.isInternal);
  const external = p.links.filter((l) => !l.isInternal);
  if (p.links.length > 300) c.add("too_many_links", url, { total: p.links.length, internal: internal.length, external: external.length });
  const generic = internal.filter((l) => !l.isNav && GENERIC_ANCHORS.test(l.anchor));
  if (generic.length) c.add("generic_anchor_text", url, { count: generic.length, samples: generic.slice(0, 10).map((l) => ({ anchor: l.anchor, href: l.href })) });
  const nofollow = internal.filter((l) => /\bnofollow\b/i.test(l.rel ?? ""));
  if (nofollow.length) c.add("nofollow_internal_link", url, { count: nofollow.length, samples: nofollow.slice(0, 10).map((l) => l.href) });
  const redirecting = new Map<string, string>();
  for (const l of internal) {
    const n = normalizeUrl(l.href);
    const t = n ? ctx.pages.get(n) : undefined;
    if (t && t.chain.length > 0 && t.status !== null && !sameUrl(l.href, t.finalUrl)) redirecting.set(l.href, t.finalUrl);
  }
  if (redirecting.size) c.add("internal_link_redirects", url, { count: redirecting.size, samples: [...redirecting].slice(0, 10).map(([from, to]) => ({ from, to })) });
  const brokenExternal: Array<{ href: string; status: number }> = [];
  for (const l of external) {
    const probe = ctx.externalLinkStatus.get(l.href);
    if (probe && !probe.wafBlocked && probe.status >= 400 && !UNVERIFIABLE_STATUSES.has(probe.status)) brokenExternal.push({ href: l.href, status: probe.status });
  }
  if (brokenExternal.length) c.add("broken_external_link", url, { count: brokenExternal.length, links: [...new Map(brokenExternal.map((b) => [b.href, b])).values()].slice(0, 10) });

  // ---- depth / inlinks
  if (page.isIndexable && !isHome) {
    if (page.depth > 3 && page.depth < 90) c.add("deep_page", url, { depth: page.depth });
    if (page.inlinks.size === 0 && (page.foundVia === "sitemap" || page.foundVia === "canonical")) c.add("orphan_page", url, { foundVia: page.foundVia });
    else if (page.inlinks.size === 1) c.add("few_internal_links", url, { inlinks: [...page.inlinks] });
  }

  // ---- images
  const missingAlt = p.images.filter((i) => !i.alt || !i.alt.trim());
  if (missingAlt.length) {
    c.add("image_missing_alt", url, { count: missingAlt.length, total: p.images.length, samples: missingAlt.slice(0, 15).map((i) => i.src) }, { severity: p.images.length && missingAlt.length / p.images.length > 0.5 ? "medium" : "low", fixVars: { src: missingAlt[0]?.src, suggestedAlt: "[VERIFY: describe the image]" } });
  }
  if (page.imagesLarge.length) c.add("image_large", url, { count: page.imagesLarge.length, images: page.imagesLarge.slice(0, 10).map((i) => ({ src: i.src, kb: Math.round(i.bytes / 1024) })) });
  if (page.imagesBroken.length) c.add("image_broken", url, { count: page.imagesBroken.length, images: page.imagesBroken.slice(0, 10) });
  const noDims = p.images.filter((i) => !i.width || !i.height);
  if (p.images.length >= 3 && noDims.length / p.images.length > 0.5) c.add("image_missing_dimensions", url, { count: noDims.length, total: p.images.length });

  // ---- structured data
  const expected = expectedSchemaTypes(url, ctx);
  if (p.jsonLd.length === 0) {
    c.add("structured_data_missing", url, { expected: expected.map((e) => e.join(" / ")) }, { fixVars: { jsonLd: schemaTemplate(url, p, ctx) } });
  } else {
    const invalid = p.jsonLd.filter((j) => !j.valid);
    if (invalid.length) c.add("structured_data_invalid", url, { count: invalid.length, samples: invalid.map((j) => j.raw.slice(0, 200)) });
    const types = new Set(p.jsonLd.flatMap((j) => j.types));
    const missing = expected.filter((alts) => !alts.some((t) => types.has(t)));
    if (missing.length) c.add("structured_data_type_missing", url, { present: [...types], missing: missing.map((e) => e.join(" / ")) }, { fixVars: { jsonLd: schemaTemplate(url, p, ctx) } });
  }

  // ---- mobile / technical
  if (!p.viewport) c.add("viewport_missing", url, {});
  if (p.mixedContentRefs.length) c.add("mixed_content", url, { count: p.mixedContentRefs.length, samples: p.mixedContentRefs.slice(0, 10) });
  if (page.responseMs > 1500) c.add("slow_response", url, { responseMs: page.responseMs }, { severity: page.responseMs > 3000 ? "medium" : "low" });
  if (p.htmlBytes > 1_000_000) c.add("page_too_large", url, { htmlKb: Math.round(p.htmlBytes / 1024) });
  if (p.wordCount < 100 && p.htmlBytes > 150_000 && p.scriptCount > 10) c.add("js_heavy_page", url, { wordCount: p.wordCount, htmlKb: Math.round(p.htmlBytes / 1024), scripts: p.scriptCount });
  if (p.hreflang.length) {
    const hasSelf = p.hreflang.some((h) => sameUrl(h.href, page.finalUrl));
    const invalid = p.hreflang.filter((h) => !/^([a-z]{2,3}(-[A-Za-z]{2,4})?|x-default)$/i.test(h.lang));
    if (!hasSelf || invalid.length) c.add("hreflang_invalid", url, { hasSelf, invalid: invalid.map((h) => h.lang), entries: p.hreflang.slice(0, 10) });
  }
}

function crossPageIssues(ctx: CrawlContext, pages: PageRecord[], c: Collector): void {
  const indexable = pages.filter((p) => p.isIndexable);
  const groupBy = (key: (p: PageRecord) => string | null) => {
    const m = new Map<string, PageRecord[]>();
    for (const p of indexable) {
      const k = key(p);
      if (!k) continue;
      const arr = m.get(k) ?? [];
      arr.push(p);
      m.set(k, arr);
    }
    return [...m.values()].filter((g) => g.length > 1);
  };

  for (const g of groupBy((p) => p.parsed?.title?.trim().toLowerCase() || null)) {
    for (const p of g) c.add("title_duplicate", p.url, { title: p.parsed?.title, sharedWith: g.filter((o) => o !== p).map((o) => o.url).slice(0, 10) });
  }
  for (const g of groupBy((p) => p.parsed?.metaDescriptions[0]?.trim().toLowerCase() || null)) {
    for (const p of g) c.add("meta_description_duplicate", p.url, { description: p.parsed?.metaDescriptions[0], sharedWith: g.filter((o) => o !== p).map((o) => o.url).slice(0, 10) });
  }
  for (const g of groupBy((p) => p.parsed?.h1[0]?.trim().toLowerCase() || null)) {
    for (const p of g) c.add("h1_duplicate", p.url, { h1: p.parsed?.h1[0], sharedWith: g.filter((o) => o !== p).map((o) => o.url).slice(0, 10) });
  }
  for (const g of groupBy((p) => (p.parsed && p.parsed.wordCount >= 50 ? p.parsed.textHash : null))) {
    for (const p of g) c.add("duplicate_content", p.url, { wordCount: p.parsed?.wordCount, duplicates: g.filter((o) => o !== p).map((o) => o.url).slice(0, 10) }, { severity: g.length > 2 ? "high" : "medium" });
  }
  if (ctx.sitemapUrls.size > 0) {
    for (const p of indexable) {
      if (!p.inSitemap && !ctx.sitemapUrls.has(p.url) && !ctx.sitemapUrls.has(p.finalUrl)) c.add("not_in_sitemap", p.url, { foundVia: p.foundVia });
    }
  }
}

function dedupe(issues: RaisedIssue[]): RaisedIssue[] {
  const seen = new Set<string>();
  const out: RaisedIssue[] = [];
  for (const i of issues) {
    const key = `${i.type}|${i.url ?? ""}|${i.evidenceKey ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(i);
  }
  return out;
}
