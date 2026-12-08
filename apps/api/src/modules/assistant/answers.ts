/**
 * Grounded, deterministic answers for the AI SEO Assistant. Every recommendation carries
 * evidence (table + ids/figures) and a basis: "verified" when it restates platform data,
 * "hypothesis" when it is a reasoned explanation that still needs confirmation.
 */

export type Basis = "verified" | "hypothesis";
export type Priority = "critical" | "high" | "medium" | "low";

export interface Evidence {
  table: string;
  ids?: Array<number | string>;
  figures?: Record<string, unknown>;
}

export interface AssistantRecommendation {
  title: string;
  priority: Priority;
  action: string;
  expectedImpact: string;
  basis: Basis;
  evidence: Evidence[];
}

export interface AssistantAnswer {
  intent: Intent;
  answer: string;
  recommendations: AssistantRecommendation[];
  dataGaps: string[];
}

export interface AssistantContext {
  project: { name: string; domain: string; baseUrl: string };
  generatedAt: string;
  crawl: { id: number; score: number | null; grade: string | null; mode: string; finishedAt: string | null; wafBlocked: boolean; pages: number } | null;
  issues: {
    openBySeverity: Record<string, number>;
    top: Array<{ id: number; type: string; severity: string; title: string; url: string | null; recommendation: string | null; impact: string | null; effort: string | null }>;
    byType: Array<{ type: string; title: string; severity: string; count: number; ids: number[] }>;
  };
  keywords: {
    total: number;
    ranked: number;
    rankingsAvailable: boolean;
    declining: Array<{ id: number; keyword: string; current: number; previous: number; product: string | null; url: string | null }>;
    improving: Array<{ id: number; keyword: string; current: number; previous: number }>;
    opportunities: Array<{ id: number; keyword: string; relevance: number | null; opportunity: number | null; volume: number | null; position: number | null; product: string | null; intent: string | null }>;
  };
  gsc: { available: false } | { available: true; period: { start: string; end: string }; clicks: number; prevClicks: number | null; impressions: number; prevImpressions: number | null; position: number; prevPosition: number | null; decliningPages: Array<{ url: string; curr: number; prev: number }>; decliningQueries: Array<{ query: string; curr: number; prev: number }> };
  ga4: { available: false } | { available: true; sessions: number; prevSessions: number | null; keyEvents: number; prevKeyEvents: number | null; keyEventLabel: string; topLandingPages: Array<{ page: string; sessions: number; keyEvents: number }> };
  tasks: { open: number; overdue: number; pendingApproval: number; byStatus: Record<string, number> };
  recommendations: Array<{ id: number; title: string; priority: string; source: string; confidence: string; expectedImpact: string | null }>;
  competitors: Array<{ id: number; name: string; domain: string; metricsSource: string | null; metrics: Record<string, unknown> }>;
  competitorGaps: Array<{ keyword: string; competitors: number; best: number | null; volume: number | null }>;
  calendar: { thisWeek: Array<{ id: number; date: string; title: string; keyword: string | null; reviewStatus: string; publishStatus: string; product: string | null }>; next30: number };
  content: { inReview: number; drafts: number; approved: number };
  aiVisibility: { checks: number; mentionRate: number | null; citationRate: number | null; failing: Array<{ key: string; label: string; detail: string | null }> };
  products: Array<{ key: string; name: string; url: string; issueCount: number; issueIds: number[]; issueTypes: string[]; keywordCount: number; bestPosition: number | null }>;
  performance: Array<{ url: string; strategy: string; performanceScore: number | null; lcpMs: number | null; cls: number | null; checkedAt: string }>;
}

export const INTENTS = [
  "improve_today",
  "keywords_losing",
  "traffic_decline",
  "product_page",
  "publish_this_week",
  "competitors",
  "technical_priority",
  "merchant_leads",
  "keyword_potential",
  "monthly_report",
  "general",
] as const;
export type Intent = (typeof INTENTS)[number];

