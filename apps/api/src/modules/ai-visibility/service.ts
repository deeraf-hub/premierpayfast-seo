import type { Db } from "../../db/index.js";
import { insert, nowIso, parseJson, toJson, upsert } from "../../db/helpers.js";
import { AppError } from "../../core/errors.js";
import { setDataSource } from "../../core/datasources.js";
import type { ProjectRow } from "../../core/request.js";
import { generateGrounded, isGeminiConfigured } from "../../integrations/ai.js";
import { AI_SEARCH_AGENTS } from "../crawler/robots.js";
import type { JobContext } from "../automation/scheduler.js";
import { detect, excerpt } from "./detect.js";

export const SAMPLED_DISCLAIMER =
  "AI visibility results are sampled observations: one answer from one engine at one point in time. They are not rankings, share-of-voice measurements or comprehensive coverage, and answers vary between runs, users and locations.";

export const ENGINES = [
  { key: "gemini_grounded", name: "Gemini with Google Search grounding", method: "sampled", api: true },
  { key: "chatgpt_search", name: "ChatGPT search", method: "manual", api: false },
  { key: "perplexity", name: "Perplexity", method: "manual", api: false },
  { key: "copilot", name: "Microsoft Copilot", method: "manual", api: false },
  { key: "google_ai_overviews", name: "Google AI Overviews", method: "manual", api: false },
] as const;
export const ENGINE_KEYS = ENGINES.map((e) => e.key) as [string, ...string[]];

export async function engineStatuses(db: Db, projectId: number) {
  const gemini = await isGeminiConfigured(db, projectId);
  return ENGINES.map((e) =>
    e.api
      ? { ...e, status: gemini ? "connected" : "not_configured", manualEntry: true, reason: gemini ? null : "Add a Gemini API key on the Integrations page to run sampled checks." }
      : { ...e, status: "not_connected", manualEntry: true, reason: "No permitted API is configured for this engine. Record manual observations instead (automated scraping of AI engines is not used)." },
  );
}

// ---------------------------------------------------------------- brand context

export async function brandContext(db: Db, project: ProjectRow) {
  const settings = parseJson<{ legacyDomains?: string[] }>(project.settings, {});
  const competitors = await db.all<{ name: string; domain: string }>("SELECT name, domain FROM competitors WHERE project_id = ? AND is_active = 1", [project.id]);
  return {
    brandTerms: parseJson<string[]>(project.brand_terms, ["Premier PayFast"]),
    ownDomains: [project.domain, ...(settings.legacyDomains ?? [])].map((d) => d.replace(/^www\./, "")),
    competitors,
  };
}

// ---------------------------------------------------------------- sampled checks

export interface QuestionRow {
  id: number;
  question: string;
  category: string | null;
  product: string | null;
  is_active: number;
}

const ASK_SYSTEM = "Answer the user's question as a helpful assistant would for a business owner in Pakistan. Use web search. Name specific companies and cite sources where relevant.";

export async function runSampledChecks(db: Db, project: ProjectRow, questionIds?: number[], log?: (m: string) => void) {
  const where = questionIds?.length ? `AND id IN (${questionIds.map(() => "?").join(",")})` : "";
  const questions = await db.all<QuestionRow>(`SELECT * FROM ai_questions WHERE project_id = ? AND is_active = 1 ${where} ORDER BY id LIMIT 25`, [project.id, ...(questionIds ?? [])]);
  const ctx = await brandContext(db, project);
  const results: Array<Record<string, unknown>> = [];
  const errors: Array<{ questionId: number; error: string }> = [];
  for (const q of questions) {
    try {
      const res = await generateGrounded(db, project.id, { prompt: q.question, system: ASK_SYSTEM });
      const d = detect({ text: res.text, sources: res.sources, ...ctx });
      const id = await insert(db, "ai_visibility_checks", {
        project_id: project.id,
        question_id: q.id,
        engine: "gemini_grounded",
        checked_at: nowIso(),
        brand_mentioned: d.brandMentioned ? 1 : 0,
        brand_cited: d.brandCited ? 1 : 0,
        cited_urls: toJson(d.citedUrls),
        competitors_mentioned: toJson(d.competitorsMentioned),
        response_excerpt: excerpt(res.text, d.matchedTerms),
        method: "sampled",
        notes: toJson({ model: res.model, mentionStrength: d.mentionStrength, matchedTerms: d.matchedTerms, ownCitations: d.ownCitations, searchQueries: res.searchQueries, detectionNotes: d.notes }),
      });
      results.push({ id, questionId: q.id, brandMentioned: d.brandMentioned, brandCited: d.brandCited, competitors: d.competitorsMentioned });
    } catch (err) {
      if (err instanceof AppError && (err.code === "budget_exceeded" || err.code === "integration_not_configured")) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      errors.push({ questionId: q.id, error: msg });
      log?.(`question ${q.id} failed: ${msg}`);
    }
  }
  await setDataSource(db, project.id, "ai-visibility", results.length ? "live" : "partial", { lastSampledRun: nowIso(), sampled: results.length, errors: errors.length, method: "sampled" }, errors.length && !results.length ? errors[0].error : null);
  return { method: "sampled", engine: "gemini_grounded", disclaimer: SAMPLED_DISCLAIMER, checked: results.length, results, errors };
}

