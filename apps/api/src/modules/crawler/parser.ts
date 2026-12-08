import * as cheerio from "cheerio";
import { sha1 } from "../../core/crypto.js";

export interface ParsedLink {
  href: string;
  anchor: string;
  rel: string | null;
  isInternal: boolean;
  isNav: boolean;
}

export interface ParsedImage {
  src: string;
  alt: string | null;
  width: string | null;
  height: string | null;
  loading: string | null;
}

export interface HeadingNode {
  level: number;
  text: string;
}

export interface ParsedPage {
  titles: string[];
  title: string | null;
  metaDescriptions: string[];
  metaRobots: string | null;
  canonicals: string[];
  viewport: string | null;
  lang: string | null;
  generator: string[];
  og: Record<string, string>;
  hreflang: Array<{ lang: string; href: string }>;
  headings: HeadingNode[];
  h1: string[];
  h2: string[];
  images: ParsedImage[];
  links: ParsedLink[];
  jsonLd: Array<{ types: string[]; valid: boolean; raw: string }>;
  wordCount: number;
  text: string;
  textHash: string;
  scriptCount: number;
  inlineScriptBytes: number;
  iframeCount: number;
  formCount: number;
  hasNoscriptContent: boolean;
  mixedContentRefs: string[];
  htmlBytes: number;
}

export function normalizeUrl(input: string, base?: string): string | null {
  try {
    const u = new URL(input, base);
    if (!/^https?:$/.test(u.protocol)) return null;
    u.hash = "";
    u.hostname = u.hostname.toLowerCase();
    // Drop common tracking parameters
    const drop = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid", "mc_cid", "mc_eid"];
    for (const k of drop) u.searchParams.delete(k);
    if ((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80")) u.port = "";
    return u.toString();
  } catch {
    return null;
  }
}

export function isSameSite(url: string, siteHost: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    const root = siteHost.replace(/^www\./, "");
    return h === root || h === `www.${root}`;
  } catch {
    return false;
  }
}

export function isSubdomainOf(url: string, siteHost: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    const root = siteHost.replace(/^www\./, "");
    return h.endsWith(`.${root}`) && h !== `www.${root}`;
  } catch {
    return false;
  }
}