export const SUGGESTED_QUESTIONS: Array<{ intent: Intent; question: string }> = [
  { intent: "improve_today", question: "What should I do today to improve SEO?" },
  { intent: "keywords_losing", question: "Which keywords are losing rankings?" },
  { intent: "traffic_decline", question: "Why did organic traffic decline?" },
  { intent: "product_page", question: "Which product page needs improvement?" },
  { intent: "publish_this_week", question: "What content should we publish this week?" },
  { intent: "competitors", question: "Which competitors are performing better?" },
  { intent: "technical_priority", question: "Which technical issues should be fixed first?" },
  { intent: "merchant_leads", question: "How can we generate more merchant leads?" },
  { intent: "keyword_potential", question: "Which keywords have the highest business potential?" },
  { intent: "monthly_report", question: "Prepare this month's SEO report." },
];

const RULES: Array<[Intent, RegExp]> = [
  ["monthly_report", /\b(report|summary|summari[sz]e|recap)\b/i],
  ["keywords_losing", /\b(losing|lost|drop(ped|ping)?|declin\w*|fall\w*|down)\b.*\b(rank\w*|keywords?|positions?)\b|\b(rank\w*|keywords?)\b.*\b(losing|lost|drop\w*|declin\w*|fall\w*)\b/i],
  ["traffic_decline", /\b(traffic|clicks|visits|sessions|impressions)\b.*\b(declin\w*|drop\w*|down|fell|fall\w*|decreas\w*|lost)\b|\bwhy\b.*\b(declin\w*|drop\w*)\b/i],
  ["product_page", /\bproduct (page|pages)\b|\b(onecheckout|paypos|paylink|1bill|raastpay)\b/i],
  ["publish_this_week", /\b(publish|write|content|blog|post|article)\b.*\b(this week|next|now|today|should)\b|\bcontent calendar\b/i],
  ["competitors", /\bcompetitors?\b|\b(safepay|jazzcash|easypaisa|paypro|keenu)\b/i],
  ["technical_priority", /\btechnical\b|\b(crawl|index\w*|canonical|errors?|fix first|issues?)\b/i],
  ["merchant_leads", /\b(leads?|conversions?|sign ?ups?|merchants?|enquir\w*|inquir\w*)\b/i],
  ["keyword_potential", /\b(business potential|opportunit\w*|highest potential|which keywords|target keywords?|best keywords?)\b/i],
  ["improve_today", /\b(today|first|start|quick wins?|priorit\w*|improve|what should (i|we) do)\b/i],
];

export function classifyIntent(message: string): Intent {
  const exact = SUGGESTED_QUESTIONS.find((s) => s.question.toLowerCase() === message.trim().toLowerCase());
  if (exact) return exact.intent;
  for (const [intent, re] of RULES) if (re.test(message)) return intent;
  return "general";
}

const PRI: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
const sevPriority = (s: string): Priority => (["critical", "high", "medium", "low"].includes(s) ? (s as Priority) : "medium");

function pct(curr: number, prev: number | null): string {
  if (prev === null || prev === 0) return "n/a";
  const v = Math.round(((curr - prev) / prev) * 1000) / 10;
  return `${v > 0 ? "+" : ""}${v}%`;
}

function pathOf(u: string | null): string {
  if (!u) return "site-wide";
  try {
    return new URL(u).pathname;
  } catch {
    return u;
  }
}

function technicalRecs(ctx: AssistantContext, limit: number): AssistantRecommendation[] {
  return [...ctx.issues.byType]
    .sort((a, b) => PRI[a.severity] - PRI[b.severity] || b.count - a.count)
    .slice(0, limit)
    .map((t) => {
      const sample = ctx.issues.top.find((i) => i.type === t.type);
      return {
        title: `${t.title}${t.count > 1 ? ` (${t.count} URLs)` : ""}`,
        priority: sevPriority(t.severity),
        action: sample?.recommendation ?? "Open the issue in Technical Audit and apply the suggested fix.",
        expectedImpact: sample?.impact ?? "Removes a verified technical barrier to crawling, indexing or ranking.",
        basis: "verified" as const,
        evidence: [{ table: "issues", ids: t.ids.slice(0, 20), figures: { openCount: t.count, severity: t.severity, sampleUrl: sample?.url ?? null } }],
      };
    });
}