export async function recordManualCheck(
  db: Db,
  project: ProjectRow,
  input: { questionId: number; engine: string; observedAt?: string | null; responseText?: string | null; brandMentioned?: boolean; brandCited?: boolean; citedUrls?: string[]; competitorsMentioned?: string[]; notes?: string | null },
  userId: number | null,
) {
  const ctx = await brandContext(db, project);
  const auto = input.responseText ? detect({ text: input.responseText, sources: (input.citedUrls ?? []).map((u) => ({ uri: u, title: "" })), ...ctx }) : null;
  const id = await insert(db, "ai_visibility_checks", {
    project_id: project.id,
    question_id: input.questionId,
    engine: input.engine,
    checked_at: input.observedAt ?? nowIso(),
    brand_mentioned: (input.brandMentioned ?? auto?.brandMentioned ?? false) ? 1 : 0,
    brand_cited: (input.brandCited ?? auto?.brandCited ?? false) ? 1 : 0,
    cited_urls: toJson(input.citedUrls ?? auto?.citedUrls ?? []),
    competitors_mentioned: toJson(input.competitorsMentioned ?? auto?.competitorsMentioned ?? []),
    response_excerpt: input.responseText ? excerpt(input.responseText, auto?.matchedTerms ?? []) : null,
    method: "manual",
    notes: toJson({ recordedBy: userId, note: input.notes ?? null, autoDetected: auto ? { mentionStrength: auto.mentionStrength, matchedTerms: auto.matchedTerms, detectionNotes: auto.notes } : null }),
  });
  return { id, autoDetected: auto };
}

export function checkToDto(r: Record<string, unknown>) {
  return {
    id: r.id,
    questionId: r.question_id,
    question: r.question ?? null,
    category: r.category ?? null,
    product: r.product ?? null,
    engine: r.engine,
    checkedAt: r.checked_at,
    brandMentioned: Number(r.brand_mentioned) === 1,
    brandCited: Number(r.brand_cited) === 1,
    citedUrls: parseJson<string[]>(r.cited_urls, []),
    competitorsMentioned: parseJson<string[]>(r.competitors_mentioned, []),
    responseExcerpt: r.response_excerpt,
    method: r.method,
    notes: parseJson<Record<string, unknown> | string | null>(r.notes, (r.notes as string) ?? null),
    label: r.method === "manual" ? "Manual observation" : "Sampled observation",
  };
}

// ---------------------------------------------------------------- summary

function rate(n: number, d: number): number | null {
  return d ? Math.round((n / d) * 1000) / 10 : null;
}

