/**
 * Crawl orchestrator: discovers URLs from the home page and sitemaps, fetches them
 * politely (robots.txt, global request spacing, concurrency cap), probes external
 * links / images / host variants, runs the analyzer, persists pages, links and
 * issues (fingerprint upsert with auto-resolution) and computes the health score.
 */
import { config } from "../../config.js";
import { sha1 } from "../../core/crypto.js";
import { setDataSource } from "../../core/datasources.js";
import { createLimiter, sleep } from "../../core/http.js";
import type { Db } from "../../db/index.js";
import { insert, insertMany, nowIso, parseJson, toJson, update } from "../../db/helpers.js";
import { resolveMissingRecommendations, upsertRecommendation } from "../recommendations/service.js";
import { analyze, evaluateSiteChecks, hostOf, isStagingHost, sameUrl } from "./analyzer.js";
import { ISSUE_CATALOG, renderFix, type Severity } from "./catalog.js";
import { fetchPage, probeResource, type FetchResult } from "./fetcher.js";
import { isSameSite, normalizeUrl, parseHtml, parseSitemapXml } from "./parser.js";
import { crawlDelayFor, isAllowed, parseRobots, type RobotsInfo } from "./robots.js";
import { computeHealthScore, scoreGrade } from "./score.js";
import { buildAllowlist, checkGrammar, checkSpelling } from "./spelling.js";
import type { CrawlContext, CrawlSettings, FoundVia, PageRecord, ProbeResult, RaisedIssue, SiteCheck, SitemapInfo } from "./types.js";

export interface ProjectRow {
  id: number;
  name: string;
  domain: string;
  base_url: string;
  timezone: string;
  brand_terms: string;
  settings: string;
}

export interface CrawlProgress {
  crawlId: number;
  projectId: number;
  status: "running" | "finishing" | "cancelling";
  phase: string;
  pagesCrawled: number;
  queued: number;
  discovered: number;
  startedAt: string;
}

export interface CrawlOutcome {
  crawlId: number;
  status: "completed" | "blocked" | "cancelled" | "failed";
  pagesCrawled: number;
  issues: number;
  healthScore: number | null;
  blocked: boolean;
  error?: string;
}

const RESOURCE_EXT = /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|mp4|mp3|avi|mov|jpe?g|png|gif|webp|svg|ico|bmp|tiff?|css|js|json|xml|txt|woff2?|ttf|eot|csv)(\?|$)/i;
const DEFAULT_EXCLUDES = ["/wp-admin", "/wp-json", "/wp-login", "replytocom=", "/feed/", "/xmlrpc.php", "?s=", "add-to-cart", "/wp-content/uploads/", "/wp-includes/", "/cdn-cgi/", "share=", "/embed/"];
const DEFAULT_PRODUCT_PATHS = ["onecheckout", "paypos", "paylink", "1bill", "raastpay", "apple-pay", "payment-gateway"];
const LINK_ROW_CAP = 25000;

const active = new Map<number, { cancelled: boolean; progress: CrawlProgress }>();

export function getActiveCrawls(): CrawlProgress[] {
  return [...active.values()].map((a) => a.progress);
}

export function getActiveCrawlForProject(projectId: number): CrawlProgress | null {
  for (const a of active.values()) if (a.progress.projectId === projectId) return a.progress;
  return null;
}

export function cancelCrawl(crawlId: number): boolean {
  const a = active.get(crawlId);
  if (!a) return false;
  a.cancelled = true;
  a.progress.status = "cancelling";
  return true;
}

export function resolveCrawlSettings(project: ProjectRow, overrides: Partial<CrawlSettings> = {}): CrawlSettings {
  const s = parseJson<Record<string, unknown>>(project.settings, {});
  const crawler = (s.crawler ?? {}) as Partial<CrawlSettings>;
  const root = hostOf(project.base_url).replace(/^www\./, "");
  const brand = parseJson<string[]>(project.brand_terms, []);
  const pick = <K extends keyof CrawlSettings>(k: K, dflt: CrawlSettings[K]): CrawlSettings[K] =>
    (overrides[k] ?? crawler[k] ?? dflt) as CrawlSettings[K];
  return {
    maxPages: Math.max(1, Math.min(5000, Number(pick("maxPages", config.CRAWLER_MAX_PAGES)))),
    concurrency: Math.max(1, Math.min(8, Number(pick("concurrency", config.CRAWLER_CONCURRENCY)))),
    delayMs: Math.max(100, Number(pick("delayMs", config.CRAWLER_DELAY_MS))),
    timeoutMs: Math.max(5000, Number(pick("timeoutMs", config.CRAWLER_TIMEOUT_MS))),
    userAgent: String(pick("userAgent", config.CRAWLER_USER_AGENT)),
    checkExternalLinks: Boolean(pick("checkExternalLinks", true)),
    checkImages: Boolean(pick("checkImages", true)),
    spellCheck: Boolean(pick("spellCheck", true)),
    stagingHosts: pick("stagingHosts", [`uat.${root}`, `staging.${root}`, `dev.${root}`, `test.${root}`]),
    legacyDomains: pick("legacyDomains", (s.legacyDomains as string[] | undefined) ?? []),
    legacyTerms: pick("legacyTerms", (s.legacyTerms as string[] | undefined) ?? []),
    allowlist: pick("allowlist", [...((s.spellingAllowlist as string[] | undefined) ?? []), ...brand]),
    excludePatterns: pick("excludePatterns", DEFAULT_EXCLUDES),
    productPaths: pick("productPaths", (s.productPaths as string[] | undefined) ?? DEFAULT_PRODUCT_PATHS),
    maxExternalProbes: Number(pick("maxExternalProbes", 200)),
    maxImageProbes: Number(pick("maxImageProbes", 300)),
  };
}