function gscGap(ctx: AssistantContext): string | null {
  return ctx.gsc.available ? null : "Google Search Console is not connected or not yet synced: clicks, impressions and query data are unavailable.";
}
function ga4Gap(ctx: AssistantContext): string | null {
  return ctx.ga4.available ? null : "Google Analytics 4 is not connected or not yet synced: sessions and merchant-lead key events are unavailable.";
}
function rankGap(ctx: AssistantContext): string | null {
  return ctx.keywords.rankingsAvailable ? null : "Rankings have not been checked yet (DataForSEO or GSC needed): positions and movements are unavailable.";
}
function crawlGap(ctx: AssistantContext): string | null {
  if (!ctx.crawl) return "No crawl or baseline audit exists yet.";
  if (ctx.crawl.mode === "baseline") return "Technical data comes from the manual baseline inspection; the automated crawler is blocked until a WAF skip rule is added.";
  if (ctx.crawl.wafBlocked) return "The latest crawl was blocked by bot protection; technical data is partial.";
  return null;
}
const gaps = (...g: Array<string | null>) => g.filter((x): x is string => Boolean(x));

// ---------------------------------------------------------------- answerers

function improveToday(ctx: AssistantContext): AssistantAnswer {
  const recs: AssistantRecommendation[] = technicalRecs(ctx, 3);
  for (const r of ctx.recommendations.filter((r) => r.source !== "crawler").slice(0, 2)) {
    recs.push({ title: r.title, priority: sevPriority(r.priority), action: "Review this recommendation and convert it into a task.", expectedImpact: r.expectedImpact ?? "See recommendation detail.", basis: r.confidence === "verified" ? "verified" : "hypothesis", evidence: [{ table: "recommendations", ids: [r.id], figures: { source: r.source, confidence: r.confidence } }] });
  }
  if (ctx.tasks.overdue) recs.push({ title: `Clear ${ctx.tasks.overdue} overdue task(s)`, priority: "high", action: "Open Tasks, filter by overdue and reassign or close them.", expectedImpact: "Keeps fixes moving to production.", basis: "verified", evidence: [{ table: "tasks", figures: { overdue: ctx.tasks.overdue } }] });
  if (ctx.tasks.pendingApproval) recs.push({ title: `${ctx.tasks.pendingApproval} task(s) awaiting approval`, priority: "medium", action: "Managers should approve or reject pending tasks.", expectedImpact: "Unblocks work in progress.", basis: "verified", evidence: [{ table: "tasks", figures: { pendingApproval: ctx.tasks.pendingApproval } }] });
  const sev = ctx.issues.openBySeverity;
  const answer = [
    ctx.crawl ? `Site health score is ${ctx.crawl.score ?? "n/a"} (grade ${ctx.crawl.grade ?? "n/a"}) from the ${ctx.crawl.mode === "baseline" ? "manual baseline inspection" : "latest crawl"}.` : "No audit data yet: run a crawl first.",
    `Open issues: ${sev.critical ?? 0} critical, ${sev.high ?? 0} high, ${sev.medium ?? 0} medium, ${sev.low ?? 0} low.`,
    recs.length ? "Today, focus on the highest-severity items below; each links to its evidence." : "Nothing urgent is recorded.",
  ].join(" ");
  return { intent: "improve_today", answer, recommendations: recs.slice(0, 6), dataGaps: gaps(crawlGap(ctx), gscGap(ctx)) };
}

function keywordsLosing(ctx: AssistantContext): AssistantAnswer {
  if (!ctx.keywords.rankingsAvailable) {
    return { intent: "keywords_losing", answer: "Ranking movements are unavailable because no rank checks have run yet. Connect DataForSEO or Search Console and run the rank check.", recommendations: [{ title: "Connect a ranking data source", priority: "high", action: "Add DataForSEO credentials or connect Google Search Console on the Integrations page, then run the rank check job.", expectedImpact: "Enables ranking monitoring for the tracked keywords.", basis: "verified", evidence: [{ table: "keywords", figures: { total: ctx.keywords.total, ranked: ctx.keywords.ranked } }] }], dataGaps: gaps(rankGap(ctx)) };
  }
  const d = [...ctx.keywords.declining].sort((a, b) => b.current - b.previous - (a.current - a.previous));
  const recs = d.slice(0, 8).map<AssistantRecommendation>((k) => ({
    title: `"${k.keyword}" fell from ${k.previous} to ${k.current}`,
    priority: k.previous <= 10 && k.current > 10 ? "high" : "medium",
    action: `Review ${k.url ? pathOf(k.url) : "the ranking page"}: refresh content, check title/H1 alignment and internal links.`,
    expectedImpact: k.previous <= 10 ? "Recover a first-page position." : "Stop further decline.",
    basis: "verified",
    evidence: [{ table: "keywords", ids: [k.id], figures: { previous: k.previous, current: k.current, change: k.current - k.previous } }],
  }));
  if (d.length) recs.push({ title: "Possible causes to check", priority: "low", action: "Compare with the technical audit timeline (canonical, staging exposure) and competitor content updates.", expectedImpact: "Identifies root cause.", basis: "hypothesis", evidence: [{ table: "issues", figures: { openCritical: ctx.issues.openBySeverity.critical ?? 0 } }] });
  return { intent: "keywords_losing", answer: d.length ? `${d.length} tracked keyword(s) lost positions since the previous check.` : "No tracked keyword lost positions since the previous check.", recommendations: recs, dataGaps: gaps(gscGap(ctx)) };
}

