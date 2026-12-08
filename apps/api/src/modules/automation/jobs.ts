/**
 * Default job catalogue (Asia/Karachi). Handlers for modules that ship later are
 * resolved lazily from `modules/<name>/service.ts` so the scheduler always starts.
 */
import { defineJob, registerJobHandler, type JobContext } from "./scheduler.js";

export const JOBS = [
  { key: "daily_site_check", name: "Daily site check", description: "Quick crawl of key pages: availability, broken links, redirects and on-page regressions.", cron: "0 9 * * *", group: "daily", retries: 1, providers: [] },
  { key: "gsc_sync", name: "Search Console sync", description: "Pull clicks, impressions, CTR and positions by query, page, country and device.", cron: "10 9 * * *", group: "daily", retries: 2, providers: ["gsc"] },
  { key: "ga4_sync", name: "GA4 sync", description: "Pull organic sessions, engagement and mapped key events.", cron: "20 9 * * *", group: "daily", retries: 2, providers: ["ga4"] },
  { key: "performance_check", name: "Performance check", description: "PageSpeed Insights lab and field data for key pages (mobile and desktop).", cron: "30 9 * * *", group: "daily", retries: 1, providers: ["psi"] },
  { key: "daily_digest", name: "Daily action list", description: "Build the prioritised daily action list and email the summary when SMTP is configured.", cron: "45 9 * * *", group: "daily", retries: 0, providers: ["smtp"] },
  { key: "weekly_full_crawl", name: "Weekly full crawl", description: "Comprehensive technical crawl of the whole site with health score and issue reconciliation.", cron: "0 10 * * 1", group: "weekly", retries: 1, providers: [] },
  { key: "rank_check", name: "Rank tracking", description: "Check positions for tracked keywords (GSC positions, DataForSEO SERPs when configured).", cron: "20 10 * * 1", group: "weekly", retries: 1, providers: ["dataforseo", "gsc"] },
  { key: "keyword_discovery", name: "Keyword opportunity discovery", description: "Find new keyword opportunities from Search Console queries and DataForSEO suggestions.", cron: "30 10 * * 1", group: "weekly", retries: 1, providers: ["dataforseo", "gsc"] },
  { key: "competitor_refresh", name: "Competitor analysis", description: "Refresh competitor domain metrics, ranked keywords and keyword gaps.", cron: "40 10 * * 1", group: "weekly", retries: 1, providers: ["dataforseo"] },
  { key: "backlink_check", name: "Backlink check", description: "Snapshot backlinks and referring domains; detect new, lost and broken links.", cron: "50 10 * * 1", group: "weekly", retries: 1, providers: ["dataforseo"] },
  { key: "ai_visibility_check", name: "AI search visibility sampling", description: "Sample configured merchant questions against available AI engines and record brand mentions.", cron: "0 11 * * 1", group: "weekly", retries: 0, providers: ["gemini"] },
  { key: "content_refresh", name: "Content recommendations refresh", description: "Refresh content gap recommendations and calendar suggestions from fresh keyword and ranking data.", cron: "10 11 * * 1", group: "weekly", retries: 0, providers: ["gemini"] },
  { key: "weekly_report", name: "Weekly SEO report", description: "Compile the weekly report (PDF/Excel), create team assignments and email it when configured.", cron: "30 11 * * 1", group: "weekly", retries: 1, providers: ["smtp", "google_drive"] },
  { key: "monthly_report", name: "Monthly executive report", description: "Executive report with period comparison, product rankings, traffic, conversions and competitor movements; exports PDF and Excel.", cron: "0 9 1 * *", group: "monthly", retries: 1, providers: ["smtp", "google_drive"] },
  { key: "monthly_content_plan", name: "Monthly content plan", description: "Generate next month's content calendar proposals for human review.", cron: "30 9 1 * *", group: "monthly", retries: 0, providers: ["gemini"] },
] as const;

type ServiceModule = Record<string, unknown>;