export async function visibilitySummary(db: Db, projectId: number) {
  const rows = await db.all<Record<string, unknown>>(
    "SELECT v.*, q.category, q.product, q.question FROM ai_visibility_checks v LEFT JOIN ai_questions q ON q.id = v.question_id WHERE v.project_id = ? ORDER BY v.checked_at",
    [projectId],
  );
  const group = (key: (r: Record<string, unknown>) => string) => {
    const m = new Map<string, { checks: number; mentioned: number; cited: number }>();
    for (const r of rows) {
      const k = key(r);
      const e = m.get(k) ?? { checks: 0, mentioned: 0, cited: 0 };
      e.checks++;
      e.mentioned += Number(r.brand_mentioned);
      e.cited += Number(r.brand_cited);
      m.set(k, e);
    }
    return [...m].map(([k, e]) => ({ key: k, ...e, mentionRate: rate(e.mentioned, e.checks), citationRate: rate(e.cited, e.checks) }));
  };
  const comp = new Map<string, number>();
  for (const r of rows) for (const c of parseJson<string[]>(r.competitors_mentioned, [])) comp.set(c, (comp.get(c) ?? 0) + 1);
  // Latest observation per question + engine.
  const latest = new Map<string, Record<string, unknown>>();
  for (const r of rows) latest.set(`${r.question_id}|${r.engine}`, r);
  const entity = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM ai_entity_checks WHERE project_id = ? GROUP BY status", [projectId]);
  const mentioned = rows.filter((r) => Number(r.brand_mentioned)).length;
  const cited = rows.filter((r) => Number(r.brand_cited)).length;
  return {
    disclaimer: SAMPLED_DISCLAIMER,
    available: rows.length > 0,
    reason: rows.length ? null : "No sampled or manual observations recorded yet.",
    totals: { checks: rows.length, mentioned, cited, mentionRate: rate(mentioned, rows.length), citationRate: rate(cited, rows.length), sampled: rows.filter((r) => r.method === "sampled").length, manual: rows.filter((r) => r.method === "manual").length },
    lastCheckedAt: rows.length ? rows[rows.length - 1].checked_at : null,
    byCategory: group((r) => String(r.category ?? "uncategorised")),
    byProduct: group((r) => String(r.product ?? "brand/general")),
    byEngine: group((r) => String(r.engine)),
    trend: group((r) => String(r.checked_at).slice(0, 10)).map((t) => ({ date: t.key, checks: t.checks, mentioned: t.mentioned, cited: t.cited, mentionRate: t.mentionRate, citationRate: t.citationRate })),
    competitorMentions: [...comp].map(([name, count]) => ({ name, count, shareOfChecks: rate(count, rows.length) })).sort((a, b) => b.count - a.count),
    latestByQuestion: [...latest.values()].map(checkToDto),
    entityReadiness: Object.fromEntries(entity.map((e) => [e.status, Number(e.c)])),
  };
}

// ---------------------------------------------------------------- entity / readiness checks

export interface EntitySnapshot {
  realCrawl: { id: number; status: string; wafBlocked: boolean; htmlPages: number; robotsStatus: number | null; blockedAgents: string[]; finishedAt: string | null } | null;
  baselineChecks: Array<{ key: string; status: string; detail?: string }>;
  openIssues: Record<string, Array<{ id: number; url: string | null }>>;
  pages: Array<{ url: string; jsonLdTypes: string[]; source: "crawler" | "manual_inspection" }>;
  productPaths: Array<{ key: string; name: string; path: string }>;
  baseUrl: string;
}

export interface EntityCheck {
  key: string;
  label: string;
  status: "pass" | "fail" | "unverified";
  detail: string;
  evidence: Record<string, unknown>;
}

const ORG_TYPES = ["Organization", "Corporation", "FinancialService", "LocalBusiness"];
const PRODUCT_TYPES = ["Service", "Product", "FinancialProduct", "WebPage"];

function pathOf(u: string): string {
  try {
    return new URL(u).pathname;
  } catch {
    return u;
  }
}