function trafficDecline(ctx: AssistantContext): AssistantAnswer {
  if (!ctx.gsc.available && !ctx.ga4.available) {
    return { intent: "traffic_decline", answer: "Traffic data is unavailable: neither Search Console nor GA4 is connected, so a decline cannot be confirmed or explained.", recommendations: [{ title: "Connect Search Console and GA4", priority: "high", action: "Complete Google OAuth on the Integrations page and select the property.", expectedImpact: "Enables traffic monitoring and decline diagnosis.", basis: "verified", evidence: [{ table: "data_sources", figures: { gsc: "not connected", ga4: "not connected" } }] }], dataGaps: gaps(gscGap(ctx), ga4Gap(ctx)) };
  }
  const recs: AssistantRecommendation[] = [];
  const parts: string[] = [];
  if (ctx.gsc.available) {
    const g = ctx.gsc;
    parts.push(`Search Console clicks ${g.clicks} (${pct(g.clicks, g.prevClicks)} vs previous period), impressions ${g.impressions} (${pct(g.impressions, g.prevImpressions)}).`);
    for (const p of g.decliningPages.slice(0, 5)) recs.push({ title: `Clicks down on ${pathOf(p.url)}`, priority: p.prev - p.curr > 50 ? "high" : "medium", action: "Check rankings and snippet for this page; refresh content if outdated.", expectedImpact: "Recover lost clicks.", basis: "verified", evidence: [{ table: "gsc_daily", figures: { url: p.url, current: p.curr, previous: p.prev } }] });
    for (const q of g.decliningQueries.slice(0, 3)) recs.push({ title: `Query "${q.query}" lost clicks`, priority: "medium", action: "Review the ranking URL and competing results for this query.", expectedImpact: "Recover query traffic.", basis: "verified", evidence: [{ table: "gsc_daily", figures: { query: q.query, current: q.curr, previous: q.prev } }] });
    if (g.prevImpressions && g.impressions < g.prevImpressions * 0.85) recs.push({ title: "Impressions fell, suggesting lower rankings or reduced demand", priority: "medium", action: "Compare rank snapshots and seasonality before acting.", expectedImpact: "Diagnosis", basis: "hypothesis", evidence: [{ table: "gsc_daily", figures: { impressions: g.impressions, previous: g.prevImpressions } }] });
  }
  if (ctx.ga4.available) parts.push(`GA4 sessions ${ctx.ga4.sessions} (${pct(ctx.ga4.sessions, ctx.ga4.prevSessions)}).`);
  if ((ctx.issues.openBySeverity.critical ?? 0) > 0) recs.push({ title: "Critical technical issues may be contributing", priority: "high", action: "Resolve critical issues (bot blocking, staging canonicals, indexable staging host) first.", expectedImpact: "Removes indexing risks.", basis: "hypothesis", evidence: [{ table: "issues", ids: ctx.issues.top.filter((i) => i.severity === "critical").map((i) => i.id) }] });
  return { intent: "traffic_decline", answer: parts.join(" ") || "Traffic data is partial.", recommendations: recs, dataGaps: gaps(gscGap(ctx), ga4Gap(ctx)) };
}

