import { randomUUID } from "node:crypto";
import type { Db } from "../../db/index.js";
import { daysAgoDate, insert, nowIso, parseJson } from "../../db/helpers.js";
import type { ProjectRow } from "../../core/request.js";
import { generate, isAiAvailable } from "../../integrations/ai.js";
import { scoreGrade } from "../crawler/score.js";
import { answerRuleBased, classifyIntent, normaliseAiAnswer, type AssistantAnswer, type AssistantContext } from "./answers.js";

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

async function gscWindow(db: Db, projectId: number, dim: string, start: string, end: string, prevStart: string, prevEnd: string) {
  return db.all<{ k: string; curr: number; prev: number }>(
    `SELECT key1 AS k, SUM(CASE WHEN date >= ? AND date <= ? THEN clicks ELSE 0 END) AS curr, SUM(CASE WHEN date >= ? AND date <= ? THEN clicks ELSE 0 END) AS prev
     FROM gsc_daily WHERE project_id = ? AND dimension_type = ? AND date >= ? GROUP BY key1`,
    [start, end, prevStart, prevEnd, projectId, dim, prevStart],
  );
}

/** Compact, factual snapshot of the dashboard data used to ground assistant answers. */
export async function buildAssistantContext(db: Db, project: ProjectRow): Promise<AssistantContext> {
  const pid = project.id;
  const tz = project.timezone || "Asia/Karachi";
  const crawl = await db.get<Record<string, unknown>>("SELECT id, mode, finished_at, pages_crawled, health_score, summary FROM crawls WHERE project_id = ? AND health_score IS NOT NULL ORDER BY finished_at DESC LIMIT 1", [pid]);
  const sev = await db.all<{ severity: string; c: number }>("SELECT severity, COUNT(*) AS c FROM issues WHERE project_id = ? AND status IN ('open','in_progress') GROUP BY severity", [pid]);
  const openBySeverity: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const r of sev) openBySeverity[r.severity] = Number(r.c);
  const topIssues = await db.all<Record<string, unknown>>(
    "SELECT id, issue_type, severity, title, url, recommendation, impact, effort FROM issues WHERE project_id = ? AND status IN ('open','in_progress') ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, last_seen_at DESC LIMIT 40",
    [pid],
  );
  const typeRows = await db.all<{ issue_type: string; title: string; severity: string; id: number }>("SELECT issue_type, title, severity, id FROM issues WHERE project_id = ? AND status IN ('open','in_progress')", [pid]);
  const byType = new Map<string, { type: string; title: string; severity: string; count: number; ids: number[] }>();
  const rank = (s: string) => ["critical", "high", "medium", "low"].indexOf(s);
  for (const r of typeRows) {
    const e = byType.get(r.issue_type) ?? { type: r.issue_type, title: r.title, severity: r.severity, count: 0, ids: [] };
    e.count++;
    e.ids.push(r.id);
    if (rank(r.severity) < rank(e.severity)) e.severity = r.severity;
    byType.set(r.issue_type, e);
  }

  const kwRows = await db.all<Record<string, unknown>>("SELECT id, keyword, intent, product, business_relevance, opportunity_score, volume, current_position, previous_position, current_url FROM keywords WHERE project_id = ?", [pid]);
  const ranked = kwRows.filter((k) => k.current_position !== null);
  const rankSnaps = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM rank_snapshots WHERE project_id = ?", [pid]);

  // Search Console (28 days with a 3-day lag vs the previous 28 days)
  const end = daysAgoDate(3, tz), start = daysAgoDate(30, tz), prevEnd = daysAgoDate(31, tz), prevStart = daysAgoDate(58, tz);
  const tot = async (s: string, e: string) => db.get<{ clicks: number; impressions: number; pos: number; days: number }>("SELECT SUM(clicks) AS clicks, SUM(impressions) AS impressions, SUM(position * impressions) AS pos, COUNT(*) AS days FROM gsc_daily WHERE project_id = ? AND dimension_type = 'date' AND date >= ? AND date <= ?", [pid, s, e]);
  const g = await tot(start, end);
  const gp = await tot(prevStart, prevEnd);
  let gsc: AssistantContext["gsc"] = { available: false };
  if (g && Number(g.days) > 0) {
    const declining = (rows: Array<{ k: string; curr: number; prev: number }>) => rows.map((r) => ({ k: r.k, curr: Number(r.curr), prev: Number(r.prev) })).filter((r) => r.prev >= 10 && r.curr < r.prev * 0.8).sort((a, b) => b.prev - b.curr - (a.prev - a.curr)).slice(0, 10);
    const gImpr = Number(g.impressions ?? 0);
    const pImpr = gp && Number(gp.days) ? Number(gp.impressions ?? 0) : null;
    gsc = {
      available: true,
      period: { start, end },
      clicks: Number(g.clicks ?? 0),
      prevClicks: gp && Number(gp.days) ? Number(gp.clicks ?? 0) : null,
      impressions: gImpr,
      prevImpressions: pImpr,
      position: gImpr ? Number(g.pos ?? 0) / gImpr : 0,
      prevPosition: pImpr ? Number(gp!.pos ?? 0) / pImpr : null,
      decliningPages: declining(await gscWindow(db, pid, "page", start, end, prevStart, prevEnd)).map((r) => ({ url: r.k, curr: r.curr, prev: r.prev })),
      decliningQueries: declining(await gscWindow(db, pid, "query", start, end, prevStart, prevEnd)).map((r) => ({ query: r.k, curr: r.curr, prev: r.prev })),
    };
  }

  // GA4
  const ga = async (s: string, e: string) => db.get<{ sessions: number; key_events: number; days: number }>("SELECT SUM(sessions) AS sessions, SUM(key_events) AS key_events, COUNT(*) AS days FROM ga4_daily WHERE project_id = ? AND dimension_type = 'date' AND date >= ? AND date <= ?", [pid, s, e]);
  const a = await ga(start, end);
  const ap = await ga(prevStart, prevEnd);
  let ga4: AssistantContext["ga4"] = { available: false };
  if (a && Number(a.days) > 0) {
    const primary = await db.all<{ label: string }>("SELECT label FROM ga4_event_mappings WHERE project_id = ? AND is_primary = 1", [pid]);
    const lp = await db.all<{ page: string; sessions: number; key_events: number }>(
      "SELECT key1 AS page, SUM(sessions) AS sessions, SUM(key_events) AS key_events FROM ga4_daily WHERE project_id = ? AND dimension_type IN ('landingPage','landing_page','page') AND date >= ? AND date <= ? GROUP BY key1 ORDER BY SUM(key_events) DESC, SUM(sessions) DESC LIMIT 10",
      [pid, start, end],
    );
    ga4 = { available: true, sessions: Number(a.sessions ?? 0), prevSessions: ap && Number(ap.days) ? Number(ap.sessions ?? 0) : null, keyEvents: Number(a.key_events ?? 0), prevKeyEvents: ap && Number(ap.days) ? Number(ap.key_events ?? 0) : null, keyEventLabel: primary.map((p) => p.label).join(", ") || "key events", topLandingPages: lp.map((r) => ({ page: r.page, sessions: Number(r.sessions), keyEvents: Number(r.key_events) })) };
  }

  const taskRows = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM tasks WHERE project_id = ? GROUP BY status", [pid]);
  const overdue = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND status NOT IN ('done','rejected') AND due_date IS NOT NULL AND due_date < ?", [pid, daysAgoDate(0, tz)]);
  const pending = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND approval_status = 'pending'", [pid]);
  const recs = await db.all<Record<string, unknown>>("SELECT id, title, priority, source, confidence, expected_impact FROM recommendations WHERE project_id = ? AND status IN ('open','in_progress') ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, updated_at DESC LIMIT 15", [pid]);
  const comps = await db.all<Record<string, unknown>>("SELECT id, name, domain, metrics, metrics_source FROM competitors WHERE project_id = ? AND is_active = 1 ORDER BY name", [pid]);
  const compGaps = await db.all<{ keyword: string; competitors: number; best: number | null; volume: number | null }>(
    "SELECT keyword, COUNT(DISTINCT competitor_id) AS competitors, MIN(position) AS best, MAX(volume) AS volume FROM competitor_keywords WHERE project_id = ? AND (our_position IS NULL OR our_position > 20) AND position IS NOT NULL AND position <= 10 GROUP BY keyword ORDER BY COUNT(DISTINCT competitor_id) DESC LIMIT 10",
    [pid],
  );
  const today = daysAgoDate(0, tz);
  const in7 = daysAgoDate(-7, tz);
  const in30 = daysAgoDate(-30, tz);
  const week = await db.all<Record<string, unknown>>("SELECT id, publish_date, title, target_keyword, review_status, publish_status, product FROM calendar_items WHERE project_id = ? AND publish_date >= ? AND publish_date <= ? AND publish_status NOT IN ('cancelled','published') ORDER BY publish_date", [pid, today, in7]);
  const next30 = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM calendar_items WHERE project_id = ? AND publish_date >= ? AND publish_date <= ? AND publish_status <> 'cancelled'", [pid, today, in30]);
  const content = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM content_items WHERE project_id = ? GROUP BY status", [pid]);
  const cc = (s: string) => Number(content.find((c) => c.status === s)?.c ?? 0);
  const ai = await db.get<{ checks: number; m: number; c: number }>("SELECT COUNT(*) AS checks, SUM(brand_mentioned) AS m, SUM(brand_cited) AS c FROM ai_visibility_checks WHERE project_id = ?", [pid]);
  const failing = await db.all<{ check_key: string; label: string; detail: string | null }>("SELECT check_key, label, detail FROM ai_entity_checks WHERE project_id = ? AND status = 'fail'", [pid]);
  const perf = await db.all<Record<string, unknown>>("SELECT url, strategy, performance_score, lcp_ms, cls, checked_at FROM performance_runs WHERE project_id = ? AND error IS NULL ORDER BY checked_at DESC LIMIT 8", [pid]);

  const settings = parseJson<{ products?: Array<{ key: string; name: string; path: string }> }>(project.settings, {});
  const base = project.base_url.replace(/\/$/, "");
  const urlRows = await db.all<{ id: number; issue_type: string; url: string | null }>("SELECT id, issue_type, url FROM issues WHERE project_id = ? AND status IN ('open','in_progress') AND url IS NOT NULL", [pid]);
  const products = (settings.products ?? []).map((p) => {
    const mine = urlRows.filter((r) => r.url && pathMatch(r.url, p.path));
    const kws = kwRows.filter((k) => k.product === p.key);
    const best = kws.map((k) => n(k.current_position)).filter((x): x is number => x !== null).sort((x, y) => x - y)[0] ?? null;
    return { key: p.key, name: p.name, url: `${base}${p.path}`, issueCount: mine.length, issueIds: mine.map((r) => r.id), issueTypes: [...new Set(mine.map((r) => r.issue_type))], keywordCount: kws.length, bestPosition: best };
  });

  return {
    project: { name: project.name, domain: project.domain, baseUrl: base },
    generatedAt: nowIso(),
    crawl: crawl
      ? { id: Number(crawl.id), score: n(crawl.health_score), grade: crawl.health_score !== null ? scoreGrade(Number(crawl.health_score)).grade : null, mode: String(crawl.mode), finishedAt: (crawl.finished_at as string) ?? null, wafBlocked: Boolean(parseJson<{ wafBlocked?: boolean }>(crawl.summary, {}).wafBlocked), pages: Number(crawl.pages_crawled ?? 0) }
      : null,
    issues: {
      openBySeverity,
      top: topIssues.slice(0, 25).map((i) => ({ id: Number(i.id), type: String(i.issue_type), severity: String(i.severity), title: String(i.title), url: (i.url as string) ?? null, recommendation: (i.recommendation as string) ?? null, impact: (i.impact as string) ?? null, effort: (i.effort as string) ?? null })),
      byType: [...byType.values()],
    },
    keywords: {
      total: kwRows.length,
      ranked: ranked.length,
      rankingsAvailable: ranked.length > 0 || Number(rankSnaps?.c ?? 0) > 0,
      declining: ranked.filter((k) => k.previous_position !== null && Number(k.current_position) > Number(k.previous_position)).map((k) => ({ id: Number(k.id), keyword: String(k.keyword), current: Number(k.current_position), previous: Number(k.previous_position), product: (k.product as string) ?? null, url: (k.current_url as string) ?? null })),
      improving: ranked.filter((k) => k.previous_position !== null && Number(k.current_position) < Number(k.previous_position)).map((k) => ({ id: Number(k.id), keyword: String(k.keyword), current: Number(k.current_position), previous: Number(k.previous_position) })),
      opportunities: [...kwRows]
        .sort((x, y) => (n(y.opportunity_score) ?? 0) - (n(x.opportunity_score) ?? 0) || (n(y.business_relevance) ?? 0) - (n(x.business_relevance) ?? 0) || (n(y.volume) ?? 0) - (n(x.volume) ?? 0))
        .filter((k) => n(k.current_position) === null || Number(k.current_position) > 3)
        .slice(0, 12)
        .map((k) => ({ id: Number(k.id), keyword: String(k.keyword), relevance: n(k.business_relevance), opportunity: n(k.opportunity_score), volume: n(k.volume), position: n(k.current_position), product: (k.product as string) ?? null, intent: (k.intent as string) ?? null })),
    },
    gsc,
    ga4,
    tasks: { open: taskRows.filter((t) => !["done", "rejected"].includes(t.status)).reduce((s, t) => s + Number(t.c), 0), overdue: Number(overdue?.c ?? 0), pendingApproval: Number(pending?.c ?? 0), byStatus: Object.fromEntries(taskRows.map((t) => [t.status, Number(t.c)])) },
    recommendations: recs.map((r) => ({ id: Number(r.id), title: String(r.title), priority: String(r.priority), source: String(r.source), confidence: String(r.confidence), expectedImpact: (r.expected_impact as string) ?? null })),
    competitors: comps.map((c) => ({ id: Number(c.id), name: String(c.name), domain: String(c.domain), metricsSource: (c.metrics_source as string) ?? null, metrics: parseJson(c.metrics, {}) })),
    competitorGaps: compGaps.map((g) => ({ keyword: g.keyword, competitors: Number(g.competitors), best: n(g.best), volume: n(g.volume) })),
    calendar: { thisWeek: week.map((w) => ({ id: Number(w.id), date: String(w.publish_date), title: String(w.title), keyword: (w.target_keyword as string) ?? null, reviewStatus: String(w.review_status), publishStatus: String(w.publish_status), product: (w.product as string) ?? null })), next30: Number(next30?.c ?? 0) },
    content: { inReview: cc("in_review"), drafts: cc("draft"), approved: cc("approved") },
    aiVisibility: { checks: Number(ai?.checks ?? 0), mentionRate: Number(ai?.checks) ? Math.round((Number(ai!.m ?? 0) / Number(ai!.checks)) * 1000) / 10 : null, citationRate: Number(ai?.checks) ? Math.round((Number(ai!.c ?? 0) / Number(ai!.checks)) * 1000) / 10 : null, failing: failing.map((f) => ({ key: f.check_key, label: f.label, detail: f.detail })) },
    products,
    performance: perf.map((p) => ({ url: String(p.url), strategy: String(p.strategy), performanceScore: n(p.performance_score), lcpMs: n(p.lcp_ms), cls: n(p.cls), checkedAt: String(p.checked_at) })),
  };
}