/** Pure evaluation of AI-readiness checks from a data snapshot. */
export function evaluateEntityChecks(s: EntitySnapshot): EntityCheck[] {
  const out: EntityCheck[] = [];
  const issues = (t: string) => s.openIssues[t] ?? [];
  const baseline = (k: string) => s.baselineChecks.find((c) => c.key === k);
  const crawledPages = s.pages.filter((p) => p.source === "crawler");
  const home = crawledPages.find((p) => pathOf(p.url) === "/" || pathOf(p.url) === "");
  const usableCrawl = s.realCrawl && !s.realCrawl.wafBlocked && s.realCrawl.htmlPages > 0;

  // 1. AI crawler access
  {
    const aiBlocked = s.realCrawl ? s.realCrawl.blockedAgents.map((a) => a.toLowerCase()).filter((a) => AI_SEARCH_AGENTS.includes(a)) : [];
    const issue = issues("robots_blocks_ai_agents");
    const waf = issues("blocked_by_waf");
    if (aiBlocked.length || issue.length) {
      out.push({ key: "ai_crawler_access", label: "AI answer-engine crawlers allowed (robots.txt)", status: "fail", detail: `robots.txt disallows AI agents${aiBlocked.length ? `: ${aiBlocked.join(", ")}` : ""}. Blocked agents cannot fetch pages to cite them.`, evidence: { blockedAgents: aiBlocked, issueIds: issue.map((i) => i.id), crawlId: s.realCrawl?.id ?? null, wafBlocked: waf.length > 0 } });
    } else if (s.realCrawl && s.realCrawl.robotsStatus === 200) {
      out.push({ key: "ai_crawler_access", label: "AI answer-engine crawlers allowed (robots.txt)", status: waf.length ? "fail" : "pass", detail: waf.length ? "robots.txt allows AI agents, but bot protection challenges automated clients." : "No AI agents are disallowed in robots.txt.", evidence: { crawlId: s.realCrawl.id, wafIssueIds: waf.map((i) => i.id) } });
    } else {
      const b = baseline("ai_agents");
      out.push({ key: "ai_crawler_access", label: "AI answer-engine crawlers allowed (robots.txt)", status: (b?.status as EntityCheck["status"]) === "pass" ? "pass" : b?.status === "fail" ? "fail" : "unverified", detail: b?.detail ?? "robots.txt has not been fetched yet.", evidence: { source: b ? "baseline" : "none" } });
    }
  }

  // 2/3. Organization and WebSite schema on the home page
  const orgIssue = issues("structured_data_missing").filter((i) => i.url && (pathOf(i.url) === "/" || pathOf(i.url) === ""));
  for (const [key, label, types] of [["organization_schema", "Organization schema on the home page", ORG_TYPES], ["website_schema", "WebSite schema on the home page", ["WebSite"]]] as const) {
    if (home && home.jsonLdTypes.some((t) => (types as readonly string[]).includes(t))) out.push({ key, label, status: "pass", detail: `Found: ${home.jsonLdTypes.join(", ")}`, evidence: { url: home.url, types: home.jsonLdTypes } });
    else if (home) out.push({ key, label, status: "fail", detail: `Not found on the crawled home page (present: ${home.jsonLdTypes.join(", ") || "none"}).`, evidence: { url: home.url, types: home.jsonLdTypes } });
    else if (orgIssue.length) out.push({ key, label, status: "fail", detail: "No JSON-LD on the home page (baseline audit).", evidence: { issueIds: orgIssue.map((i) => i.id), source: "issues" } });
    else out.push({ key, label, status: "unverified", detail: "Home page structured data not captured yet.", evidence: {} });
  }

  // 4. FAQPage schema
  {
    const faqPage = crawledPages.find((p) => /faq/i.test(pathOf(p.url)));
    const faqIssue = [...issues("structured_data_type_missing"), ...issues("structured_data_missing")].filter((i) => i.url && /faq/i.test(i.url));
    if (faqPage?.jsonLdTypes.includes("FAQPage")) out.push({ key: "faq_schema", label: "FAQPage schema on the FAQ page", status: "pass", detail: "FAQPage markup present.", evidence: { url: faqPage.url } });
    else if (faqPage || faqIssue.length) out.push({ key: "faq_schema", label: "FAQPage schema on the FAQ page", status: "fail", detail: "FAQ page has no FAQPage markup, so answer engines cannot extract the Q&A pairs reliably.", evidence: { url: faqPage?.url ?? faqIssue[0]?.url, issueIds: faqIssue.map((i) => i.id) } });
    else out.push({ key: "faq_schema", label: "FAQPage schema on the FAQ page", status: "unverified", detail: "FAQ page not crawled yet.", evidence: {} });
  }

  // 5. Product information structure
  {
    const perProduct = s.productPaths.map((p) => {
      const url = `${s.baseUrl}${p.path}`;
      const match = (u: string | null) => !!u && pathOf(u).replace(/\/$/, "") === p.path.replace(/\/$/, "");
      const problems = ["thin_content", "structured_data_missing", "meta_description_missing", "meta_description_too_long", "h1_missing", "h1_multiple", "canonical_to_staging"].flatMap((t) => issues(t).filter((i) => match(i.url)).map((i) => ({ type: t, id: i.id })));
      const page = crawledPages.find((pg) => match(pg.url));
      const hasSchema = page ? page.jsonLdTypes.some((t) => PRODUCT_TYPES.includes(t)) : null;
      return { product: p.name, url, problems, structuredData: hasSchema, crawled: Boolean(page) };
    });
    const anyData = perProduct.some((p) => p.crawled || p.problems.length);
    const failing = perProduct.filter((p) => p.problems.length || p.structuredData === false);
    out.push({
      key: "product_information_structure",
      label: "Product pages structured for extraction (unique copy, meta, single H1, Service/Product schema)",
      status: !anyData ? "unverified" : failing.length ? "fail" : "pass",
      detail: !anyData ? "Product pages not analysed yet." : failing.length ? `${failing.length} of ${perProduct.length} product pages have structural gaps.` : "All product pages passed the structural checks.",
      evidence: { products: perProduct },
    });
  }

  // 6. Brand consistency (legacy brand references)
  {
    const legacy = issues("legacy_brand_reference");
    if (legacy.length) out.push({ key: "brand_consistency", label: "Consistent brand naming (no legacy 'gopayfast' references)", status: "fail", detail: `Legacy brand references on ${legacy.length} URL(s). Mixed names weaken entity consolidation in AI answers.`, evidence: { issueIds: legacy.slice(0, 50).map((i) => i.id), urls: legacy.slice(0, 10).map((i) => i.url) } });
    else if (usableCrawl) out.push({ key: "brand_consistency", label: "Consistent brand naming (no legacy 'gopayfast' references)", status: "pass", detail: "No legacy brand references found in the latest crawl.", evidence: { crawlId: s.realCrawl!.id } });
    else out.push({ key: "brand_consistency", label: "Consistent brand naming (no legacy 'gopayfast' references)", status: "unverified", detail: "Needs a full crawl.", evidence: {} });
  }

  // 7. Staging duplicate exposure
  {
    const st = [...issues("staging_host_indexable"), ...issues("canonical_to_staging"), ...issues("staging_assets")];
    const bl = s.baselineChecks.filter((c) => c.key.startsWith("staging:"));
    if (st.length || bl.some((c) => c.status === "fail")) out.push({ key: "staging_duplicate_exposure", label: "No indexable staging/duplicate copy of the site", status: "fail", detail: "A staging host or staging references are publicly exposed; AI engines may cite or learn from the duplicate.", evidence: { issueIds: st.map((i) => i.id), urls: [...new Set(st.map((i) => i.url))].slice(0, 10), baseline: bl } });
    else if (usableCrawl || bl.length) out.push({ key: "staging_duplicate_exposure", label: "No indexable staging/duplicate copy of the site", status: "pass", detail: "No staging exposure recorded.", evidence: { baseline: bl } });
    else out.push({ key: "staging_duplicate_exposure", label: "No indexable staging/duplicate copy of the site", status: "unverified", detail: "Staging hosts not checked yet.", evidence: {} });
  }

  // 8. Knowledge graph / sameAs readiness
  {
    const org = out.find((c) => c.key === "organization_schema");
    if (org?.status === "fail") out.push({ key: "knowledge_graph_sameas", label: "Knowledge-graph readiness (Organization sameAs links)", status: "fail", detail: "There is no Organization markup to carry sameAs links to official profiles.", evidence: { dependsOn: "organization_schema" } });
    else out.push({ key: "knowledge_graph_sameas", label: "Knowledge-graph readiness (Organization sameAs links)", status: "unverified", detail: "sameAs properties are not captured by the crawler; verify the Organization markup lists official profiles (LinkedIn, Facebook, etc.).", evidence: {} });
  }
  return out;
}

