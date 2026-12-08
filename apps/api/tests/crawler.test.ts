// Tests for the crawler core: robots.txt rules, HTML parsing, issue analysis, scoring and fingerprints.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze, evaluateSiteChecks } from "../src/modules/crawler/analyzer.js";
import { ISSUE_CATALOG, renderFix } from "../src/modules/crawler/catalog.js";
import { issueFingerprint } from "../src/modules/crawler/crawl.js";
import { normalizeUrl, parseHtml, parseSitemapXml } from "../src/modules/crawler/parser.js";
import { blockedAiAgents, crawlDelayFor, isAllowed, parseRobots } from "../src/modules/crawler/robots.js";
import { CATEGORY_WEIGHTS, computeHealthScore, scoreGrade } from "../src/modules/crawler/score.js";
import type { CrawlContext, CrawlSettings, PageRecord } from "../src/modules/crawler/types.js";

const UA = "PremierPayFastSEOAudit/1.0 (+https://premierpayfast.com)";

// ------------------------------------------------------------------ robots.txt
describe("robots.txt", () => {
  const raw = [
    "User-agent: *",
    "Disallow: /wp-admin/",
    "Allow: /wp-admin/admin-ajax.php",
    "Disallow: /*?s=",
    "Crawl-delay: 2",
    "",
    "User-agent: GPTBot",
    "User-agent: ClaudeBot",
    "Disallow: /",
    "",
    "User-agent: Google-Extended",
    "Disallow: /",
    "",
    "Sitemap: https://premierpayfast.com/sitemap_index.xml",
  ].join("\n");
  const info = parseRobots(raw, "https://premierpayfast.com/robots.txt", 200);

  it("extracts sitemaps and groups", () => {
    assert.deepEqual(info.sitemaps, ["https://premierpayfast.com/sitemap_index.xml"]);
    assert.equal(info.groups.length, 3);
    assert.deepEqual(info.groups[1].agents, ["gptbot", "claudebot"]);
  });

  it("applies longest-match with Allow winning ties", () => {
    assert.equal(isAllowed(info, "https://premierpayfast.com/onecheckout/", UA), true);
    assert.equal(isAllowed(info, "https://premierpayfast.com/wp-admin/options.php", UA), false);
    assert.equal(isAllowed(info, "https://premierpayfast.com/wp-admin/admin-ajax.php", UA), true);
    assert.equal(isAllowed(info, "https://premierpayfast.com/?s=payments", UA), false);
  });

  it("matches specific agent groups before *", () => {
    assert.equal(isAllowed(info, "https://premierpayfast.com/", "GPTBot/1.1"), false);
    assert.equal(isAllowed(info, "https://premierpayfast.com/", "Mozilla/5.0"), true);
  });

  it("reads crawl-delay for the matching group", () => {
    assert.equal(crawlDelayFor(info, UA), 2);
  });

  it("lists AI search agents that are fully blocked", () => {
    assert.deepEqual(blockedAiAgents(info).sort(), ["claudebot", "google-extended", "gptbot"]);
  });

  it("treats 404 and 5xx robots.txt as allow-all", () => {
    assert.equal(isAllowed(parseRobots("", "x", 404), "https://a.com/private", UA), true);
    assert.equal(isAllowed(parseRobots("User-agent: *\nDisallow: /", "x", 503), "https://a.com/", UA), true);
  });
});