function productPage(ctx: AssistantContext, message: string): AssistantAnswer {
  const named = ctx.products.find((p) => new RegExp(`\\b${p.key}\\b|\\b${p.name}\\b`, "i").test(message));
  const list = named ? [named] : [...ctx.products].sort((a, b) => b.issueCount - a.issueCount);
  const recs = list.slice(0, 5).filter((p) => p.issueCount > 0 || named).map<AssistantRecommendation>((p) => ({
    title: `${p.name}: ${p.issueCount} open issue(s)`,
    priority: p.issueTypes.some((t) => /canonical_to_staging|staging/.test(t)) ? "critical" : p.issueCount >= 3 ? "high" : "medium",
    action: `Fix ${p.issueTypes.map((t) => t.replace(/_/g, " ")).join(", ") || "on-page gaps"} on ${pathOf(p.url)}; generate product page recommendations in Content Intelligence.`,
    expectedImpact: "Better relevance and conversion on a revenue page.",
    basis: "verified",
    evidence: [{ table: "issues", ids: p.issueIds.slice(0, 20), figures: { url: p.url, keywordsMapped: p.keywordCount, bestPosition: p.bestPosition } }],
  }));
  const worst = list[0];
  return { intent: "product_page", answer: worst ? `${worst.name} (${pathOf(worst.url)}) has the most open issues (${worst.issueCount}).` : "No product page data is available yet.", recommendations: recs, dataGaps: gaps(crawlGap(ctx), rankGap(ctx)) };
}

function publishThisWeek(ctx: AssistantContext): AssistantAnswer {
  const recs = ctx.calendar.thisWeek.map<AssistantRecommendation>((c) => ({
    title: `${c.date}: ${c.title}`,
    priority: c.reviewStatus === "approved" ? "high" : "medium",
    action: c.reviewStatus === "approved" ? "Approved: schedule for publishing and record it as published afterwards." : `Review status is "${c.reviewStatus}": finish the draft and send it for approval.`,
    expectedImpact: c.keyword ? `Targets "${c.keyword}".` : "Supports the content plan.",
    basis: "verified",
    evidence: [{ table: "calendar_items", ids: [c.id], figures: { reviewStatus: c.reviewStatus, publishStatus: c.publishStatus } }],
  }));
  if (!recs.length) {
    for (const k of ctx.keywords.opportunities.slice(0, 3)) recs.push({ title: `Plan content for "${k.keyword}"`, priority: (k.relevance ?? 0) >= 5 ? "high" : "medium", action: "Generate a content brief and add it to the calendar.", expectedImpact: "New ranking opportunity for a relevant query.", basis: "verified", evidence: [{ table: "keywords", ids: [k.id], figures: { relevance: k.relevance, volume: k.volume ?? "unavailable", position: k.position } }] });
  }
  return { intent: "publish_this_week", answer: ctx.calendar.thisWeek.length ? `${ctx.calendar.thisWeek.length} item(s) are scheduled in the next 7 days; ${ctx.content.inReview} content item(s) are waiting for review.` : "Nothing is scheduled for the next 7 days. Suggested topics from the keyword list are below; generate a 90-day plan in the Content Calendar.", recommendations: recs, dataGaps: [] };
}

function competitors(ctx: AssistantContext): AssistantAnswer {
  const withMetrics = ctx.competitors.filter((c) => c.metricsSource && Object.keys(c.metrics).length);
  const recs: AssistantRecommendation[] = ctx.competitorGaps.slice(0, 6).map((g) => ({ title: `Competitors rank for "${g.keyword}"`, priority: g.competitors >= 2 ? "high" : "medium", action: "Create or improve a page targeting this keyword.", expectedImpact: "Close a visible competitive gap.", basis: "verified", evidence: [{ table: "competitor_keywords", figures: { competitors: g.competitors, bestPosition: g.best, volume: g.volume ?? "unavailable" } }] }));
  const answer = withMetrics.length
    ? `Competitor metrics are available for ${withMetrics.map((c) => c.name).join(", ")}. ${ctx.competitorGaps.length} keyword gap(s) where competitors rank top 10 and Premier PayFast does not rank top 20.`
    : `${ctx.competitors.length} competitors are tracked (${ctx.competitors.map((c) => c.name).join(", ")}), but no competitor metrics have been collected yet, so performance cannot be compared.`;
  return { intent: "competitors", answer, recommendations: recs, dataGaps: withMetrics.length ? [] : ["Competitor metrics unavailable until DataForSEO is connected and the competitor refresh job runs."] };
}

