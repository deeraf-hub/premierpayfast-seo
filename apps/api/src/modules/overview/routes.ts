import type { RouteModule } from "../../app.js";
import { requireAuth } from "../../core/auth.js";
import { listDataSources } from "../../core/datasources.js";
import { idParam, loadProject, toProjectDto } from "../../core/request.js";
import { daysAgoDate, parseJson } from "../../db/helpers.js";
import type { Db } from "../../db/index.js";
import { scoreGrade } from "../crawler/score.js";
import { parseRunRow } from "../automation/scheduler.js";

interface Totals {
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  days: number;
}

async function gscTotals(db: Db, projectId: number, start: string, end: string): Promise<Totals | null> {
  const row = await db.get<{ clicks: number; impressions: number; pos: number; days: number }>(
    "SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position * impressions) AS pos, COUNT(*) AS days FROM gsc_daily WHERE project_id = ? AND dimension_type = 'date' AND date >= ? AND date <= ?",
    [projectId, start, end],
  );
  if (!row || !row.days) return null;
  const impressions = Number(row.impressions ?? 0);
  return {
    clicks: Number(row.clicks ?? 0),
    impressions,
    ctr: impressions ? Number(row.clicks ?? 0) / impressions : 0,
    position: impressions ? Number(row.pos ?? 0) / impressions : 0,
    days: Number(row.days),
  };
}

async function ga4Totals(db: Db, projectId: number, start: string, end: string) {
  const row = await db.get<{ sessions: number; users: number; key_events: number; engaged: number; days: number }>(
    "SELECT SUM(sessions) AS sessions, SUM(active_users) AS users, SUM(key_events) AS key_events, SUM(engaged_sessions) AS engaged, COUNT(*) AS days FROM ga4_daily WHERE project_id = ? AND dimension_type = 'date' AND date >= ? AND date <= ?",
    [projectId, start, end],
  );
  if (!row || !row.days) return null;
  return { sessions: Number(row.sessions ?? 0), users: Number(row.users ?? 0), keyEvents: Number(row.key_events ?? 0), engagedSessions: Number(row.engaged ?? 0), days: Number(row.days) };
}