function clean(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export function parseHtml(html: string, pageUrl: string, siteHost: string): ParsedPage {
  const $ = cheerio.load(html);
  const text = (sel: string) => $(sel).map((_, el) => clean($(el).text())).get();

  const titles = text("head title, title").filter(Boolean);
  const metaDescriptions = $('meta[name="description" i]')
    .map((_, el) => clean($(el).attr("content") ?? ""))
    .get();
  const metaRobots =
    $('meta[name="robots" i], meta[name="googlebot" i]')
      .map((_, el) => $(el).attr("content") ?? "")
      .get()
      .filter(Boolean)
      .join(", ") || null;
  const canonicals = $('link[rel="canonical" i]')
    .map((_, el) => normalizeUrl($(el).attr("href") ?? "", pageUrl) ?? "")
    .get()
    .filter(Boolean);
  const og: Record<string, string> = {};
  $('meta[property^="og:"], meta[name^="twitter:"]').each((_, el) => {
    const k = $(el).attr("property") ?? $(el).attr("name");
    const v = $(el).attr("content");
    if (k && v) og[k] = v;
  });
  const hreflang = $('link[rel="alternate"][hreflang]')
    .map((_, el) => ({ lang: $(el).attr("hreflang") ?? "", href: $(el).attr("href") ?? "" }))
    .get();

  const headings: HeadingNode[] = [];
  $("h1, h2, h3, h4, h5, h6").each((_, el) => {
    const tag = (el as unknown as { tagName: string }).tagName?.toLowerCase() ?? "h6";
    headings.push({ level: Number(tag[1]), text: clean($(el).text()).slice(0, 200) });
  });

  const images: ParsedImage[] = $("img")
    .map((_, el) => {
      const src = $(el).attr("src") ?? $(el).attr("data-src") ?? $(el).attr("data-lazy-src") ?? "";
      const abs = normalizeUrl(src, pageUrl) ?? src;
      return {
        src: abs,
        alt: $(el).attr("alt") ?? null,
        width: $(el).attr("width") ?? null,
        height: $(el).attr("height") ?? null,
        loading: $(el).attr("loading") ?? null,
      };
    })
    .get()
    .filter((i) => i.src && !i.src.startsWith("data:"));

  const links: ParsedLink[] = [];
  $("a[href]").each((_, el) => {
    const hrefRaw = $(el).attr("href") ?? "";
    if (/^(mailto:|tel:|javascript:|#|whatsapp:|sms:)/i.test(hrefRaw.trim()) || hrefRaw.trim() === "") return;
    const href = normalizeUrl(hrefRaw, pageUrl);
    if (!href) return;
    const isNav = $(el).closest("nav, header, footer, [role=navigation]").length > 0;
    links.push({
      href,
      anchor: clean($(el).text() || $(el).attr("aria-label") || $(el).find("img").attr("alt") || "").slice(0, 200),
      rel: $(el).attr("rel") ?? null,
      isInternal: isSameSite(href, siteHost),
      isNav,
    });
  });

  const jsonLd = $('script[type="application/ld+json"]')
    .map((_, el) => {
      const raw = $(el).html() ?? "";
      try {
        const parsed = JSON.parse(raw);
        const nodes = Array.isArray(parsed) ? parsed : parsed["@graph"] ? parsed["@graph"] : [parsed];
        const types = nodes.flatMap((n: Record<string, unknown>) => {
          const t = n["@type"];
          return Array.isArray(t) ? t.map(String) : t ? [String(t)] : [];
        });
        return { types, valid: true, raw: raw.slice(0, 2000) };
      } catch {
        return { types: [], valid: false, raw: raw.slice(0, 2000) };
      }
    })
    .get();

  const scriptCount = $("script[src]").length;
  let inlineScriptBytes = 0;
  $("script:not([src])").each((_, el) => {
    inlineScriptBytes += ($(el).html() ?? "").length;
  });
  const hasNoscriptContent = clean($("noscript").text()).length > 50;

  const mixedContentRefs: string[] = [];
  if (pageUrl.startsWith("https://")) {
    $("[src], link[href]").each((_, el) => {
      const v = $(el).attr("src") ?? $(el).attr("href") ?? "";
      if (/^http:\/\//i.test(v)) mixedContentRefs.push(v);
    });
  }

  // Visible text: strip non-content elements before measuring.
  const $body = cheerio.load(html);
  $body("script, style, noscript, template, svg, nav, header, footer, [aria-hidden=true]").remove();
  const bodyText = clean($body("body").text());
  const wordCount = bodyText ? bodyText.split(/\s+/).length : 0;

  return {
    titles,
    title: titles[0] ?? null,
    metaDescriptions,
    metaRobots,
    canonicals,
    viewport: $('meta[name="viewport" i]').attr("content") ?? null,
    lang: $("html").attr("lang") ?? null,
    generator: $('meta[name="generator" i]')
      .map((_, el) => $(el).attr("content") ?? "")
      .get()
      .filter(Boolean),
    og,
    hreflang,
    headings,
    h1: headings.filter((h) => h.level === 1).map((h) => h.text),
    h2: headings.filter((h) => h.level === 2).map((h) => h.text),
    images,
    links,
    jsonLd,
    wordCount,
    text: bodyText,
    textHash: sha1(bodyText.toLowerCase().replace(/[^a-z0-9 ]/g, "").slice(0, 200000)),
    scriptCount,
    inlineScriptBytes,
    iframeCount: $("iframe").length,
    formCount: $("form").length,
    hasNoscriptContent,
    mixedContentRefs,
    htmlBytes: Buffer.byteLength(html, "utf8"),
  };
}

/** Parses an XML sitemap or sitemap index. */
export function parseSitemapXml(xml: string): { urls: Array<{ loc: string; lastmod: string | null }>; sitemaps: string[]; valid: boolean } {
  const urls: Array<{ loc: string; lastmod: string | null }> = [];
  const sitemaps: string[] = [];
  const trimmed = xml.trim();
  if (!trimmed.startsWith("<")) return { urls, sitemaps, valid: false };
  try {
    const $ = cheerio.load(xml, { xml: true });
    $("sitemapindex > sitemap > loc").each((_, el) => {
      sitemaps.push($(el).text().trim());
    });
    $("urlset > url").each((_, el) => {
      const loc = $(el).find("loc").first().text().trim();
      const lastmod = $(el).find("lastmod").first().text().trim() || null;
      if (loc) urls.push({ loc, lastmod });
    });
    const valid = $("urlset").length > 0 || $("sitemapindex").length > 0;
    return { urls, sitemaps, valid };
  } catch {
    return { urls, sitemaps, valid: false };
  }
}