/** Lazily imports a module service and calls the named export; skips cleanly when the module is not present yet. */
function moduleHandler(moduleName: string, fnName: string) {
  return async (ctx: JobContext) => {
    let mod: ServiceModule;
    try {
      mod = (await import(`../${moduleName}/service.js`)) as ServiceModule;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(message)) {
        ctx.step("module", "skipped", `${moduleName} module is not installed yet`);
        return { skipped: true, reason: "module_pending" };
      }
      throw err;
    }
    const fn = mod[fnName];
    if (typeof fn !== "function") {
      ctx.step("module", "skipped", `${moduleName}.${fnName} is not implemented yet`);
      return { skipped: true, reason: "handler_pending" };
    }
    return (await (fn as (c: JobContext) => Promise<Record<string, unknown> | void>)(ctx)) ?? {};
  };
}

export function registerDefaultJobs(): void {
  for (const j of JOBS) defineJob({ ...j, providers: [...j.providers] });

  registerJobHandler("daily_site_check", async (ctx) => {
    const { runCrawl } = await import("../crawler/crawl.js");
    ctx.step("crawl", "ok", "quick crawl started");
    const result = await runCrawl(ctx.db, ctx.project, { mode: "quick", triggeredBy: `schedule:${ctx.trigger}`, log: ctx.log });
    ctx.step("crawl", result.status === "completed" ? "ok" : "failed", `${result.status}: ${result.pagesCrawled} pages, ${result.issues} issues`);
    if (result.status === "blocked") throw new Error("Crawler blocked by bot protection (Cloudflare). Add a WAF skip rule for the audit user agent.");
    if (result.status === "failed") throw new Error(result.error ?? "Crawl failed");
    return { crawlId: result.crawlId, pages: result.pagesCrawled, issues: result.issues, healthScore: result.healthScore };
  });

  registerJobHandler("weekly_full_crawl", async (ctx) => {
    const { runCrawl } = await import("../crawler/crawl.js");
    const result = await runCrawl(ctx.db, ctx.project, { mode: "full", triggeredBy: `schedule:${ctx.trigger}`, log: ctx.log });
    ctx.step("crawl", result.status === "completed" ? "ok" : "failed", `${result.status}: ${result.pagesCrawled} pages, ${result.issues} issues, score ${result.healthScore ?? "n/a"}`);
    if (result.status === "blocked") throw new Error("Crawler blocked by bot protection (Cloudflare). Add a WAF skip rule for the audit user agent.");
    if (result.status === "failed") throw new Error(result.error ?? "Crawl failed");
    const { syncIssuesToTasks } = await import("../tasks/service.js");
    const synced = await syncIssuesToTasks(ctx.db, ctx.project.id, { minSeverity: "high", createdBy: null });
    ctx.step("tasks", "ok", `${synced.created} task(s) created from critical/high issues, ${synced.skipped} already tracked`);
    return { crawlId: result.crawlId, pages: result.pagesCrawled, issues: result.issues, healthScore: result.healthScore, tasksCreated: synced.created };
  });

  registerJobHandler("gsc_sync", moduleHandler("gsc", "runScheduledSync"));
  registerJobHandler("ga4_sync", moduleHandler("ga4", "runScheduledSync"));
  registerJobHandler("performance_check", moduleHandler("performance", "runScheduledCheck"));
  registerJobHandler("daily_digest", moduleHandler("reports", "runDailyDigest"));
  registerJobHandler("rank_check", moduleHandler("ranks", "runScheduledCheck"));
  registerJobHandler("keyword_discovery", moduleHandler("keywords", "runScheduledDiscovery"));
  registerJobHandler("competitor_refresh", moduleHandler("competitors", "runScheduledRefresh"));
  registerJobHandler("backlink_check", moduleHandler("backlinks", "runScheduledCheck"));
  registerJobHandler("ai_visibility_check", moduleHandler("ai-visibility", "runScheduledCheck"));
  registerJobHandler("content_refresh", moduleHandler("content", "runScheduledRefresh"));
  registerJobHandler("weekly_report", moduleHandler("reports", "runWeeklyReport"));
  registerJobHandler("monthly_report", moduleHandler("reports", "runMonthlyReport"));
  registerJobHandler("monthly_content_plan", moduleHandler("calendar", "runMonthlyPlan"));
}