function pathMatch(url: string, path: string): boolean {
  try {
    return new URL(url).pathname.replace(/\/$/, "") === path.replace(/\/$/, "");
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- chat

export type ChatMode = "auto" | "ai" | "rule_based";

const ASSISTANT_SYSTEM = `You are the SEO assistant inside the Premier PayFast SEO Intelligence dashboard.
Answer ONLY from the JSON context provided. Rules:
- Separate verified findings (directly stated in the context, basis "verified", with evidence naming the context table and ids/figures) from hypotheses (your reasoning, basis "hypothesis").
- If the data needed is missing, say so plainly and list it in dataGaps. Never invent rankings, volumes, traffic, fees, approvals or competitor metrics.
- Return JSON: {"answer": string, "recommendations": [{"title","priority":"critical|high|medium|low","action","expectedImpact","basis":"verified|hypothesis","evidence":[{"table","ids":[],"figures":{}}]}], "dataGaps": [string]}.`;

export interface ChatResult extends AssistantAnswer {
  conversationId: string;
  mode: string;
  messageId: number;
  warnings: string[];
}

export async function chat(db: Db, project: ProjectRow, userId: number | null, input: { conversationId?: string | null; message: string; mode?: ChatMode }): Promise<ChatResult> {
  const conversationId = input.conversationId || randomUUID();
  const mode = input.mode ?? "auto";
  await insert(db, "assistant_messages", { project_id: project.id, user_id: userId, conversation_id: conversationId, role: "user", content: input.message, evidence: "[]", mode: null, created_at: nowIso() });

  const ctx = await buildAssistantContext(db, project);
  const intent = classifyIntent(input.message);
  const grounded = answerRuleBased(ctx, input.message, intent);
  const warnings: string[] = [];
  let result: AssistantAnswer = grounded;
  let usedMode = "rule_based";
  const aiAvailable = await isAiAvailable(db, project.id);
  if (mode === "ai" && !aiAvailable) warnings.push("No AI provider configured; answered from platform data with rule-based logic.");
  if ((mode === "ai" || mode === "auto") && aiAvailable) {
    const history = await db.all<{ role: string; content: string }>("SELECT role, content FROM assistant_messages WHERE project_id = ? AND conversation_id = ? ORDER BY id DESC LIMIT 7", [project.id, conversationId]);
    try {
      const res = await generate<unknown>(db, project.id, {
        system: ASSISTANT_SYSTEM,
        prompt: JSON.stringify({ question: input.message, detectedIntent: intent, recentConversation: history.reverse().slice(0, -1).map((h) => ({ role: h.role, content: h.content.slice(0, 800) })), groundedDraft: grounded, context: ctx }),
        json: true,
        temperature: 0.3,
      });
      const norm = normaliseAiAnswer(intent, res.data);
      if (norm) {
        // Keep the verified rule-based findings the model dropped, so evidence is never lost.
        const titles = new Set(norm.recommendations.map((r) => r.title));
        result = { ...norm, recommendations: [...norm.recommendations, ...grounded.recommendations.filter((r) => r.basis === "verified" && !titles.has(r.title)).slice(0, 3)], dataGaps: [...new Set([...norm.dataGaps, ...grounded.dataGaps])] };
        usedMode = `ai:${res.provider}:${res.model}`;
      } else warnings.push("The AI response could not be validated; showing the grounded rule-based answer.");
    } catch (err) {
      warnings.push(`AI provider error (${err instanceof Error ? err.message : String(err)}); showing the grounded rule-based answer.`);
    }
  }
  const messageId = await insert(db, "assistant_messages", {
    project_id: project.id,
    user_id: userId,
    conversation_id: conversationId,
    role: "assistant",
    content: result.answer,
    evidence: JSON.stringify({ intent: result.intent, recommendations: result.recommendations, dataGaps: result.dataGaps, warnings }),
    mode: usedMode,
    created_at: nowIso(),
  });
  return { ...result, conversationId, mode: usedMode, messageId, warnings };
}

export function messageToDto(r: Record<string, unknown>) {
  const ev = parseJson<Record<string, unknown> | unknown[]>(r.evidence, []);
  const obj = Array.isArray(ev) ? {} : ev;
  return { id: r.id, conversationId: r.conversation_id, role: r.role, content: r.content, mode: r.mode, intent: obj.intent ?? null, recommendations: obj.recommendations ?? [], dataGaps: obj.dataGaps ?? [], warnings: obj.warnings ?? [], createdAt: r.created_at };
}