export async function loadEntitySnapshot(db: Db, project: ProjectRow): Promise<EntitySnapshot> {
  const real = await db.get<{ id: number; status: string; summary: string; finished_at: string | null }>(
    "SELECT id, status, summary, finished_at FROM crawls WHERE project_id = ? AND mode <> 'baseline' AND status IN ('completed','blocked','cancelled') ORDER BY created_at DESC LIMIT 1",
    [project.id],
  );
  const rs = real ? parseJson<{ wafBlocked?: boolean; htmlPages?: number; robots?: { status?: number; blockedAgents?: string[] } | null }>(real.summary, {}) : null;
  const base = await db.get<{ summary: string }>("SELECT summary FROM crawls WHERE project_id = ? AND mode = 'baseline' ORDER BY created_at DESC LIMIT 1", [project.id]);
  const baselineChecks = base ? parseJson<{ checks?: Array<{ key: string; status: string; detail?: string }> }>(base.summary, {}).checks ?? [] : [];
  const issueRows = await db.all<{ id: number; issue_type: string; url: string | null }>("SELECT id, issue_type, url FROM issues WHERE project_id = ? AND status IN ('open','in_progress')", [project.id]);
  const openIssues: EntitySnapshot["openIssues"] = {};
  for (const r of issueRows) (openIssues[r.issue_type] ??= []).push({ id: r.id, url: r.url });
  const pageRows = real ? await db.all<{ url: string; json_ld: string }>("SELECT url, json_ld FROM pages WHERE crawl_id = ? AND status_code = 200", [real.id]) : [];
  const settings = parseJson<{ products?: Array<{ key: string; name: string; path: string }> }>(project.settings, {});
  return {
    realCrawl: real ? { id: real.id, status: real.status, wafBlocked: Boolean(rs?.wafBlocked), htmlPages: Number(rs?.htmlPages ?? 0), robotsStatus: rs?.robots?.status ?? null, blockedAgents: rs?.robots?.blockedAgents ?? [], finishedAt: real.finished_at } : null,
    baselineChecks,
    openIssues,
    pages: pageRows.map((p) => ({ url: p.url, jsonLdTypes: parseJson<Array<{ types?: string[] }>>(p.json_ld, []).flatMap((j) => j.types ?? []), source: "crawler" as const })),
    productPaths: settings.products ?? [],
    baseUrl: project.base_url.replace(/\/$/, ""),
  };
}

