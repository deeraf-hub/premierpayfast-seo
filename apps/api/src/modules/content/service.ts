import type { Db } from "../../db/index.js";
import { daysAgoDate, insert, nowIso, parseJson, toJson, update } from "../../db/helpers.js";
import { AppError, badRequest, conflict, notConfigured, notFound } from "../../core/errors.js";
import { setDataSource } from "../../core/datasources.js";
import type { ProjectRow } from "../../core/request.js";
import { FINANCIAL_GUARDRAILS, generate, isAiAvailable } from "../../integrations/ai.js";
import { PRODUCTS } from "../../seed/index.js";
import { resolveMissingRecommendations, upsertRecommendation } from "../recommendations/service.js";
import type { JobContext } from "../automation/scheduler.js";
import {
  baseMeta,
  buildAiPrompt,
  CONTENT_TYPE_DEFS,
  generateRuleBased,
  mergeAiOutput,
  type ContentMeta,
  type ContentStatus,
  type ContentType,
  type GenContext,
  type GeneratedContent,
  type Intent,
  type IssueInfo,
  type KeywordInfo,
  type PageInfo,
  type ProductInfo,
  type SitePage,
} from "./generators.js";

export interface ContentRow {
  id: number;
  project_id: number;
  type: string;
  title: string;
  target_keyword: string | null;
  intent: string | null;
  audience: string | null;
  product: string | null;
  status: string;
  body: string | null;
  meta: string;
  provider: string | null;
  created_by: number | null;
  approved_by: number | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

export function contentToDto(row: ContentRow & { created_by_name?: string | null; approved_by_name?: string | null }) {
  const meta = parseJson<Record<string, unknown>>(row.meta, {});
  return {
    id: row.id,
    projectId: row.project_id,
    type: row.type,
    typeLabel: CONTENT_TYPE_DEFS.find((d) => d.key === row.type)?.label ?? row.type,
    title: row.title,
    targetKeyword: row.target_keyword,
    intent: row.intent,
    audience: row.audience,
    product: row.product,
    status: row.status,
    body: row.body,
    meta,
    generatedBy: (meta.generatedBy as string) ?? "manual",
    provider: row.provider,
    verifyPlaceholders: (row.body?.match(/\[VERIFY/g) ?? []).length,
    createdBy: row.created_by,
    createdByName: row.created_by_name ?? null,
    approvedBy: row.approved_by,
    approvedByName: row.approved_by_name ?? null,
    approvedAt: row.approved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    label: (meta.generatedBy as string) === "ai" ? "AI-generated draft – requires human review" : (meta.generatedBy as string) === "rule_based" ? "Rule-based draft built from platform data" : "Manually written",
  };
}

// ---------------------------------------------------------------- products

export function projectProducts(project: Pick<ProjectRow, "settings">): ProductInfo[] {
  const settings = parseJson<{ products?: Array<{ key: string; name: string; path: string; themes?: string[] }> }>(project.settings, {});
  const list = settings.products?.length ? settings.products : PRODUCTS;
  return list.map((p) => ({
    key: p.key,
    name: p.name,
    path: p.path,
    themes: p.themes ?? PRODUCTS.find((x) => x.key === p.key)?.themes ?? [],
  }));
}

// ---------------------------------------------------------------- context from the database

export interface GenerateInput {
  type: ContentType;
  targetKeyword?: string | null;
  product?: string | null;
  url?: string | null;
  topic?: string | null;
  audience?: string | null;
  intent?: Intent | null;
  count?: number;
}

function urlVariants(url: string): string[] {
  const out = new Set<string>([url]);
  out.add(url.endsWith("/") ? url.slice(0, -1) : `${url}/`);
  try {
    const u = new URL(url);
    const alt = u.hostname.startsWith("www.") ? u.hostname.slice(4) : `www.${u.hostname}`;
    for (const v of [...out]) out.add(v.replace(u.hostname, alt));
  } catch {
    /* relative */
  }
  return [...out];
}

export async function loadPage(db: Db, projectId: number, url: string): Promise<PageInfo | null> {
  const variants = urlVariants(url);
  const row = await db.get<Record<string, unknown>>(
    `SELECT p.*, c.mode AS crawl_mode FROM pages p JOIN crawls c ON c.id = p.crawl_id WHERE p.project_id = ? AND p.normalized_url IN (${variants.map(() => "?").join(",")}) ORDER BY p.id DESC LIMIT 1`,
    [projectId, ...variants],
  );
  if (!row) return null;
  const manual = row.crawl_mode === "baseline";
  const jsonLd = parseJson<Array<{ types?: string[] }>>(row.json_ld, []);
  return {
    url: String(row.url),
    title: (row.title as string) ?? null,
    metaDescription: (row.meta_description as string) ?? null,
    h1: parseJson<string[]>(row.h1, []),
    wordCount: manual ? null : Number(row.word_count ?? 0),
    imagesMissingAlt: parseJson<string[]>(row.images_missing_alt, []),
    jsonLdTypes: jsonLd.flatMap((j) => j.types ?? []),
    source: manual ? "manual_inspection" : "crawler",
  };
}

export async function loadSitePages(db: Db, project: ProjectRow): Promise<SitePage[]> {
  const latest = await db.get<{ id: number }>("SELECT id FROM crawls WHERE project_id = ? AND pages_crawled > 0 ORDER BY created_at DESC LIMIT 1", [project.id]);
  const rows = latest
    ? await db.all<{ url: string; title: string | null }>("SELECT url, title FROM pages WHERE crawl_id = ? AND (status_code = 200 OR status_code IS NULL) ORDER BY depth, url LIMIT 300", [latest.id])
    : [];
  const pages: SitePage[] = rows.map((r) => ({ url: r.url, title: r.title }));
  const settings = parseJson<{ keyPages?: string[] }>(project.settings, {});
  const base = project.base_url.replace(/\/$/, "");
  for (const p of settings.keyPages ?? []) {
    const url = `${base}${p}`;
    if (!pages.some((x) => x.url === url)) pages.push({ url, title: null });
  }
  return pages;
}

export async function loadKeyword(db: Db, projectId: number, keyword: string): Promise<KeywordInfo | null> {
  const row = await db.get<Record<string, unknown>>(
    "SELECT k.*, c.name AS cluster_name FROM keywords k LEFT JOIN keyword_clusters c ON c.id = k.cluster_id WHERE k.project_id = ? AND LOWER(k.keyword) = LOWER(?)",
    [projectId, keyword],
  );
  return row ? keywordFromRow(row) : null;
}

export function keywordFromRow(row: Record<string, unknown>): KeywordInfo {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    keyword: String(row.keyword),
    intent: (row.intent as string) ?? null,
    product: (row.product as string) ?? null,
    cluster: (row.cluster_name as string) ?? null,
    volume: num(row.volume),
    difficulty: num(row.difficulty),
    relevance: num(row.business_relevance),
    targetUrl: (row.target_url as string) ?? (row.recommended_url as string) ?? null,
    currentPosition: num(row.current_position),
  };
}

export async function buildGenContext(db: Db, project: ProjectRow, input: GenerateInput): Promise<GenContext> {
  const products = projectProducts(project);
  const keyword = input.targetKeyword ? await loadKeyword(db, project.id, input.targetKeyword) : null;
  let product = products.find((p) => p.key === input.product) ?? null;
  if (!product && keyword?.product) product = products.find((p) => p.key === keyword.product) ?? null;
  if (!product && input.url) product = products.find((p) => input.url!.includes(p.path)) ?? null;

  const base = project.base_url.replace(/\/$/, "");
  const pageUrl = input.url ?? (["product_page_recommendations", "content_refresh", "image_alt_text", "structured_data"].includes(input.type) && product ? `${base}${product.path}` : keyword?.targetUrl ?? null);
  const page = pageUrl ? await loadPage(db, project.id, pageUrl) : null;

  // Supporting keywords: same cluster first, then same product.
  const clusterRow = input.targetKeyword ? await db.get<{ cluster_id: number | null }>("SELECT cluster_id FROM keywords WHERE project_id = ? AND LOWER(keyword) = LOWER(?)", [project.id, input.targetKeyword]) : undefined;
  const clusterId = clusterRow?.cluster_id ?? -1;
  const support =
    clusterId > 0 || product
      ? await db.all<{ keyword: string }>(
          `SELECT k.keyword FROM keywords k WHERE k.project_id = ? AND LOWER(k.keyword) <> LOWER(?) AND (k.cluster_id = ? OR k.product = ?)
           ORDER BY CASE WHEN k.cluster_id = ? THEN 0 ELSE 1 END, COALESCE(k.business_relevance, 0) DESC, COALESCE(k.volume, 0) DESC LIMIT 10`,
          [project.id, input.targetKeyword ?? "", clusterId, product?.key ?? "__none__", clusterId],
        )
      : [];

  const issueRows = await db.all<Record<string, unknown>>(
    page
      ? `SELECT id, issue_type, severity, url, title, recommendation, evidence FROM issues WHERE project_id = ? AND status IN ('open','in_progress') AND url IN (${urlVariants(page.url).map(() => "?").join(",")}) ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END LIMIT 50`
      : "SELECT id, issue_type, severity, url, title, recommendation, evidence FROM issues WHERE project_id = ? AND status IN ('open','in_progress') AND category IN ('content','on_page') ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END LIMIT 30",
    page ? [project.id, ...urlVariants(page.url)] : [project.id],
  );
  const issues: IssueInfo[] = issueRows.map((r) => ({ id: Number(r.id), type: String(r.issue_type), severity: String(r.severity), url: (r.url as string) ?? null, title: String(r.title), recommendation: (r.recommendation as string) ?? null, evidence: parseJson(r.evidence, {}) }));

  const qRows = await db.all<{ question: string }>(
    "SELECT question FROM ai_questions WHERE project_id = ? AND is_active = 1 AND (product = ? OR (CAST(? AS TEXT) IS NULL AND product IS NULL)) ORDER BY id LIMIT 6",
    [project.id, product?.key ?? null, product?.key ?? null],
  );

  return {
    brand: "Premier PayFast",
    siteUrl: base,
    type: input.type,
    targetKeyword: input.targetKeyword ?? null,
    topic: input.topic ?? null,
    product,
    intent: input.intent ?? null,
    audience: input.audience ?? null,
    keyword,
    supportingKeywords: support.map((s) => s.keyword),
    page,
    sitePages: await loadSitePages(db, project),
    issues,
    questions: qRows.map((q) => q.question),
    count: Math.max(1, Math.min(input.count ?? 10, 30)),
  };
}

// ---------------------------------------------------------------- generation

export type GenerationMode = "auto" | "ai" | "rule_based";

export async function generateContent(db: Db, project: ProjectRow, input: GenerateInput, mode: GenerationMode): Promise<{ content: GeneratedContent; warnings: string[]; aiAvailable: boolean }> {
  const ctx = await buildGenContext(db, project, input);
  const aiAvailable = await isAiAvailable(db, project.id);
  const warnings: string[] = [];
  const ruleDraft = generateRuleBased(ctx);

  const useAi = mode === "ai" || (mode === "auto" && aiAvailable) || (ruleDraft === null && mode !== "rule_based");
  if (!useAi) {
    if (!ruleDraft) throw badRequest(`"${input.type}" needs an AI provider; rule-based generation is not available for free-text drafts.`);
    if (!aiAvailable) warnings.push("No AI provider configured: produced a rule-based draft from platform data.");
    return { content: ruleDraft, warnings, aiAvailable };
  }
  if (!aiAvailable) throw notConfigured("AI provider (Gemini)", `Add a Gemini API key on the Integrations page to generate ${input.type === "article_draft" ? "article drafts" : "AI content"}. Rule-based generation is available for briefs, outlines, meta suggestions and more.`);

  const meta: ContentMeta = ruleDraft?.meta ?? baseMeta(ctx);
  const { system, prompt } = buildAiPrompt(ctx, ruleDraft, meta);
  try {
    const res = await generate<{ title?: string; body?: string; meta?: Record<string, unknown> }>(db, project.id, { system: `${FINANCIAL_GUARDRAILS}\n\n${system}`, prompt, json: true, temperature: 0.5, maxOutputTokens: input.type === "article_draft" ? 8192 : 4096 });
    const merged = res.data ? mergeAiOutput(input.type, meta, res.data, res.provider, res.model) : null;
    if (merged) return { content: merged, warnings, aiAvailable };
    if (!ruleDraft) throw new AppError(502, "upstream_error", "The AI provider returned an incomplete draft. Try again.");
    warnings.push("The AI provider returned an incomplete draft; the rule-based draft was used instead.");
    return { content: ruleDraft, warnings, aiAvailable };
  } catch (err) {
    if (mode === "ai" || !ruleDraft || (err instanceof AppError && err.code === "budget_exceeded" && mode !== "auto")) throw err;
    warnings.push(`AI generation failed (${err instanceof Error ? err.message : String(err)}); the rule-based draft was used instead.`);
    return { content: ruleDraft, warnings, aiAvailable };
  }
}

export async function recordVersion(db: Db, itemId: number, action: string, userId: number | null, note: string | null = null): Promise<void> {
  const row = await db.get<ContentRow>("SELECT * FROM content_items WHERE id = ?", [itemId]);
  if (!row) return;
  const last = await db.get<{ v: number | null }>("SELECT MAX(version) AS v FROM content_versions WHERE content_item_id = ?", [itemId]);
  await insert(db, "content_versions", {
    project_id: row.project_id,
    content_item_id: itemId,
    version: Number(last?.v ?? 0) + 1,
    action,
    status: row.status,
    title: row.title,
    body: row.body,
    meta: row.meta,
    note,
    user_id: userId,
    created_at: nowIso(),
  });
}

export async function saveGenerated(db: Db, projectId: number, content: GeneratedContent, userId: number | null): Promise<ContentRow> {
  const now = nowIso();
  const id = await insert(db, "content_items", {
    project_id: projectId,
    type: content.type,
    title: content.title,
    target_keyword: content.meta.targetKeyword,
    intent: content.meta.searchIntent,
    audience: content.meta.targetAudience,
    product: content.meta.product ?? null,
    status: "draft",
    body: content.body,
    meta: toJson(content.meta),
    provider: content.meta.generatedBy === "ai" ? `${content.meta.provider}:${content.meta.model}` : "rule_based",
    created_by: userId,
    created_at: now,
    updated_at: now,
  });
  await recordVersion(db, id, "generated", userId, content.meta.generatedBy === "ai" ? "AI-generated draft" : "Rule-based draft");
  return (await db.get<ContentRow>("SELECT * FROM content_items WHERE id = ?", [id]))!;
}

export async function insertManual(
  db: Db,
  projectId: number,
  input: { type: string; title: string; body?: string | null; targetKeyword?: string | null; intent?: string | null; audience?: string | null; product?: string | null; meta?: Record<string, unknown> },
  userId: number | null,
): Promise<ContentRow> {
  const now = nowIso();
  const id = await insert(db, "content_items", {
    project_id: projectId,
    type: input.type,
    title: input.title,
    target_keyword: input.targetKeyword ?? null,
    intent: input.intent ?? null,
    audience: input.audience ?? null,
    product: input.product ?? null,
    status: "draft",
    body: input.body ?? null,
    meta: toJson({ ...(input.meta ?? {}), generatedBy: "manual" }),
    provider: "manual",
    created_by: userId,
    created_at: now,
    updated_at: now,
  });
  await recordVersion(db, id, "created", userId, "Created manually");
  return (await db.get<ContentRow>("SELECT * FROM content_items WHERE id = ?", [id]))!;
}

// ---------------------------------------------------------------- workflow

export type WorkflowAction = "submit" | "approve" | "reject" | "publish" | "archive" | "reopen";

export const WORKFLOW: Record<WorkflowAction, { from: ContentStatus[]; to: ContentStatus; manager: boolean }> = {
  submit: { from: ["draft", "rejected"], to: "in_review", manager: false },
  approve: { from: ["in_review"], to: "approved", manager: true },
  reject: { from: ["in_review"], to: "rejected", manager: true },
  publish: { from: ["approved"], to: "published", manager: true },
  archive: { from: ["draft", "in_review", "approved", "rejected", "published"], to: "archived", manager: true },
  reopen: { from: ["approved", "rejected", "archived"], to: "draft", manager: false },
};

/** Types whose body would be copied to the site verbatim: unresolved placeholders block approval. */
const VERBATIM_TYPES = new Set(["article_draft", "faq", "meta_titles", "meta_descriptions", "structured_data", "image_alt_text"]);

export async function transition(
  db: Db,
  projectId: number,
  itemId: number,
  action: WorkflowAction,
  user: { id: number | null; role: string },
  opts: { note?: string | null; publishedUrl?: string | null; acknowledgePlaceholders?: boolean } = {},
): Promise<ContentRow> {
  const row = await db.get<ContentRow>("SELECT * FROM content_items WHERE id = ? AND project_id = ?", [itemId, projectId]);
  if (!row) throw notFound("Content item");
  const rule = WORKFLOW[action];
  if (rule.manager && !["admin", "manager"].includes(user.role)) throw new AppError(403, "forbidden", "Only managers or administrators can approve, reject, publish or archive content");
  if (!rule.from.includes(row.status as ContentStatus)) throw conflict(`Cannot ${action} content that is ${row.status}. Allowed from: ${rule.from.join(", ")}.`);
  if (action === "reject" && !opts.note) throw badRequest("A reason is required when rejecting content");
  const placeholders = (row.body?.match(/\[VERIFY/g) ?? []).length;
  if (action === "approve" && placeholders > 0 && VERBATIM_TYPES.has(row.type) && !opts.acknowledgePlaceholders) {
    throw conflict(`This ${row.type.replace(/_/g, " ")} still contains ${placeholders} [VERIFY] placeholder(s). Replace them with verified facts, or confirm with acknowledgePlaceholders=true.`, { placeholders });
  }
  const meta = parseJson<Record<string, unknown>>(row.meta, {});
  const now = nowIso();
  const patch: Record<string, unknown> = { status: rule.to, updated_at: now };
  if (action === "approve") {
    patch.approved_by = user.id;
    patch.approved_at = now;
  }
  if (action === "reopen") {
    patch.approved_by = null;
    patch.approved_at = null;
  }
  if (action === "reject") meta.rejectionReason = opts.note;
  if (action === "publish") {
    meta.publishedUrl = opts.publishedUrl ?? null;
    meta.publishedAt = now;
    meta.publishedNote = "Marked as published manually. The platform never publishes to the live website.";
  }
  patch.meta = toJson(meta);
  await update(db, "content_items", patch, "id = ?", [itemId]);
  await recordVersion(db, itemId, action, user.id, opts.note ?? null);

  // Keep linked calendar entries in step with the review trail.
  const cal: Partial<Record<WorkflowAction, Record<string, string>>> = {
    submit: { review_status: "in_review" },
    approve: { review_status: "approved" },
    reject: { review_status: "changes_requested" },
    publish: { publish_status: "published" },
    reopen: { review_status: "drafting" },
  };
  if (cal[action]) await update(db, "calendar_items", { ...cal[action], updated_at: now }, "content_item_id = ? AND project_id = ?", [itemId, projectId]);
  return (await db.get<ContentRow>("SELECT * FROM content_items WHERE id = ?", [itemId]))!;
}

// ---------------------------------------------------------------- scheduled refresh

function pctDrop(curr: number, prev: number): number {
  return prev > 0 ? Math.round(((prev - curr) / prev) * 1000) / 10 : 0;
}

export async function runScheduledRefresh(ctx: JobContext): Promise<Record<string, unknown>> {
  const { db, project } = ctx;
  const tz = project.timezone || "Asia/Karachi";
  const keep: string[] = [];
  const stats = { refreshFromIssues: 0, gscDeclines: 0, keywordGaps: 0, competitorGaps: 0, resolved: 0, gscAvailable: false };

  // 1. Thin / duplicate content from the audit
  const issueRows = await db.all<{ id: number; issue_type: string; severity: string; url: string; evidence: string }>(
    "SELECT id, issue_type, severity, url, evidence FROM issues WHERE project_id = ? AND status IN ('open','in_progress') AND issue_type IN ('thin_content','duplicate_content') AND url IS NOT NULL",
    [project.id],
  );
  const byUrl = new Map<string, typeof issueRows>();
  for (const r of issueRows) byUrl.set(r.url, [...(byUrl.get(r.url) ?? []), r]);
  for (const [url, rows] of byUrl) {
    const fp = `content:refresh:${url}`;
    keep.push(fp);
    const words = rows.map((r) => parseJson<{ wordCount?: number }>(r.evidence, {}).wordCount).find((w) => typeof w === "number");
    const sev = rows.some((r) => r.severity === "high" || r.severity === "critical") ? "high" : "medium";
    await upsertRecommendation(db, project.id, {
      source: "content",
      module: "content",
      title: `Refresh content on ${new URL(url).pathname}`,
      detail: `${rows.map((r) => r.issue_type.replace(/_/g, " ")).join(" and ")} detected${typeof words === "number" ? ` (${words} words)` : ""}. Generate a content refresh plan in Content Intelligence and expand or differentiate the copy.`,
      evidence: { url, issueIds: rows.map((r) => r.id), issueTypes: rows.map((r) => r.issue_type), wordCount: words ?? null },
      priority: sev,
      expectedImpact: "Stronger relevance signals and fewer thin/duplicate pages competing in search.",
      confidence: "verified",
      fingerprint: fp,
    });
    stats.refreshFromIssues++;
  }
  ctx.step("audit_issues", "ok", `${stats.refreshFromIssues} pages need a content refresh`);

  // 2. Pages losing Search Console clicks (28 days vs previous 28 days, 3-day reporting lag)
  const end = daysAgoDate(3, tz);
  const start = daysAgoDate(30, tz);
  const prevEnd = daysAgoDate(31, tz);
  const prevStart = daysAgoDate(58, tz);
  const hasPages = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM gsc_daily WHERE project_id = ? AND dimension_type = 'page' AND date >= ?", [project.id, prevStart]);
  if (Number(hasPages?.c ?? 0) > 0) {
    stats.gscAvailable = true;
    const rows = await db.all<{ page: string; curr: number; prev: number; impr_curr: number; impr_prev: number }>(
      `SELECT key1 AS page,
              SUM(CASE WHEN date >= ? AND date <= ? THEN clicks ELSE 0 END) AS curr,
              SUM(CASE WHEN date >= ? AND date <= ? THEN clicks ELSE 0 END) AS prev,
              SUM(CASE WHEN date >= ? AND date <= ? THEN impressions ELSE 0 END) AS impr_curr,
              SUM(CASE WHEN date >= ? AND date <= ? THEN impressions ELSE 0 END) AS impr_prev
       FROM gsc_daily WHERE project_id = ? AND dimension_type = 'page' AND date >= ? GROUP BY key1`,
      [start, end, prevStart, prevEnd, start, end, prevStart, prevEnd, project.id, prevStart],
    );
    for (const r of rows) {
      const curr = Number(r.curr ?? 0);
      const prev = Number(r.prev ?? 0);
      const drop = pctDrop(curr, prev);
      if (prev < 20 || drop < 25) continue;
      const fp = `content:gsc-decline:${r.page}`;
      keep.push(fp);
      await upsertRecommendation(db, project.id, {
        source: "content",
        module: "content",
        title: `Clicks down ${drop}% on ${safePath(r.page)}`,
        detail: `Search Console clicks fell from ${prev} to ${curr} (last 28 days vs previous 28 days). Review rankings, the snippet (title/description) and content freshness for this page.`,
        evidence: { url: r.page, clicks: { current: curr, previous: prev }, impressions: { current: Number(r.impr_curr ?? 0), previous: Number(r.impr_prev ?? 0) }, period: { start, end, prevStart, prevEnd }, source: "gsc_daily" },
        priority: drop >= 50 ? "high" : "medium",
        expectedImpact: "Recover lost organic clicks on an established page.",
        confidence: "verified",
        fingerprint: fp,
      });
      stats.gscDeclines++;
    }
    ctx.step("gsc_pages", "ok", `${stats.gscDeclines} pages with falling clicks`);
  } else {
    ctx.step("gsc_pages", "skipped", "No Search Console page data synced yet");
  }

  // 3. High-relevance keywords without planned or existing content
  const gaps = await db.all<{ id: number; keyword: string; business_relevance: number | null; product: string | null; current_position: number | null; volume: number | null; intent: string | null }>(
    `SELECT k.id, k.keyword, k.business_relevance, k.product, k.current_position, k.volume, k.intent FROM keywords k
     WHERE k.project_id = ? AND COALESCE(k.business_relevance, 0) >= 4 AND (k.current_position IS NULL OR k.current_position > 20)
       AND NOT EXISTS (SELECT 1 FROM content_items ci WHERE ci.project_id = k.project_id AND LOWER(ci.target_keyword) = LOWER(k.keyword) AND ci.status NOT IN ('archived','rejected'))
       AND NOT EXISTS (SELECT 1 FROM calendar_items cal WHERE cal.project_id = k.project_id AND LOWER(cal.target_keyword) = LOWER(k.keyword) AND cal.publish_status <> 'cancelled')
     ORDER BY COALESCE(k.business_relevance, 0) DESC, COALESCE(k.opportunity_score, 0) DESC LIMIT 15`,
    [project.id],
  );
  const rankChecked = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM rank_snapshots WHERE project_id = ?", [project.id]);
  const ranksKnown = Number(rankChecked?.c ?? 0) > 0;
  for (const g of gaps) {
    const fp = `content:gap:${g.keyword.toLowerCase()}`;
    keep.push(fp);
    await upsertRecommendation(db, project.id, {
      source: "content",
      module: "content",
      title: `Plan content for "${g.keyword}"`,
      detail: `High business relevance (${g.business_relevance}/5) with no content item or calendar entry targeting it. ${ranksKnown ? (g.current_position ? `Current position ${g.current_position}.` : "Not ranking in the checked results.") : "Rankings not yet checked."} Search volume: ${g.volume ?? "unavailable"}.`,
      evidence: { keywordId: g.id, keyword: g.keyword, relevance: g.business_relevance, position: g.current_position, volume: g.volume, product: g.product, rankingsChecked: ranksKnown },
      priority: Number(g.business_relevance) >= 5 ? "high" : "medium",
      expectedImpact: "New ranking opportunity for a commercially relevant query.",
      confidence: ranksKnown ? "verified" : "estimated",
      fingerprint: fp,
    });
    stats.keywordGaps++;
  }
  ctx.step("keyword_gaps", "ok", `${stats.keywordGaps} keywords without content`);

  // 4. Keywords competitors rank for and we do not (when competitor data exists)
  const compGaps = await db.all<{ keyword: string; competitors: number; best: number | null; volume: number | null }>(
    `SELECT keyword, COUNT(DISTINCT competitor_id) AS competitors, MIN(position) AS best, MAX(volume) AS volume FROM competitor_keywords
     WHERE project_id = ? AND (our_position IS NULL OR our_position > 20) AND position IS NOT NULL AND position <= 10 GROUP BY keyword ORDER BY competitors DESC, volume DESC LIMIT 10`,
    [project.id],
  );
  for (const g of compGaps) {
    const fp = `content:competitor-gap:${g.keyword.toLowerCase()}`;
    keep.push(fp);
    await upsertRecommendation(db, project.id, {
      source: "content",
      module: "content",
      title: `Competitor content gap: "${g.keyword}"`,
      detail: `${g.competitors} tracked competitor(s) rank in the top 10 (best position ${g.best}); Premier PayFast does not rank in the top 20. Search volume: ${g.volume ?? "unavailable"}.`,
      evidence: { keyword: g.keyword, competitors: Number(g.competitors), bestCompetitorPosition: g.best, volume: g.volume, source: "competitor_keywords" },
      priority: Number(g.competitors) >= 2 ? "high" : "medium",
      expectedImpact: "Close a visible gap against direct competitors.",
      confidence: "verified",
      fingerprint: fp,
    });
    stats.competitorGaps++;
  }
  ctx.step("competitor_gaps", compGaps.length ? "ok" : "skipped", compGaps.length ? `${compGaps.length} competitor gaps` : "No competitor keyword data yet");

  stats.resolved = await resolveMissingRecommendations(db, project.id, "content", keep);
  await setDataSource(db, project.id, "content", "live", { recommendations: keep.length, gscAvailable: stats.gscAvailable, refreshedAt: nowIso() });
  return stats;
}

function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}