// ------------------------------------------------------------------ parser
describe("HTML and sitemap parsing", () => {
  it("normalises URLs (fragment removed, host lower-cased)", () => {
    assert.equal(normalizeUrl("HTTPS://PremierPayFast.com/OneCheckout/#pricing"), "https://premierpayfast.com/OneCheckout/");
    assert.equal(normalizeUrl("/faqs", "https://premierpayfast.com/about/"), "https://premierpayfast.com/faqs");
    assert.equal(normalizeUrl("mailto:info@example.com"), null);
  });

  it("extracts on-page elements", () => {
    const html = `<!doctype html><html lang="en"><head>
      <title>OneCheckout | Premier PayFast</title>
      <meta name="description" content="Accept online payments.">
      <link rel="canonical" href="https://premierpayfast.com/onecheckout/">
      <meta name="viewport" content="width=device-width">
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Premier PayFast"}</script>
    </head><body><h1>OneCheckout</h1><h2>Features</h2><h4>Skipped level</h4>
      <p>Some body copy for merchants.</p>
      <a href="/paylink/">PayLink</a><a href="https://example.org/">External</a>
      <img src="/logo.png"><img src="/a.png" alt="A" width="10" height="10">
    </body></html>`;
    const p = parseHtml(html, "https://premierpayfast.com/onecheckout/", "premierpayfast.com");
    assert.equal(p.title, "OneCheckout | Premier PayFast");
    assert.equal(p.canonicals.length, 1);
    assert.deepEqual(p.h1, ["OneCheckout"]);
    assert.equal(p.lang, "en");
    assert.ok(p.jsonLd.some((j) => j.valid && j.types.includes("Organization")));
    assert.equal(p.links.filter((l) => l.isInternal).length, 1);
    assert.equal(p.images.filter((i) => !i.alt).length, 1);
  });

  it("parses sitemap indexes and url sets", () => {
    const idx = parseSitemapXml(`<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://a.com/page-sitemap.xml</loc></sitemap></sitemapindex>`);
    assert.deepEqual(idx.sitemaps, ["https://a.com/page-sitemap.xml"]);
    const set = parseSitemapXml(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://a.com/</loc><lastmod>2026-01-01</lastmod></url></urlset>`);
    assert.equal(set.valid, true);
    assert.deepEqual(set.urls, [{ loc: "https://a.com/", lastmod: "2026-01-01" }]);
    assert.equal(parseSitemapXml("<html>Just a moment...</html>").valid, false);
  });
});

// ------------------------------------------------------------------ analyzer
function settings(): CrawlSettings {
  return {
    maxPages: 100,
    concurrency: 2,
    delayMs: 0,
    timeoutMs: 5000,
    userAgent: UA,
    checkExternalLinks: false,
    checkImages: false,
    spellCheck: false,
    stagingHosts: ["uat.premierpayfast.com"],
    legacyDomains: [],
    legacyTerms: ["gopayfast"],
    allowlist: [],
    excludePatterns: [],
    productPaths: ["/onecheckout"],
    maxExternalProbes: 0,
    maxImageProbes: 0,
  };
}

function page(url: string, html: string, extra: Partial<PageRecord> = {}): PageRecord {
  const parsed = parseHtml(html, url, "premierpayfast.com");
  return {
    url,
    finalUrl: url,
    status: 200,
    chain: [],
    headers: { "content-type": "text/html" },
    contentType: "text/html",
    responseMs: 120,
    bytes: html.length,
    error: null,
    wafBlocked: false,
    redirectLoop: false,
    isRedirect: false,
    parsed,
    depth: 1,
    foundVia: "link",
    inSitemap: true,
    inlinks: new Set(["https://premierpayfast.com/"]),
    isHtml: true,
    robotsAllowed: true,
    spelling: [],
    grammar: [],
    imagesLarge: [],
    imagesBroken: [],
    isIndexable: true,
    indexabilityReason: null,
    ...extra,
  };
}

function context(pages: PageRecord[], overrides: Partial<CrawlContext> = {}): CrawlContext {
  return {
    siteHost: "premierpayfast.com",
    baseUrl: "https://premierpayfast.com",
    pages: new Map(pages.map((p) => [p.url, p])),
    robots: parseRobots("User-agent: *\nDisallow:\nSitemap: https://premierpayfast.com/sitemap.xml", "https://premierpayfast.com/robots.txt", 200),
    sitemaps: [{ url: "https://premierpayfast.com/sitemap.xml", status: 200, valid: true, urlCount: pages.length, childCount: 0, error: null }],
    sitemapUrls: new Set(pages.map((p) => p.url)),
    externalLinkStatus: new Map(),
    siteProbes: { httpRedirect: null, altHost: null, stagingHosts: [], legacyDomains: [], homepageHeaders: {} },
    wafBlocked: false,
    settings: settings(),
    ...overrides,
  };
}

const shell = (title: string, body: string, head = "") =>
  `<html lang="en"><head><title>${title}</title><meta name="viewport" content="width=device-width">${head}</head><body>${body}</body></html>`;
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i % 50}`).join(" ");

describe("issue analysis", () => {
  it("flags duplicate titles across pages and multiple canonicals", () => {
    const a = page(
      "https://premierpayfast.com/a/",
      shell("Same Title For Both Pages Here", `<h1>A</h1><p>${words(400)}</p>`, `<link rel="canonical" href="https://premierpayfast.com/a/"><link rel="canonical" href="https://premierpayfast.com/a/">`),
    );
    const b = page("https://premierpayfast.com/b/", shell("Same Title For Both Pages Here", `<h1>B</h1><p>${words(400)}</p>`, `<link rel="canonical" href="https://premierpayfast.com/b/">`));
    const issues = analyze(context([a, b]));
    const types = new Set(issues.map((i) => i.type));
    assert.ok(types.has("title_duplicate"), "duplicate title expected");
    assert.ok(types.has("canonical_multiple"), "multiple canonical expected");
    assert.ok(issues.filter((i) => i.type === "canonical_multiple").every((i) => i.url === a.url));
  });

  it("flags missing meta description, missing H1, thin content and staging canonicals", () => {
    const p = page(
      "https://premierpayfast.com/developers/",
      shell("Developers | Premier PayFast integration docs", `<p>${words(60)}</p>`, `<link rel="canonical" href="https://uat.premierpayfast.com/developers/">`),
    );
    const types = new Set(analyze(context([p])).map((i) => i.type));
    for (const t of ["meta_description_missing", "h1_missing", "thin_content", "canonical_to_staging"]) assert.ok(types.has(t), `${t} expected, got ${[...types].join(", ")}`);
  });

  it("flags legacy brand references", () => {
    const p = page("https://premierpayfast.com/about/", shell("About Premier PayFast and our team", `<h1>About</h1><p>Formerly GoPayFast. ${words(400)}</p>`));
    assert.ok(analyze(context([p])).some((i) => i.type === "legacy_brand_reference"));
  });

  it("raises blocked_by_waf and no false header failures when the crawl is blocked", () => {
    const home = page("https://premierpayfast.com/", "<html><title>Just a moment...</title></html>", { status: 403, wafBlocked: true, isIndexable: false, parsed: null });
    const ctx = context([home], { wafBlocked: true });
    assert.ok(analyze(ctx).some((i) => i.type === "blocked_by_waf"));
    const headers = evaluateSiteChecks(ctx).find((c) => c.key === "security_headers");
    assert.notEqual(headers?.status, "fail");
  });

  it("produces only catalogued issue types", () => {
    const p = page("https://premierpayfast.com/x/", shell("T", "<p>short</p>"));
    for (const i of analyze(context([p]))) assert.ok(ISSUE_CATALOG[i.type], `uncatalogued type ${i.type}`);
  });
});

// ------------------------------------------------------------------ catalog & fingerprints
describe("catalog and fingerprints", () => {
  it("every catalog entry has a valid category and recommendation", () => {
    for (const def of Object.values(ISSUE_CATALOG)) {
      assert.ok(def.category in CATEGORY_WEIGHTS, `${def.type} has unknown category ${def.category}`);
      assert.ok(def.recommendation.length > 10, `${def.type} lacks a recommendation`);
    }
  });

  it("renderFix fills variables and marks missing ones as TODO", () => {
    const def = Object.values(ISSUE_CATALOG).find((d) => d.fix?.includes("{{"));
    if (!def) return;
    const out = renderFix(def, {}) ?? "";
    assert.ok(!out.includes("{{"), "placeholders must be replaced");
    assert.ok(out.includes("[TODO:"), "missing vars become [TODO: …]");
  });

  it("fingerprints are stable and distinguish URL and evidence key", () => {
    const a = issueFingerprint("title_missing", "https://a.com/x");
    assert.equal(a, issueFingerprint("title_missing", "https://a.com/x"));
    assert.notEqual(a, issueFingerprint("title_missing", "https://a.com/y"));
    assert.notEqual(issueFingerprint("broken_internal_link", "https://a.com/x", "l1"), issueFingerprint("broken_internal_link", "https://a.com/x", "l2"));
  });
});

// ------------------------------------------------------------------ health score
describe("health score", () => {
  it("is 100 with no issues and weights sum to 100", () => {
    assert.equal(Object.values(CATEGORY_WEIGHTS).reduce((a, b) => a + b, 0), 100);
    assert.equal(computeHealthScore([], 10).score, 100);
  });

  it("penalises by severity weight × share of pages affected", () => {
    // high (35) on 5 of 10 pages in on_page (weight 20) → penalty 17.5% → 20 × 0.825 = 16.5 points lost 3.5
    const issues = Array.from({ length: 5 }, (_, i) => ({ issue_type: "title_missing", category: "on_page" as const, severity: "high" as const, url: `https://a.com/${i}` }));
    const r = computeHealthScore(issues, 10);
    const onPage = r.categories.find((c) => c.category === "on_page");
    assert.equal(onPage?.penaltyPct, 17.5);
    assert.equal(onPage?.points, 16.5);
    assert.equal(r.score, 97); // 96.5 rounded
  });

  it("caps a category's penalty at its weight", () => {
    const issues = ["a", "b", "c"].map((t) => ({ issue_type: `x_${t}`, category: "indexability" as const, severity: "critical" as const, url: null }));
    const r = computeHealthScore(issues, 5);
    const cat = r.categories.find((c) => c.category === "indexability");
    assert.equal(cat?.penaltyPct, 100);
    assert.equal(cat?.points, 0);
    assert.equal(r.score, 75);
  });

  it("scores an issue type at its worst severity", () => {
    const issues = [
      { issue_type: "thin_content", category: "content" as const, severity: "low" as const, url: "https://a.com/1" },
      { issue_type: "thin_content", category: "content" as const, severity: "high" as const, url: "https://a.com/2" },
    ];
    const t = computeHealthScore(issues, 2).categories.find((c) => c.category === "content")?.byType[0];
    assert.equal(t?.severity, "high");
    assert.equal(t?.affectedRatio, 1);
  });

  it("grades scores", () => {
    assert.deepEqual(scoreGrade(92), { grade: "A", label: "Excellent" });
    assert.equal(scoreGrade(60).grade, "C");
    assert.equal(scoreGrade(10).grade, "E");
  });
});