function merchantLeads(ctx: AssistantContext): AssistantAnswer {
  const recs: AssistantRecommendation[] = [];
  if (ctx.ga4.available) {
    for (const p of ctx.ga4.topLandingPages.slice(0, 3)) recs.push({ title: `${pathOf(p.page)}: ${p.keyEvents} key events from ${p.sessions} sessions`, priority: "medium", action: "Strengthen CTAs and forms on top lead-generating pages; replicate on weaker product pages.", expectedImpact: "More merchant enquiries from existing traffic.", basis: "verified", evidence: [{ table: "ga4_daily", figures: p }] });
  }
  const leadIssues = ctx.issues.top.filter((i) => /signup|contact|onecheckout|paypos|paylink|1bill|raastpay/.test(i.url ?? ""));
  if (leadIssues.length) recs.push({ title: "Fix issues on conversion pages", priority: "high", action: "Resolve open issues on product, sign-up and contact pages first.", expectedImpact: "Fewer barriers on lead paths.", basis: "verified", evidence: [{ table: "issues", ids: leadIssues.map((i) => i.id) }] });
  for (const k of ctx.keywords.opportunities.filter((k) => k.intent === "transactional" || k.intent === "commercial").slice(0, 3)) recs.push({ title: `Target commercial query "${k.keyword}"`, priority: "medium", action: "Ensure a product or landing page targets it with a clear sign-up CTA.", expectedImpact: "Attract high-intent merchant searches.", basis: "verified", evidence: [{ table: "keywords", ids: [k.id], figures: { relevance: k.relevance, intent: k.intent, volume: k.volume ?? "unavailable" } }] });
  recs.push({ title: "Track WhatsApp and form submissions as key events", priority: "medium", action: "Confirm generate_lead / form_submit / click_whatsapp events in GTM and GA4 key-event mapping.", expectedImpact: "Measurable lead attribution per page.", basis: "hypothesis", evidence: [{ table: "ga4_event_mappings" }] });
  return { intent: "merchant_leads", answer: ctx.ga4.available ? `GA4 recorded ${ctx.ga4.keyEvents} ${ctx.ga4.keyEventLabel} in the period (${pct(ctx.ga4.keyEvents, ctx.ga4.prevKeyEvents)}).` : "Lead data is unavailable until GA4 is connected; recommendations below rely on audit and keyword data.", recommendations: recs, dataGaps: gaps(ga4Gap(ctx)) };
}

function keywordPotential(ctx: AssistantContext): AssistantAnswer {
  const recs = ctx.keywords.opportunities.slice(0, 8).map<AssistantRecommendation>((k) => ({
    title: k.keyword,
    priority: (k.relevance ?? 0) >= 5 ? "high" : "medium",
    action: k.position && k.position <= 20 ? `Currently position ${k.position}: optimise the ranking page to reach the top 5.` : "Create or map a dedicated page and add it to the content calendar.",
    expectedImpact: `Business relevance ${k.relevance ?? "n/a"}/5${k.product ? ` for ${k.product}` : ""}.`,
    basis: "verified",
    evidence: [{ table: "keywords", ids: [k.id], figures: { relevance: k.relevance, opportunityScore: k.opportunity ?? "unavailable", volume: k.volume ?? "unavailable", position: k.position ?? "unavailable" } }],
  }));
  const noVolume = ctx.keywords.opportunities.every((k) => k.volume === null);
  return { intent: "keyword_potential", answer: `Ranked by business relevance${noVolume ? " (search volumes unavailable)" : " and opportunity score"}.`, recommendations: recs, dataGaps: gaps(noVolume ? "Search volume, difficulty and CPC are unavailable until DataForSEO or GSC data is collected." : null, rankGap(ctx)) };
}