function pct(curr: number, prev: number): number | null {
  if (!prev) return null;
  return Math.round(((curr - prev) / prev) * 1000) / 10;
}

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/overview", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const tz = project.timezone || "Asia/Karachi";

    // ---- health score (latest completed crawl vs previous)
    const crawls = await db.all<Record<string, unknown>>(
      "SELECT id, status, mode, finished_at, pages_crawled, issues_count, health_score, summary, triggered_by FROM crawls WHERE project_id = ? AND status IN ('completed','blocked','cancelled') AND health_score IS NOT NULL ORDER BY finished_at DESC LIMIT 2",
      [projectId],
    );
    const latest = crawls[0];
    const previous = crawls[1];
    const latestSummary = latest ? parseJson<Record<string, unknown>>(latest.summary, {}) : null;

    // ---- issues
    const sev = await db.all<{ severity: string; c: number }>("SELECT severity, COUNT(*) AS c FROM issues WHERE project_id = ? AND status IN ('open','in_progress') GROUP BY severity", [projectId]);
    const openBySeverity: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0 };
    for (const r of sev) openBySeverity[r.severity] = Number(r.c);
    const criticalIssues = await db.all<Record<string, unknown>>(
      "SELECT id, issue_type, severity, title, url, status FROM issues WHERE project_id = ? AND status IN ('open','in_progress') ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, last_seen_at DESC LIMIT 6",
      [projectId],
    );

    // ---- Search Console (28 days, 3-day lag) & GA4
    const end = daysAgoDate(3, tz);
    const start = daysAgoDate(30, tz);
    const prevEnd = daysAgoDate(31, tz);
    const prevStart = daysAgoDate(58, tz);
    const gscNow = await gscTotals(db, projectId, start, end);
    const gscPrev = await gscTotals(db, projectId, prevStart, prevEnd);
    const gscSource = await db.get<{ source: string }>("SELECT source FROM gsc_daily WHERE project_id = ? ORDER BY date DESC LIMIT 1", [projectId]);
    const ga4Now = await ga4Totals(db, projectId, start, end);
    const ga4Prev = await ga4Totals(db, projectId, prevStart, prevEnd);
    const ga4Source = await db.get<{ source: string }>("SELECT source FROM ga4_daily WHERE project_id = ? ORDER BY date DESC LIMIT 1", [projectId]);
    const primaryEvents = await db.all<{ event_name: string; label: string }>("SELECT event_name, label FROM ga4_event_mappings WHERE project_id = ? AND is_primary = 1", [projectId]);

    // ---- keywords
    const kw = await db.get<{ total: number; tracked: number; top3: number; top10: number; top20: number; ranked: number; improving: number; declining: number }>(
      `SELECT COUNT(*) AS total,
              SUM(is_tracked) AS tracked,
              SUM(CASE WHEN current_position IS NOT NULL AND current_position <= 3 THEN 1 ELSE 0 END) AS top3,
              SUM(CASE WHEN current_position IS NOT NULL AND current_position <= 10 THEN 1 ELSE 0 END) AS top10,
              SUM(CASE WHEN current_position IS NOT NULL AND current_position <= 20 THEN 1 ELSE 0 END) AS top20,
              SUM(CASE WHEN current_position IS NOT NULL THEN 1 ELSE 0 END) AS ranked,
              SUM(CASE WHEN current_position IS NOT NULL AND previous_position IS NOT NULL AND current_position < previous_position THEN 1 ELSE 0 END) AS improving,
              SUM(CASE WHEN current_position IS NOT NULL AND previous_position IS NOT NULL AND current_position > previous_position THEN 1 ELSE 0 END) AS declining
       FROM keywords WHERE project_id = ?`,
      [projectId],
    );
    const avgPos = await db.get<{ avg: number | null }>("SELECT AVG(current_position) AS avg FROM keywords WHERE project_id = ? AND is_tracked = 1 AND current_position IS NOT NULL", [projectId]);
    const topKeywords = await db.all<Record<string, unknown>>(
      "SELECT id, keyword, current_position, previous_position, current_url, volume, product, opportunity_score FROM keywords WHERE project_id = ? AND current_position IS NOT NULL ORDER BY current_position ASC LIMIT 10",
      [projectId],
    );

    // ---- backlinks
    const bl = await db.all<Record<string, unknown>>("SELECT * FROM backlink_snapshots WHERE project_id = ? ORDER BY check_date DESC LIMIT 2", [projectId]);

    // ---- competitors
    const competitors = await db.all<Record<string, unknown>>("SELECT id, domain, name, type, metrics, metrics_source, last_analyzed_at FROM competitors WHERE project_id = ? AND is_active = 1 ORDER BY name", [projectId]);

    // ---- tasks & recommendations
    const taskRows = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM tasks WHERE project_id = ? GROUP BY status", [projectId]);
    const overdue = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND status NOT IN ('done','rejected') AND due_date IS NOT NULL AND due_date < ?", [projectId, daysAgoDate(0, tz)]);
    const pendingApproval = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND approval_status = 'pending'", [projectId]);
    const recommendations = await db.all<Record<string, unknown>>(
      "SELECT id, source, module, title, detail, priority, expected_impact, confidence, status, evidence FROM recommendations WHERE project_id = ? AND status IN ('open','in_progress') ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, updated_at DESC LIMIT 8",
      [projectId],
    );

    // ---- automation, calendar, performance, AI visibility
    const nextJobs = await db.all<Record<string, unknown>>("SELECT job_key, name, next_run_at, last_status, last_run_at FROM jobs WHERE project_id = ? AND is_enabled = 1 AND next_run_at IS NOT NULL ORDER BY next_run_at ASC LIMIT 5", [projectId]);
    const recentRuns = await db.all<Record<string, unknown>>("SELECT id, job_key, trigger, status, started_at, finished_at, duration_ms, error, stats, steps FROM job_runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 6", [projectId]);
    const upcomingContent = await db.all<Record<string, unknown>>("SELECT id, publish_date, title, target_keyword, format, priority, review_status, publish_status, assignee_team FROM calendar_items WHERE project_id = ? AND publish_date >= ? ORDER BY publish_date ASC LIMIT 5", [projectId, daysAgoDate(0, tz)]);
    const perf = await db.all<Record<string, unknown>>(
      "SELECT url, strategy, checked_at, performance_score, seo_score, lcp_ms, cls, field_data FROM performance_runs WHERE project_id = ? AND url IN (?, ?) AND error IS NULL ORDER BY checked_at DESC LIMIT 4",
      [projectId, project.base_url, `${project.base_url}/`],
    );
    const aiVis = await db.get<{ checks: number; mentioned: number; cited: number; last: string | null }>(
      "SELECT COUNT(*) AS checks, SUM(brand_mentioned) AS mentioned, SUM(brand_cited) AS cited, MAX(checked_at) AS last FROM ai_visibility_checks WHERE project_id = ?",
      [projectId],
    );

    const total = taskRows.reduce((s, r) => s + Number(r.c), 0);
    const done = taskRows.filter((r) => r.status === "done").reduce((s, r) => s + Number(r.c), 0);

    return {
      project: toProjectDto(project),
      generatedAt: new Date().toISOString(),
      healthScore: latest
        ? {
            score: latest.health_score,
            grade: scoreGrade(Number(latest.health_score)),
            previousScore: previous?.health_score ?? null,
            crawlId: latest.id,
            status: latest.status,
            mode: latest.mode,
            finishedAt: latest.finished_at,
            pagesCrawled: latest.pages_crawled,
            issuesCount: latest.issues_count,
            triggeredBy: latest.triggered_by,
            categories: latestSummary?.categories ?? null,
            wafBlocked: latestSummary?.wafBlocked ?? false,
            source: latest.mode === "baseline" ? "manual_inspection" : "crawler",
          }
        : null,
      issues: { openBySeverity, open: Object.values(openBySeverity).reduce((a, b) => a + b, 0), top: criticalIssues },
      searchConsole: gscNow
        ? {
            available: true,
            source: gscSource?.source ?? "live",
            period: { start, end },
            clicks: gscNow.clicks,
            impressions: gscNow.impressions,
            ctr: gscNow.ctr,
            position: gscNow.position,
            deltas: gscPrev ? { clicks: pct(gscNow.clicks, gscPrev.clicks), impressions: pct(gscNow.impressions, gscPrev.impressions), position: Math.round((gscNow.position - gscPrev.position) * 10) / 10 } : null,
          }
        : { available: false, reason: "Google Search Console not connected or not yet synced" },
      analytics: ga4Now
        ? {
            available: true,
            source: ga4Source?.source ?? "live",
            period: { start, end },
            sessions: ga4Now.sessions,
            users: ga4Now.users,
            engagedSessions: ga4Now.engagedSessions,
            keyEvents: ga4Now.keyEvents,
            keyEventLabel: primaryEvents.map((e) => e.label).join(", ") || "Key events",
            deltas: ga4Prev ? { sessions: pct(ga4Now.sessions, ga4Prev.sessions), keyEvents: pct(ga4Now.keyEvents, ga4Prev.keyEvents) } : null,
          }
        : { available: false, reason: "Google Analytics 4 not connected or not yet synced" },
      keywords: {
        total: Number(kw?.total ?? 0),
        tracked: Number(kw?.tracked ?? 0),
        ranked: Number(kw?.ranked ?? 0),
        top3: Number(kw?.top3 ?? 0),
        top10: Number(kw?.top10 ?? 0),
        top20: Number(kw?.top20 ?? 0),
        improving: Number(kw?.improving ?? 0),
        declining: Number(kw?.declining ?? 0),
        averagePosition: avgPos?.avg !== null && avgPos?.avg !== undefined ? Math.round(Number(avgPos.avg) * 10) / 10 : null,
        top: topKeywords,
        rankingsAvailable: Number(kw?.ranked ?? 0) > 0,
      },
      backlinks: bl.length
        ? {
            available: true,
            source: bl[0].source,
            checkDate: bl[0].check_date,
            total: bl[0].total_backlinks,
            referringDomains: bl[0].referring_domains,
            new: bl[0].new_backlinks,
            lost: bl[0].lost_backlinks,
            domainRank: bl[0].domain_rank,
            growth: bl[1] ? Number(bl[0].referring_domains ?? 0) - Number(bl[1].referring_domains ?? 0) : null,
          }
        : { available: false, reason: "No backlink snapshot yet (DataForSEO not connected)" },
      competitors: competitors.map((c) => ({ ...c, metrics: parseJson(c.metrics, {}) })),
      tasks: {
        total,
        done,
        open: total - done - taskRows.filter((r) => r.status === "rejected").reduce((s, r) => s + Number(r.c), 0),
        overdue: Number(overdue?.c ?? 0),
        pendingApproval: Number(pendingApproval?.c ?? 0),
        byStatus: Object.fromEntries(taskRows.map((r) => [r.status, Number(r.c)])),
      },
      recommendations: recommendations.map((r) => ({ ...r, evidence: parseJson(r.evidence, {}) })),
      automation: { nextJobs, recentRuns: recentRuns.map(parseRunRow) },
      contentCalendar: upcomingContent,
      performance: perf.map((p) => ({ ...p, field_data: parseJson(p.field_data, null) })),
      aiVisibility: aiVis && Number(aiVis.checks) > 0 ? { checks: Number(aiVis.checks), mentioned: Number(aiVis.mentioned ?? 0), cited: Number(aiVis.cited ?? 0), lastCheckedAt: aiVis.last, note: "Sampled observations, not comprehensive measurements" } : { checks: 0 },
      dataSources: await listDataSources(db, projectId),
    };
  });
};

export default routes;