function makeGate(minIntervalMs: number) {
  let next = 0;
  return async () => {
    const now = Date.now();
    const wait = Math.max(0, next - now);
    next = Math.max(now, next) + minIntervalMs;
    if (wait > 0) await sleep(wait);
  };
}

function newRecord(url: string, depth: number, via: FoundVia): PageRecord {
  return {
    url,
    finalUrl: url,
    status: null,
    chain: [],
    headers: {},
    contentType: "",
    responseMs: 0,
    bytes: 0,
    error: null,
    wafBlocked: false,
    redirectLoop: false,
    isRedirect: false,
    parsed: null,
    depth,
    foundVia: via,
    inSitemap: false,
    inlinks: new Set(),
    isHtml: false,
    robotsAllowed: true,
    spelling: [],
    grammar: [],
    imagesLarge: [],
    imagesBroken: [],
    isIndexable: false,
    indexabilityReason: null,
  };
}

function applyFetch(rec: PageRecord, res: FetchResult): void {
  rec.finalUrl = res.finalUrl;
  rec.status = res.status;
  rec.chain = res.chain;
  rec.headers = res.headers;
  rec.contentType = res.contentType;
  rec.responseMs = res.ms;
  rec.bytes = res.bytes;
  rec.error = res.error;
  rec.wafBlocked = res.wafBlocked;
  rec.redirectLoop = res.redirectLoop;
  rec.isHtml = /text\/html|application\/xhtml\+xml/i.test(res.contentType) || (!res.contentType && /^\s*<!doctype html|<html/i.test(res.body.slice(0, 500)));
}

function computeIndexability(rec: PageRecord): void {
  if (!rec.robotsAllowed) return set(false, "robots_blocked");
  if (rec.status !== 200) return set(false, "non_200");
  if (!rec.isHtml) return set(false, "non_html");
  if (rec.isRedirect) return set(false, "redirect");
  const directives = `${rec.parsed?.metaRobots ?? ""} ${rec.headers["x-robots-tag"] ?? ""}`;
  if (/\bnoindex\b/i.test(directives)) return set(false, "noindex");
  const canon = rec.parsed?.canonicals[0];
  if (canon && !sameUrl(canon, rec.finalUrl)) return set(false, "canonicalised");
  return set(true, null);
  function set(ok: boolean, reason: string | null) {
    rec.isIndexable = ok;
    rec.indexabilityReason = reason;
  }
}