function monthlyReport(ctx: AssistantContext): AssistantAnswer {
  const lines = [
    `SEO summary for ${ctx.project.name} (${ctx.generatedAt.slice(0, 10)}):`,
    ctx.crawl ? `- Health score: ${ctx.crawl.score ?? "n/a"} (${ctx.crawl.grade ?? "n/a"}), ${ctx.crawl.mode === "baseline" ? "manual baseline" : "latest crawl"} ${ctx.crawl.finishedAt?.slice(0, 10) ?? ""}.` : "- Health score: unavailable.",
    `- Open issues: ${Object.entries(ctx.issues.openBySeverity).map(([k, v]) => `${v} ${k}`).join(", ")}.`,
    ctx.gsc.available ? `- Search Console: ${ctx.gsc.clicks} clicks (${pct(ctx.gsc.clicks, ctx.gsc.prevClicks)}), ${ctx.gsc.impressions} impressions, avg position ${ctx.gsc.position.toFixed(1)}.` : "- Search Console: not connected.",
    ctx.ga4.available ? `- GA4: ${ctx.ga4.sessions} sessions, ${ctx.ga4.keyEvents} ${ctx.ga4.keyEventLabel}.` : "- GA4: not connected.",
    ctx.keywords.rankingsAvailable ? `- Keywords: ${ctx.keywords.ranked}/${ctx.keywords.total} ranked; ${ctx.keywords.improving.length} improved, ${ctx.keywords.declining.length} declined.` : `- Keywords: ${ctx.keywords.total} tracked, rankings not yet checked.`,
    `- Tasks: ${ctx.tasks.open} open, ${ctx.tasks.overdue} overdue, ${ctx.tasks.pendingApproval} awaiting approval.`,
    `- Content: ${ctx.content.drafts} drafts, ${ctx.content.inReview} in review, ${ctx.content.approved} approved; ${ctx.calendar.next30} calendar items in the next 30 days.`,
    ctx.aiVisibility.checks ? `- AI visibility (sampled): brand mentioned in ${ctx.aiVisibility.mentionRate}% and cited in ${ctx.aiVisibility.citationRate}% of ${ctx.aiVisibility.checks} observations.` : "- AI visibility: no sampled observations yet.",
    "For the full PDF/Excel report use the Reports module.",
  ];
  return { intent: "monthly_report", answer: lines.join("\n"), recommendations: technicalRecs(ctx, 3), dataGaps: gaps(gscGap(ctx), ga4Gap(ctx), rankGap(ctx), crawlGap(ctx)) };
}

function general(ctx: AssistantContext): AssistantAnswer {
  const base = improveToday(ctx);
  return { ...base, intent: "general", answer: `I answer from the platform's own data. ${base.answer} Try one of the suggested questions for a focused answer.` };
}

export function answerRuleBased(ctx: AssistantContext, message: string, intent: Intent = classifyIntent(message)): AssistantAnswer {
  switch (intent) {
    case "improve_today":
      return improveToday(ctx);
    case "keywords_losing":
      return keywordsLosing(ctx);
    case "traffic_decline":
      return trafficDecline(ctx);
    case "product_page":
      return productPage(ctx, message);
    case "publish_this_week":
      return publishThisWeek(ctx);
    case "competitors":
      return competitors(ctx);
    case "technical_priority": {
      const recs = technicalRecs(ctx, 8);
      return { intent, answer: `${ctx.issues.byType.length} issue types are open. Fix them in order of severity and reach; the top ${recs.length} are listed below.`, recommendations: recs, dataGaps: gaps(crawlGap(ctx)) };
    }
    case "merchant_leads":
      return merchantLeads(ctx);
    case "keyword_potential":
      return keywordPotential(ctx);
    case "monthly_report":
      return monthlyReport(ctx);
    default:
      return general(ctx);
  }
}

/** Validates and normalises a model's JSON answer; unverifiable recommendations become hypotheses. */
export function normaliseAiAnswer(intent: Intent, raw: unknown): AssistantAnswer | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.answer !== "string" || !r.answer.trim()) return null;
  const recs = Array.isArray(r.recommendations) ? r.recommendations : [];
  return {
    intent,
    answer: r.answer.trim(),
    recommendations: recs
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && typeof (x as Record<string, unknown>).title === "string")
      .slice(0, 10)
      .map((x) => {
        const evidence = Array.isArray(x.evidence) ? (x.evidence as unknown[]).filter((e): e is Evidence => !!e && typeof e === "object" && typeof (e as Evidence).table === "string") : [];
        return {
          title: String(x.title),
          priority: sevPriority(String(x.priority)),
          action: String(x.action ?? ""),
          expectedImpact: String(x.expectedImpact ?? ""),
          basis: x.basis === "verified" && evidence.length ? "verified" : "hypothesis",
          evidence,
        };
      }),
    dataGaps: Array.isArray(r.dataGaps) ? r.dataGaps.filter((g): g is string => typeof g === "string") : [],
  };
}