export async function runEntityChecks(db: Db, project: ProjectRow): Promise<EntityCheck[]> {
  const checks = evaluateEntityChecks(await loadEntitySnapshot(db, project));
  const now = nowIso();
  for (const c of checks) {
    await upsert(db, "ai_entity_checks", { project_id: project.id, check_key: c.key, label: c.label, status: c.status, detail: c.detail, evidence: toJson(c.evidence), checked_at: now }, ["project_id", "check_key"]);
  }
  return checks;
}

export async function runScheduledCheck(ctx: JobContext): Promise<Record<string, unknown>> {
  const { db, project } = ctx;
  const checks = await runEntityChecks(db, project);
  ctx.step("entity_checks", "ok", `${checks.filter((c) => c.status === "pass").length} pass, ${checks.filter((c) => c.status === "fail").length} fail, ${checks.filter((c) => c.status === "unverified").length} unverified`);
  const stats: Record<string, unknown> = { entityChecks: checks.length, failing: checks.filter((c) => c.status === "fail").map((c) => c.key) };
  if (!(await isGeminiConfigured(db, project.id))) {
    ctx.step("sampled_checks", "skipped", "Gemini not configured");
    await setDataSource(db, project.id, "ai-visibility", "partial", { entityChecks: checks.length, sampled: 0 }, "Gemini not configured: entity checks only");
    return { ...stats, sampled: 0, sampledSkipped: "gemini_not_configured" };
  }
  try {
    const res = await runSampledChecks(db, project, undefined, ctx.log);
    ctx.step("sampled_checks", res.checked === 0 && res.errors.length ? "failed" : "ok", `${res.checked} sampled observations, ${res.errors.length} errors`);
    return { ...stats, sampled: res.checked, errors: res.errors.length, method: "sampled" };
  } catch (err) {
    if (err instanceof AppError && err.code === "budget_exceeded") {
      ctx.step("sampled_checks", "skipped", "Gemini monthly budget reached");
      return { ...stats, sampled: 0, sampledSkipped: "budget_exceeded" };
    }
    throw err;
  }
}