function toProbe(url: string, res: FetchResult): ProbeResult {
  let noindex = /\bnoindex\b/i.test(res.headers["x-robots-tag"] ?? "");
  let title: string | null = null;
  if (res.body && /text\/html/i.test(res.contentType)) {
    const m = res.body.match(/<meta[^>]+name=["']robots["'][^>]+content=["']([^"']+)["']/i) ?? res.body.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']robots["']/i);
    if (m && /\bnoindex\b/i.test(m[1])) noindex = true;
    const t = res.body.match(/<title[^>]*>([^<]*)<\/title>/i);
    title = t ? t[1].replace(/\s+/g, " ").trim().slice(0, 200) : null;
  }
  return { url, status: res.status, finalUrl: res.finalUrl, chain: res.chain, error: res.error, wafBlocked: res.wafBlocked, headers: res.headers, noindex, title };
}

export interface RunCrawlOptions {
  crawlId?: number;
  triggeredBy?: string;
  mode?: "full" | "quick";
  settings?: Partial<CrawlSettings>;
  log?: (msg: string) => void;
}

export async function runCrawl(db: Db, project: ProjectRow, opts: RunCrawlOptions = {}): Promise<CrawlOutcome> {
  const log = opts.log ?? (() => undefined);
  const mode = opts.mode ?? "full";
  const settings = resolveCrawlSettings(project, {
    ...(opts.settings ?? {}),
    ...(mode === "quick" ? { maxPages: Math.min(50, opts.settings?.maxPages ?? 50), checkExternalLinks: false, checkImages: false } : {}),
  });
  const startedAt = nowIso();
  const baseUrl = project.base_url.replace(/\/$/, "");
  const siteHost = hostOf(baseUrl);
  const origin = new URL(baseUrl).origin;

  let crawlId = opts.crawlId ?? 0;
  if (!crawlId) {
    crawlId = await insert(db, "crawls", {
      project_id: project.id,
      status: "running",
      mode,
      started_at: startedAt,
      config: toJson(settings),
      triggered_by: opts.triggeredBy ?? "manual",
      created_at: startedAt,
    });
  } else {
    await update(db, "crawls", { status: "running", started_at: startedAt, config: toJson(settings), mode }, "id = ?", [crawlId]);
  }
  const state = { cancelled: false, progress: { crawlId, projectId: project.id, status: "running" as CrawlProgress["status"], phase: "starting", pagesCrawled: 0, queued: 0, discovered: 0, startedAt } };
  active.set(crawlId, state);

  const fetchOpts = { userAgent: settings.userAgent, timeoutMs: settings.timeoutMs };
  const gate = makeGate(settings.delayMs);
  const siteFetch = async (url: string, extra: Partial<Parameters<typeof fetchPage>[1]> = {}) => {
    await gate();
    return fetchPage(url, { ...fetchOpts, ...extra });
  };

  const pages = new Map<string, PageRecord>();
  const depthMap = new Map<string, number>();
  const enqueued = new Set<string>();
  const queue: Array<{ url: string; depth: number; via: FoundVia }> = [];
  const externalLinks = new Set<string>();
  const internalResources = new Set<string>();
  const linkRows: Array<Record<string, unknown>> = [];
  const sitemapUrls = new Set<string>();
  const sitemaps: SitemapInfo[] = [];
  let robots: RobotsInfo | null = null;
  let wafBlocked = false;
  let wafHits = 0;
  let fetched = 0;

  const enqueue = (url: string, depth: number, via: FoundVia) => {
    if (enqueued.has(url)) {
      depthMap.set(url, Math.min(depthMap.get(url) ?? depth, depth));
      return;
    }
    enqueued.add(url);
    depthMap.set(url, depth);
    queue.push({ url, depth, via });
  };
  const shouldCrawl = (url: string) => {
    if (!isSameSite(url, siteHost)) return false;
    if (settings.excludePatterns.some((p) => p && url.includes(p))) return false;
    if (RESOURCE_EXT.test(url)) return false;
    return true;
  };
  const addInlink = (to: string, from: string, fromDepth: number) => {
    const rec = pages.get(to);
    if (rec) rec.inlinks.add(from);
    else {
      const pending = pendingInlinks.get(to) ?? new Set<string>();
      pending.add(from);
      pendingInlinks.set(to, pending);
    }
    depthMap.set(to, Math.min(depthMap.get(to) ?? Infinity, fromDepth + 1));
  };
  const pendingInlinks = new Map<string, Set<string>>();

  const progress = (phase: string) => {
    state.progress.phase = phase;
    state.progress.pagesCrawled = fetched;
    state.progress.queued = queue.length;
    state.progress.discovered = enqueued.size;
  };

  try {
    // ------------------------------------------------------------ robots.txt
    progress("robots.txt");
    const robotsRes = await siteFetch(`${origin}/robots.txt`);
    if (robotsRes.wafBlocked) {
      wafHits++;
      robots = parseRobots("", robotsRes.requestedUrl, null);
      robots.fetchError = "Bot protection challenge served for robots.txt";
    } else if (robotsRes.status === 200) {
      robots = parseRobots(robotsRes.body, robotsRes.requestedUrl, 200);
    } else {
      robots = parseRobots("", robotsRes.requestedUrl, robotsRes.status || null);
      robots.fetchError = robotsRes.error;
    }
    log(`robots.txt: HTTP ${robotsRes.status}${robotsRes.wafBlocked ? " (challenge)" : ""}, ${robots.sitemaps.length} sitemap(s) declared`);

    // ------------------------------------------------------------ sitemaps
    progress("sitemaps");
    const sitemapCandidates = [...new Set([...robots.sitemaps, `${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`, `${origin}/wp-sitemap.xml`, `${origin}/sitemap-index.xml`])];
    const seenSitemaps = new Set<string>();
    const sitemapQueue = [...sitemapCandidates];
    while (sitemapQueue.length && seenSitemaps.size < 25 && !state.cancelled) {
      const smUrl = sitemapQueue.shift() as string;
      if (seenSitemaps.has(smUrl) || !isSameSite(smUrl, siteHost)) continue;
      seenSitemaps.add(smUrl);
      const res = await siteFetch(smUrl, { maxBodyBytes: 10_000_000 });
      if (res.wafBlocked) {
        wafHits++;
        sitemaps.push({ url: smUrl, status: res.status, valid: false, urlCount: 0, childCount: 0, error: "Bot protection challenge served" });
        continue;
      }
      if (res.status !== 200) {
        // Only record declared sitemaps and the primary default as failures; other guesses are silent.
        if (robots.sitemaps.includes(smUrl) || smUrl === `${origin}/sitemap.xml`) sitemaps.push({ url: smUrl, status: res.status, valid: false, urlCount: 0, childCount: 0, error: res.error ?? `HTTP ${res.status}` });
        continue;
      }
      const parsed = parseSitemapXml(res.body);
      sitemaps.push({ url: smUrl, status: res.status, valid: parsed.valid, urlCount: parsed.urls.length, childCount: parsed.sitemaps.length, error: parsed.valid ? null : "Not valid sitemap XML" });
      for (const child of parsed.sitemaps) sitemapQueue.push(child);
      for (const u of parsed.urls) {
        const n = normalizeUrl(u.loc);
        if (n && isSameSite(n, siteHost)) sitemapUrls.add(n);
      }
    }
    log(`sitemaps: ${sitemaps.filter((s) => s.valid).length} valid, ${sitemapUrls.size} URL(s)`);

    // ------------------------------------------------------------ seeds
    const home = normalizeUrl(`${baseUrl}/`) ?? `${baseUrl}/`;
    enqueue(home, 0, "seed");
    for (const u of sitemapUrls) if (shouldCrawl(u)) enqueue(u, 95, "sitemap");

    // ------------------------------------------------------------ main crawl loop
    progress("crawling");
    const abortIfBlocked = () => {
      if (wafHits >= 3 && fetched <= 3) {
        wafBlocked = true;
        state.cancelled = true;
      }
    };

    const processUrl = async (item: { url: string; depth: number; via: FoundVia }) => {
      const rec = newRecord(item.url, item.depth, item.via);
      rec.inSitemap = sitemapUrls.has(item.url);
      const pend = pendingInlinks.get(item.url);
      if (pend) {
        for (const f of pend) rec.inlinks.add(f);
        pendingInlinks.delete(item.url);
      }
      pages.set(item.url, rec);
      if (!isAllowed(robots, item.url, settings.userAgent)) {
        rec.robotsAllowed = false;
        return;
      }
      fetched++;
      const res = await siteFetch(item.url, { maxBodyBytes: 3_000_000 });
      applyFetch(rec, res);
      if (res.wafBlocked) {
        wafHits++;
        abortIfBlocked();
        return;
      }
      const finalNorm = normalizeUrl(res.finalUrl) ?? res.finalUrl;
      let target = rec;
      if (finalNorm !== item.url) {
        rec.isRedirect = true;
        if (isSameSite(finalNorm, siteHost)) {
          const existing = pages.get(finalNorm);
          if (existing) target = existing;
          else {
            target = newRecord(finalNorm, item.depth, "redirect");
            applyFetch(target, res);
            target.chain = [];
            target.inSitemap = sitemapUrls.has(finalNorm);
            pages.set(finalNorm, target);
            enqueued.add(finalNorm);
            depthMap.set(finalNorm, Math.min(depthMap.get(finalNorm) ?? Infinity, item.depth));
          }
          for (const f of rec.inlinks) target.inlinks.add(f);
        } else {
          return; // redirected off-site: nothing more to analyse
        }
      }
      if (target.parsed || res.status !== 200 || !rec.isHtml || !res.body) return;
      const parsed = parseHtml(res.body, res.finalUrl, siteHost);
      target.parsed = parsed;
      const depth = depthMap.get(target.url) ?? item.depth;
      for (const l of parsed.links) {
        if (l.isInternal) {
          const n = normalizeUrl(l.href);
          if (!n || n === target.url) continue;
          addInlink(n, target.url, depth);
          if (shouldCrawl(n)) enqueue(n, depth + 1, "link");
          else if (RESOURCE_EXT.test(n) && !settings.excludePatterns.some((p) => p && n.includes(p))) internalResources.add(n);
        } else externalLinks.add(l.href);
        if (linkRows.length < LINK_ROW_CAP) {
          linkRows.push({ from_url: target.url, to_url: l.href, anchor: l.anchor || null, rel: l.rel, is_internal: l.isInternal ? 1 : 0 });
        }
      }
      for (const cnl of parsed.canonicals) {
        const n = normalizeUrl(cnl);
        if (n && n !== target.url && isSameSite(n, siteHost) && shouldCrawl(n)) enqueue(n, depth, "canonical");
      }
    };

    let inFlight = 0;
    let lastDbProgress = Date.now();
    const worker = async () => {
      for (;;) {
        if (state.cancelled) return;
        if (fetched >= settings.maxPages) return;
        const item = queue.shift();
        if (!item) {
          if (inFlight === 0) return;
          await sleep(50);
          continue;
        }
        inFlight++;
        try {
          await processUrl(item);
        } catch (err) {
          log(`error on ${item.url}: ${err instanceof Error ? err.message : String(err)}`);
          const rec = pages.get(item.url);
          if (rec) {
            rec.status = rec.status ?? 0;
            rec.error = rec.error ?? (err instanceof Error ? err.message : String(err));
          }
        } finally {
          inFlight--;
          progress("crawling");
          if (Date.now() - lastDbProgress > 3000) {
            lastDbProgress = Date.now();
            await update(db, "crawls", { pages_crawled: fetched, urls_discovered: enqueued.size }, "id = ?", [crawlId]).catch(() => undefined);
          }
        }
      }
    };
    const robotsDelay = crawlDelayFor(robots, settings.userAgent);
    if (robotsDelay && robotsDelay * 1000 > settings.delayMs) log(`robots.txt crawl-delay ${robotsDelay}s honoured`);
    const effectiveGate = robotsDelay && robotsDelay * 1000 > settings.delayMs ? makeGate(robotsDelay * 1000) : null;
    const workers = Array.from({ length: settings.concurrency }, () =>
      (async () => {
        if (effectiveGate) await effectiveGate();
        await worker();
      })(),
    );
    await Promise.all(workers);
    const truncated = queue.length > 0 && !state.cancelled;
    log(`crawl loop done: ${fetched} fetched, ${pages.size} records, ${queue.length} left in queue${wafBlocked ? " (blocked by WAF)" : ""}`);

    // Pages that were only discovered (queue leftovers) are not analysed; record how many for the summary.
    const notCrawled = queue.length;

    // ------------------------------------------------------------ resources / external / images
    const externalStatus = new Map<string, ProbeResult>();
    if (!wafBlocked && !state.cancelled) {
      progress("internal resources");
      const resources = [...internalResources].slice(0, 100);
      for (const r of resources) {
        const rec = newRecord(r, depthMap.get(r) ?? 99, "resource");
        const pend = pendingInlinks.get(r);
        if (pend) for (const f of pend) rec.inlinks.add(f);
        if (!isAllowed(robots, r, settings.userAgent)) {
          rec.robotsAllowed = false;
          pages.set(r, rec);
          continue;
        }
        await gate();
        const pr = await probeResource(r, fetchOpts);
        rec.status = pr.status;
        rec.finalUrl = pr.finalUrl;
        rec.contentType = pr.contentType;
        rec.bytes = pr.bytes;
        rec.error = pr.error;
        pages.set(r, rec);
      }

      if (settings.checkExternalLinks && externalLinks.size) {
        progress("external links");
        const list = [...externalLinks].slice(0, settings.maxExternalProbes);
        const limit = createLimiter(4);
        const extGate = makeGate(150);
        await Promise.all(
          list.map((u) =>
            limit(async () => {
              await extGate();
              const pr = await probeResource(u, { ...fetchOpts, timeoutMs: Math.min(settings.timeoutMs, 15000) });
              externalStatus.set(u, { url: u, status: pr.status, finalUrl: pr.finalUrl, chain: [], error: pr.error, wafBlocked: false, headers: {}, noindex: false, title: null });
            }),
          ),
        );
        log(`external links probed: ${list.length}`);
      }

      if (settings.checkImages) {
        progress("images");
        const imageOwners = new Map<string, PageRecord[]>();
        for (const p of pages.values()) {
          if (!p.parsed || p.isRedirect) continue;
          for (const img of p.parsed.images) {
            if (!/^https?:/i.test(img.src)) continue;
            const arr = imageOwners.get(img.src) ?? [];
            arr.push(p);
            imageOwners.set(img.src, arr);
          }
        }
        const imgs = [...imageOwners.keys()].slice(0, settings.maxImageProbes);
        const limit = createLimiter(4);
        const extGate = makeGate(150);
        await Promise.all(
          imgs.map((src) =>
            limit(async () => {
              const onSite = isSameSite(src, siteHost) || isStagingHost(hostOf(src), { siteHost, settings } as CrawlContext);
              if (onSite) await gate();
              else await extGate();
              const pr = await probeResource(src, { ...fetchOpts, timeoutMs: Math.min(settings.timeoutMs, 15000) });
              for (const owner of imageOwners.get(src) ?? []) {
                if (pr.status >= 400) owner.imagesBroken.push({ src, status: pr.status });
                else if (pr.bytes > 300 * 1024) owner.imagesLarge.push({ src, bytes: pr.bytes });
              }
            }),
          ),
        );
        log(`images probed: ${imgs.length}`);
      }
    }

    // ------------------------------------------------------------ site probes
    progress("site checks");
    const homeRec = pages.get(home);
    const siteProbes = {
      httpRedirect: null as ProbeResult | null,
      altHost: null as ProbeResult | null,
      stagingHosts: [] as ProbeResult[],
      legacyDomains: [] as ProbeResult[],
      // Only trust headers from a real 200 response; a challenge page has the CDN's headers, not the site's.
      homepageHeaders: homeRec && homeRec.status === 200 && !homeRec.wafBlocked ? homeRec.headers : {},
    };
    if (!state.cancelled || wafBlocked) {
      const httpUrl = `http://${siteHost}/`;
      siteProbes.httpRedirect = toProbe(httpUrl, await siteFetch(httpUrl, { maxRedirects: 6, maxBodyBytes: 200_000 }));
      const alt = siteHost.startsWith("www.") ? siteHost.slice(4) : `www.${siteHost}`;
      const altUrl = `https://${alt}/`;
      siteProbes.altHost = toProbe(altUrl, await siteFetch(altUrl, { maxRedirects: 6, maxBodyBytes: 200_000 }));
      for (const h of settings.stagingHosts) {
        if (!h || h === siteHost) continue;
        const u = `https://${h}/`;
        siteProbes.stagingHosts.push(toProbe(u, await siteFetch(u, { maxRedirects: 4, maxBodyBytes: 300_000, timeoutMs: Math.min(settings.timeoutMs, 15000) })));
      }
      for (const d of settings.legacyDomains) {
        if (!d) continue;
        const u = `https://${d}/`;
        await sleep(settings.delayMs);
        siteProbes.legacyDomains.push(toProbe(u, await fetchPage(u, { ...fetchOpts, maxRedirects: 6, maxBodyBytes: 200_000, timeoutMs: Math.min(settings.timeoutMs, 15000) })));
      }
    }

    // ------------------------------------------------------------ spelling / grammar / indexability
    progress("content checks");
    const allowlist = buildAllowlist([...settings.allowlist, siteHost, siteHost.replace(/\./g, " ")]);
    for (const rec of pages.values()) {
      computeIndexability(rec);
      if (!settings.spellCheck || !rec.parsed || rec.isRedirect || rec.status !== 200) continue;
      const p = rec.parsed;
      rec.spelling = [
        ...(await checkSpelling(p.title ?? "", "title", allowlist, 5)),
        ...(await checkSpelling(p.metaDescriptions[0] ?? "", "meta_description", allowlist, 5)),
        ...(await checkSpelling(p.headings.map((h) => h.text).join(". "), "heading", allowlist, 10)),
        ...(await checkSpelling(p.text.slice(0, 8000), "body", allowlist, 15)),
      ];
      rec.grammar = [...checkGrammar(p.title ?? "", "title"), ...checkGrammar(p.metaDescriptions[0] ?? "", "meta_description"), ...checkGrammar(p.text.slice(0, 8000), "body")];
    }
    for (const rec of pages.values()) rec.depth = Math.min(rec.depth, depthMap.get(rec.url) ?? rec.depth);

    // ------------------------------------------------------------ analyse
    progress("analysing");
    const ctx: CrawlContext = { siteHost, baseUrl, pages, robots, sitemaps, sitemapUrls, externalLinkStatus: externalStatus, siteProbes, wafBlocked, settings };
    const issues = analyze(ctx);
    const checks = evaluateSiteChecks(ctx);

    // ------------------------------------------------------------ persist
    progress("saving");
    state.progress.status = "finishing";
    const now = nowIso();
    const contentPages = [...pages.values()].filter((p) => p.status === 200 && p.isHtml && !p.isRedirect && !p.wafBlocked);
    await db.transaction(async (tx) => {
      const pageRows = [...pages.values()].map((p) => pageRow(p, crawlId, project.id, now));
      await insertMany(tx, "pages", pageRows);
      if (linkRows.length) {
        const toUrls = new Map<string, PageRecord>();
        for (const p of pages.values()) toUrls.set(p.url, p);
        await insertMany(
          tx,
          "links",
          linkRows.map((l) => {
            const t = toUrls.get(normalizeUrl(String(l.to_url)) ?? String(l.to_url));
            const ext = externalStatus.get(String(l.to_url));
            return { crawl_id: crawlId, project_id: project.id, ...l, status_code: t?.status ?? ext?.status ?? null, final_url: t?.finalUrl ?? ext?.finalUrl ?? null, created_at: now };
          }),
        );
      }
    });
    const persisted = await persistIssues(db, project.id, crawlId, issues, now);
    const fullCrawl = !wafBlocked && !state.cancelled && contentPages.length >= 5;
    let autoResolved = 0;
    if (fullCrawl) {
      const res = await db.run(
        "UPDATE issues SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE project_id = ? AND status IN ('open', 'in_progress') AND crawl_id <> ?",
        [now, now, project.id, crawlId],
      );
      autoResolved = res.changes;
    }

    // ------------------------------------------------------------ score & summary
    const scoreRows = await db.all<{ issue_type: string; category: string; severity: Severity; url: string | null }>(
      "SELECT issue_type, category, severity, url FROM issues WHERE project_id = ? AND crawl_id = ? AND status <> 'ignored'",
      [project.id, crawlId],
    );
    const breakdown = computeHealthScore(scoreRows.map((r) => ({ ...r, category: r.category as never })), contentPages.length);
    const healthScore = contentPages.length > 0 ? breakdown.score : null;
    const statusCounts: Record<string, number> = {};
    for (const p of pages.values()) {
      const k = p.status === null ? (p.robotsAllowed ? "unfetched" : "robots_blocked") : p.wafBlocked ? "challenge" : String(p.status);
      statusCounts[k] = (statusCounts[k] ?? 0) + 1;
    }
    const indexabilityReasons: Record<string, number> = {};
    for (const p of pages.values()) if (!p.isIndexable) indexabilityReasons[p.indexabilityReason ?? "unknown"] = (indexabilityReasons[p.indexabilityReason ?? "unknown"] ?? 0) + 1;
    const typeCounts = new Map<string, number>();
    for (const r of scoreRows) typeCounts.set(r.issue_type, (typeCounts.get(r.issue_type) ?? 0) + 1);
    const topIssueTypes = [...typeCounts]
      .map(([type, count]) => ({ type, count, title: ISSUE_CATALOG[type]?.title ?? type, severity: ISSUE_CATALOG[type]?.severity ?? "low", category: ISSUE_CATALOG[type]?.category ?? "technical" }))
      .sort((a, b) => sevRank(a.severity) - sevRank(b.severity) || b.count - a.count);
    const avgResponse = contentPages.length ? Math.round(contentPages.reduce((s, p) => s + p.responseMs, 0) / contentPages.length) : null;
    const finishedAt = nowIso();
    const finalStatus: CrawlOutcome["status"] = wafBlocked ? "blocked" : state.cancelled ? "cancelled" : "completed";
    const summary = {
      status: finalStatus,
      startedAt,
      finishedAt,
      durationMs: new Date(finishedAt).getTime() - new Date(startedAt).getTime(),
      pagesFetched: fetched,
      records: pages.size,
      htmlPages: contentPages.length,
      indexablePages: contentPages.filter((p) => p.isIndexable).length,
      indexabilityReasons,
      statusCounts,
      redirects: [...pages.values()].filter((p) => p.chain.length > 0).length,
      broken: [...pages.values()].filter((p) => (p.status ?? 0) >= 400 && !p.wafBlocked).length,
      externalChecked: externalStatus.size,
      externalBroken: [...externalStatus.values()].filter((e) => e.status >= 400 && ![401, 403, 405, 429, 999].includes(e.status)).length,
      sitemaps,
      sitemapUrlCount: sitemapUrls.size,
      sitemapUrlsNotCrawled: [...sitemapUrls].filter((u) => !pages.has(u)).length,
      notCrawled,
      truncated,
      robots: robots ? { status: robots.status, sitemaps: robots.sitemaps, blockedAgents: robots.blockedAgents, groups: robots.groups.length, error: robots.fetchError } : null,
      wafBlocked,
      checks,
      bySeverity: breakdown.bySeverity,
      categories: breakdown.categories.map((c) => ({ category: c.category, label: c.label, weight: c.weight, points: c.points, penaltyPct: c.penaltyPct, issues: c.issues })),
      topIssueTypes: topIssueTypes.slice(0, 25),
      avgResponseMs: avgResponse,
      issuesCreated: persisted.created,
      issuesUpdated: persisted.updated,
      issuesReopened: persisted.reopened,
      issuesAutoResolved: autoResolved,
      grade: healthScore === null ? null : scoreGrade(healthScore),
      settings: { maxPages: settings.maxPages, concurrency: settings.concurrency, delayMs: settings.delayMs, checkExternalLinks: settings.checkExternalLinks, checkImages: settings.checkImages, spellCheck: settings.spellCheck, userAgent: settings.userAgent },
    };
    await update(
      db,
      "crawls",
      {
        status: finalStatus,
        finished_at: finishedAt,
        pages_crawled: fetched,
        urls_discovered: enqueued.size,
        issues_count: scoreRows.length,
        health_score: healthScore,
        score_breakdown: toJson(breakdown),
        summary: toJson(summary),
        error: wafBlocked ? "Blocked by bot protection (Cloudflare challenge). Add a WAF skip rule for the audit user agent and re-run." : null,
      },
      "id = ?",
      [crawlId],
    );
    await setDataSource(db, project.id, "crawler", wafBlocked ? "partial" : "live", { crawlId, pages: contentPages.length, healthScore, status: finalStatus, finishedAt }, wafBlocked ? "Crawler blocked by Cloudflare challenge" : null);
    await syncCrawlerRecommendations(db, project.id, scoreRows, fullCrawl);
    log(`crawl ${crawlId} ${finalStatus}: ${contentPages.length} HTML pages, ${scoreRows.length} issues, score ${healthScore ?? "n/a"}`);
    return { crawlId, status: finalStatus, pagesCrawled: fetched, issues: scoreRows.length, healthScore, blocked: wafBlocked };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`crawl ${crawlId} failed: ${message}`);
    await update(db, "crawls", { status: "failed", finished_at: nowIso(), error: message, pages_crawled: fetched }, "id = ?", [crawlId]).catch(() => undefined);
    await setDataSource(db, project.id, "crawler", "partial", { crawlId }, message).catch(() => undefined);
    return { crawlId, status: "failed", pagesCrawled: fetched, issues: 0, healthScore: null, blocked: false, error: message };
  } finally {
    active.delete(crawlId);
  }
}

function sevRank(s: string): number {
  return ["critical", "high", "medium", "low"].indexOf(s);
}

function pageRow(p: PageRecord, crawlId: number, projectId: number, now: string): Record<string, unknown> {
  const d = p.parsed;
  return {
    crawl_id: crawlId,
    project_id: projectId,
    url: p.url,
    normalized_url: p.url,
    final_url: p.finalUrl,
    status_code: p.status,
    redirect_chain: toJson(p.chain),
    content_type: p.contentType || null,
    title: d?.title ?? null,
    title_length: d?.title?.length ?? 0,
    title_count: d?.titles.length ?? 0,
    meta_description: d?.metaDescriptions[0] ?? null,
    meta_description_length: d?.metaDescriptions[0]?.length ?? 0,
    meta_description_count: d?.metaDescriptions.length ?? 0,
    canonical: d?.canonicals[0] ?? null,
    canonical_count: d?.canonicals.length ?? 0,
    meta_robots: d?.metaRobots ?? null,
    x_robots_tag: p.headers["x-robots-tag"] ?? null,
    h1: toJson(d?.h1 ?? []),
    h2: toJson(d?.h2 ?? []),
    heading_outline: toJson(d?.headings ?? []),
    word_count: d?.wordCount ?? 0,
    text_hash: d?.textHash ?? null,
    images_total: d?.images.length ?? 0,
    images_missing_alt: toJson((d?.images ?? []).filter((i) => !i.alt || !i.alt.trim()).map((i) => i.src).slice(0, 50)),
    images_large: toJson(p.imagesLarge.slice(0, 50)),
    internal_links: toJson((d?.links ?? []).filter((l) => l.isInternal).map((l) => ({ href: l.href, anchor: l.anchor, nav: l.isNav })).slice(0, 300)),
    external_links: toJson((d?.links ?? []).filter((l) => !l.isInternal).map((l) => ({ href: l.href, anchor: l.anchor, rel: l.rel })).slice(0, 200)),
    inlinks_count: p.inlinks.size,
    depth: Number.isFinite(p.depth) ? Math.min(p.depth, 99) : 99,
    response_ms: p.responseMs || null,
    bytes: p.bytes || null,
    json_ld: toJson((d?.jsonLd ?? []).map((j) => ({ types: j.types, valid: j.valid }))),
    hreflang: toJson(d?.hreflang ?? []),
    viewport: d?.viewport ?? null,
    lang: d?.lang ?? null,
    og_tags: toJson(d?.og ?? {}),
    is_indexable: p.isIndexable ? 1 : 0,
    indexability_reason: p.indexabilityReason,
    in_sitemap: p.inSitemap ? 1 : 0,
    found_via: p.foundVia,
    spelling: toJson(p.spelling.slice(0, 40)),
    flags: toJson({
      isRedirect: p.isRedirect,
      wafBlocked: p.wafBlocked,
      robotsAllowed: p.robotsAllowed,
      error: p.error,
      htmlBytes: d?.htmlBytes ?? null,
      scriptCount: d?.scriptCount ?? null,
      iframeCount: d?.iframeCount ?? null,
      formCount: d?.formCount ?? null,
      mixedContent: d?.mixedContentRefs.length ?? 0,
      grammar: p.grammar.slice(0, 20),
      imagesBroken: p.imagesBroken.slice(0, 20),
      generator: d?.generator ?? [],
    }),
    created_at: now,
  };
}

export function issueFingerprint(type: string, url: string | null, evidenceKey?: string): string {
  return sha1(`${type}|${url ?? ""}|${evidenceKey ?? ""}`);
}

async function persistIssues(db: Db, projectId: number, crawlId: number, issues: RaisedIssue[], now: string): Promise<{ created: number; updated: number; reopened: number }> {
  let created = 0;
  let updated = 0;
  let reopened = 0;
  await db.transaction(async (tx) => {
    for (const issue of issues) {
      const def = ISSUE_CATALOG[issue.type];
      if (!def) continue;
      const fingerprint = issueFingerprint(issue.type, issue.url, issue.evidenceKey);
      const severity = issue.severity ?? def.severity;
      const suggested = renderFix(def, { url: issue.url, ...(issue.fixVars ?? {}) });
      const existing = await tx.get<{ id: number; status: string }>("SELECT id, status FROM issues WHERE project_id = ? AND fingerprint = ?", [projectId, fingerprint]);
      if (existing) {
        const reopen = existing.status === "resolved";
        await tx.run(
          "UPDATE issues SET crawl_id = ?, severity = ?, description = ?, evidence = ?, suggested_fix = ?, last_seen_at = ?, updated_at = ?, status = ?, resolved_at = ? WHERE id = ?",
          [crawlId, severity, issue.description ?? def.description, toJson(issue.evidence), suggested, now, now, reopen ? "open" : existing.status, reopen ? null : undefined, existing.id],
        );
        if (reopen) reopened++;
        else updated++;
        continue;
      }
      await tx.run(
        "INSERT INTO issues (project_id, crawl_id, issue_type, category, severity, url, title, description, evidence, impact, recommendation, effort, suggested_fix, status, fingerprint, first_seen_at, last_seen_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)",
        [projectId, crawlId, issue.type, def.category, severity, issue.url, def.title, issue.description ?? def.description, toJson(issue.evidence), def.impact, def.recommendation, def.effort, suggested, fingerprint, now, now, now, now],
      );
      created++;
    }
  });
  return { created, updated, reopened };
}

async function syncCrawlerRecommendations(db: Db, projectId: number, rows: Array<{ issue_type: string; severity: string; url: string | null }>, fullCrawl: boolean): Promise<void> {
  const byType = new Map<string, { count: number; urls: string[]; severity: string }>();
  for (const r of rows) {
    const e = byType.get(r.issue_type) ?? { count: 0, urls: [], severity: r.severity };
    e.count++;
    if (r.url && e.urls.length < 5) e.urls.push(r.url);
    if (sevRank(r.severity) < sevRank(e.severity)) e.severity = r.severity;
    byType.set(r.issue_type, e);
  }
  const keep: string[] = [];
  for (const [type, e] of byType) {
    const def = ISSUE_CATALOG[type];
    if (!def) continue;
    const fp = `crawler:${type}`;
    keep.push(fp);
    await upsertRecommendation(db, projectId, {
      source: "crawler",
      module: "technical_seo",
      title: e.count > 1 ? `${def.title} (${e.count} URLs)` : def.title,
      detail: def.recommendation,
      evidence: { issueType: type, count: e.count, sampleUrls: e.urls, effort: def.effort },
      priority: e.severity as "critical" | "high" | "medium" | "low",
      expectedImpact: def.impact,
      confidence: "verified",
      fingerprint: fp,
    });
  }
  if (fullCrawl) await resolveMissingRecommendations(db, projectId, "crawler", keep);
}

/** Summary of the latest crawl for dashboards; null when no crawl exists. */
export async function latestCrawl(db: Db, projectId: number) {
  const row = await db.get<Record<string, unknown>>("SELECT * FROM crawls WHERE project_id = ? ORDER BY created_at DESC LIMIT 1", [projectId]);
  if (!row) return null;
  return {
    ...row,
    config: parseJson(row.config, {}),
    score_breakdown: parseJson(row.score_breakdown, null),
    summary: parseJson<Record<string, unknown> | null>(row.summary, null),
  };
}

export type { SiteCheck };
