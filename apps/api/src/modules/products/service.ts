/**
 * Product SEO strategies for OneCheckout, PayPOS, PayLink, 1Bill and RaastPay.
 * Strategies are drafts until a manager approves them; nothing is published.
 */
import { setDataSource } from "../../core/datasources.js";
import { AppError, badRequest, notFound } from "../../core/errors.js";
import type { ProjectRow } from "../../core/request.js";
import type { Db } from "../../db/index.js";
import { nowIso, parseJson, toJson } from "../../db/helpers.js";
import { FINANCIAL_GUARDRAILS, generate, isAiAvailable } from "../../integrations/ai.js";
import { PRODUCTS } from "../../seed/index.js";
import { buildStrategy, enforceMetaLimits, extractVerifiedClaims, flagUnverifiedClaims, type LinkCandidate, type PageFacts, type ProductDef, type Strategy, type StrategyKeyword } from "./builder.js";

export interface StrategyRow {
  id: number;
  project_id: number;
  product_key: string;
  product_name: string;
  page_url: string | null;
  strategy: string;
  verified_claims: string;
  generated_by: string;
  status: string;
  created_at: string;
  updated_at: string;
  approved_by: number | null;
  approved_at: string | null;
}

export const STATUS_LABELS: Record<string, string> = {
  draft: "Draft (awaiting review)",
  approved: "Approved by manager",
  rejected: "Rejected (needs changes)",
};

export function productDefs(project: ProjectRow): ProductDef[] {
  const settings = parseJson<{ products?: Array<{ key: string; name: string; path: string }> }>(project.settings, {});
  const list = settings.products?.length ? settings.products : PRODUCTS;
  return list.map((p) => ({ key: p.key, name: p.name, path: p.path, themes: PRODUCTS.find((x) => x.key === p.key)?.themes ?? [] }));
}

export function strategyToDto(r: StrategyRow, extra: Record<string, unknown> = {}) {
  const strategy = parseJson<Record<string, unknown>>(r.strategy, {});
  const generated = typeof strategy.generatedAt === "string";
  return {
    id: r.id,
    productKey: r.product_key,
    productName: r.product_name,
    pageUrl: r.page_url,
    status: r.status,
    statusLabel: STATUS_LABELS[r.status] ?? r.status,
    generatedBy: r.generated_by,
    generatedByLabel: r.generated_by === "rule_based" ? "Rule-based (deterministic)" : r.generated_by.startsWith("ai:") ? `AI-assisted draft (${r.generated_by.slice(3)}); hypotheses until reviewed` : r.generated_by === "brief" ? "Skeleton from brief" : r.generated_by,
    aiGenerated: r.generated_by.startsWith("ai:"),
    isGenerated: generated,
    strategy,
    verifiedClaims: parseJson<unknown[]>(r.verified_claims, []),
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ...extra,
  };
}

async function pageFacts(db: Db, project: ProjectRow, product: ProductDef): Promise<PageFacts | null> {
  const row = await db.get<{ url: string; title: string | null; meta_description: string | null; h1: string; h2: string; created_at: string; mode: string }>(
    `SELECT p.url, p.title, p.meta_description, p.h1, p.h2, p.created_at, c.mode FROM pages p JOIN crawls c ON c.id = p.crawl_id
      WHERE p.project_id = ? AND c.status IN ('completed', 'blocked') AND (p.normalized_url LIKE ? OR p.url LIKE ?) AND (p.status_code = 200 OR p.status_code IS NULL)
      ORDER BY c.created_at DESC LIMIT 1`,
    [project.id, `%${product.path}`, `%${product.path}`],
  );
  if (!row) return null;
  return {
    url: row.url,
    title: row.title,
    metaDescription: row.meta_description,
    h1: parseJson<string[]>(row.h1, []),
    h2: parseJson<string[]>(row.h2, []),
    source: row.mode === "baseline" ? "baseline" : "crawl",
    crawledAt: row.created_at,
  };
}

async function linkCandidates(db: Db, project: ProjectRow): Promise<LinkCandidate[]> {
  const latest = await db.get<{ id: number }>("SELECT id FROM crawls WHERE project_id = ? AND status IN ('completed', 'blocked') AND pages_crawled > 0 ORDER BY created_at DESC LIMIT 1", [project.id]);
  const pages = latest ? await db.all<{ url: string; title: string | null }>("SELECT url, title FROM pages WHERE crawl_id = ? AND (status_code = 200 OR status_code IS NULL) ORDER BY depth, url LIMIT 200", [latest.id]) : [];
  const out: LinkCandidate[] = pages.map((p) => ({ url: p.url, title: p.title, verified: true }));
  const seen = new Set(out.map((o) => o.url.replace(/\/$/, "")));
  const keyPages = parseJson<{ keyPages?: string[] }>(project.settings, {}).keyPages ?? [];
  for (const path of keyPages) {
    const url = `${project.base_url.replace(/\/$/, "")}${path}`;
    if (!seen.has(url.replace(/\/$/, ""))) out.push({ url, title: null, verified: false });
  }
  // Blog and solution pages are the most natural link sources; put them first.
  return out.sort((a, b) => Number(/blog|news|press/.test(b.url)) - Number(/blog|news|press/.test(a.url)));
}

async function productKeywords(db: Db, projectId: number, productKey: string): Promise<StrategyKeyword[]> {
  const rows = await db.all<{ keyword: string; volume: number | null; difficulty: number | null; intent: string | null; opportunity_score: number | null; current_position: number | null; business_relevance: number | null; is_branded: number }>(
    "SELECT keyword, volume, difficulty, intent, opportunity_score, current_position, business_relevance, is_branded FROM keywords WHERE project_id = ? AND product = ?",
    [projectId, productKey],
  );
  return rows
    .filter((r) => r.is_branded !== 1)
    .map((r) => ({ keyword: r.keyword, volume: r.volume, difficulty: r.difficulty, intent: r.intent, opportunityScore: r.opportunity_score, currentPosition: r.current_position, businessRelevance: r.business_relevance }));
}

export async function getStrategyRow(db: Db, projectId: number, productKey: string): Promise<StrategyRow> {
  const row = await db.get<StrategyRow>("SELECT * FROM product_strategies WHERE project_id = ? AND product_key = ?", [projectId, productKey]);
  if (!row) throw notFound("Product strategy");
  return row;
}

interface AiDraft {
  metaTitle?: string;
  metaDescription?: string;
  h1?: string;
  contentStructure?: Array<{ heading?: string; guidance?: string }>;
  faqs?: Array<{ question?: string; answerDraft?: string }>;
  supportingBlogTopics?: Array<{ title?: string }>;
  positioning?: string;
}

export async function generateStrategy(db: Db, project: ProjectRow, productKey: string, opts: { verifiedContent?: string; useAi?: boolean }, userId: number | null) {
  const product = productDefs(project).find((p) => p.key === productKey);
  if (!product) throw notFound("Product");
  const existing = await getStrategyRow(db, project.id, productKey);
  const prior = parseJson<Record<string, any>>(existing.strategy, {});
  // Reuse previously supplied verified copy when none is sent this time.
  const verifiedContent = (opts.verifiedContent ?? prior.verifiedSource?.text ?? "").slice(0, 20000);
  const facts = await pageFacts(db, project, product);
  const keywords = await productKeywords(db, project.id, productKey);
  const links = await linkCandidates(db, project);
  const now = nowIso();
  const strategy: Strategy & Record<string, unknown> = buildStrategy(
    { product, baseUrl: project.base_url, brand: "Premier PayFast", keywords, pageFacts: facts, verifiedContent, linkCandidates: links },
    now,
  );
  const verifiedText = [verifiedContent, facts?.title, facts?.metaDescription, ...(facts?.h1 ?? []), ...(facts?.h2 ?? [])].filter(Boolean).join(". ");
  let generatedBy = "rule_based";
  const ai: Record<string, unknown> = { used: false };
  if (opts.useAi ?? true) {
    if (!(await isAiAvailable(db, project.id))) ai.reason = "No AI provider configured; rule-based strategy generated.";
    else {
      try {
        const res = await generate<AiDraft>(db, project.id, {
          system: `${FINANCIAL_GUARDRAILS}\nYou are a senior SEO strategist. Improve a product page strategy draft. Use only the verified facts given. Return JSON only.`,
          prompt: [
            `Product: ${product.name} (${product.themes.join(", ")}). Page: ${strategy.pageUrl}`,
            `Target keywords (volumes from DataForSEO or "unavailable"; never invent numbers):`,
            ...[strategy.keywords.primary, ...strategy.keywords.secondary].filter(Boolean).map((k) => `- ${k!.keyword}: ${k!.volumeLabel}`),
            `Verified page facts (the ONLY facts you may state):\n${verifiedText || "(none supplied: use [VERIFY: ...] placeholders for every product fact)"}`,
            `Rule-based draft to improve:\n${JSON.stringify({ metaTitle: strategy.onPage.metaTitle, metaDescription: strategy.onPage.metaDescription, h1: strategy.onPage.h1, contentStructure: strategy.contentStructure.map((s) => s.heading), faqs: strategy.faqs.map((f) => f.question) })}`,
            `Return {"metaTitle": "<=60 chars", "metaDescription": "120-155 chars", "h1": "...", "positioning": "2 sentences", "contentStructure": [{"heading":"...","guidance":"..."}], "faqs": [{"question":"...","answerDraft":"..."}], "supportingBlogTopics": [{"title":"..."}]}`,
          ].join("\n\n"),
          json: true,
          temperature: 0.3,
          maxOutputTokens: 4096,
        });
        const d = res.data ?? {};
        const guard = (s: unknown) => (typeof s === "string" && s.trim() ? flagUnverifiedClaims(s.trim(), verifiedText) : null);
        const flaggedAll: unknown[] = [];
        const titleG = guard(d.metaTitle);
        const descG = guard(d.metaDescription);
        // Meta tags with unverified claims fall back to the rule-based versions (no room for [VERIFY] markers).
        const meta = enforceMetaLimits(
          { metaTitle: titleG && !titleG.flagged.length ? titleG.text : undefined, metaDescription: descG && !descG.flagged.length ? descG.text : undefined },
          { metaTitle: strategy.onPage.metaTitle, metaDescription: strategy.onPage.metaDescription },
        );
        if (titleG?.flagged.length || descG?.flagged.length) meta.notes.push("AI meta tags contained unverified claims; rule-based versions kept.");
        strategy.onPage.metaTitle = meta.metaTitle;
        strategy.onPage.metaTitleLength = meta.metaTitle.length;
        strategy.onPage.metaDescription = meta.metaDescription;
        strategy.onPage.metaDescriptionLength = meta.metaDescription.length;
        const h1G = guard(d.h1);
        if (h1G) {
          strategy.onPage.h1 = h1G.text;
          flaggedAll.push(...h1G.flagged);
        }
        if (Array.isArray(d.contentStructure) && d.contentStructure.length) {
          strategy.contentStructure = d.contentStructure.slice(0, 15).map((s, i) => {
            const g = guard(s.guidance);
            if (g) flaggedAll.push(...g.flagged);
            return { order: i + 1, heading: String(s.heading ?? "").slice(0, 160), level: "H2", guidance: g?.text ?? null };
          });
        }
        if (Array.isArray(d.faqs) && d.faqs.length) {
          strategy.faqs = d.faqs.slice(0, 10).map((f) => {
            const g = guard(f.answerDraft);
            if (g) flaggedAll.push(...g.flagged);
            return { question: String(f.question ?? "").slice(0, 300), answerDraft: g?.text ?? "[VERIFY: approved answer]", answerSource: "ai_draft", note: "AI-drafted answer: verify every fact with the product team before use." };
          });
          (strategy.structuredData[1] as Record<string, unknown>).mainEntity = strategy.faqs.map((f) => ({ "@type": "Question", name: f.question, acceptedAnswer: { "@type": "Answer", text: "[VERIFY: approved answer]" } }));
        }
        if (Array.isArray(d.supportingBlogTopics) && d.supportingBlogTopics.length) {
          strategy.supportingBlogTopics = d.supportingBlogTopics.slice(0, 10).map((t) => ({ title: String(t.title ?? "").slice(0, 200), targetKeyword: null }));
        }
        const pos = guard(d.positioning);
        if (pos) {
          strategy.positioning = pos.text;
          flaggedAll.push(...pos.flagged);
        }
        generatedBy = `ai:${res.provider}/${res.model}`;
        Object.assign(ai, { used: true, provider: res.provider, model: res.model, costUsd: res.usage.costUsd, metaNotes: meta.notes, flaggedClaims: flaggedAll, label: "AI-assisted draft. Treat suggestions as hypotheses until a manager approves them." });
      } catch (err) {
        if (err instanceof AppError && err.code === "budget_exceeded") ai.reason = err.message;
        else ai.reason = `AI generation failed, rule-based strategy kept: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
  }
  strategy.ai = ai;
  if (verifiedContent) strategy.verifiedSource = { text: verifiedContent, providedBy: opts.verifiedContent !== undefined ? userId : prior.verifiedSource?.providedBy ?? null, providedAt: opts.verifiedContent !== undefined ? now : prior.verifiedSource?.providedAt ?? now, type: "pasted_page_copy" };
  const claims = [
    ...extractVerifiedClaims(verifiedContent, "pasted_page_copy", now),
    ...(facts ? extractVerifiedClaims([facts.title, facts.metaDescription, ...facts.h1, ...facts.h2].filter(Boolean).join(". "), facts.source, facts.crawledAt ?? now) : []),
  ];
  await db.run("UPDATE product_strategies SET strategy = ?, verified_claims = ?, generated_by = ?, status = 'draft', approved_by = NULL, approved_at = NULL, page_url = ?, updated_at = ? WHERE id = ?", [
    toJson(strategy),
    toJson(claims),
    generatedBy,
    strategy.pageUrl,
    now,
    existing.id,
  ]);
  await setDataSource(db, project.id, "products", "partial", { lastGenerated: { product: productKey, at: now, generatedBy, verifiedContent: !!verifiedContent, crawlFacts: !!facts } });
  return getStrategyRow(db, project.id, productKey);
}

export async function setStrategyStatus(db: Db, projectId: number, productKey: string, status: "approved" | "rejected" | "draft", userId: number | null, note?: string) {
  const row = await getStrategyRow(db, projectId, productKey);
  const strategy = parseJson<Record<string, any>>(row.strategy, {});
  if (status === "approved" && !strategy.generatedAt) throw badRequest("Generate the strategy before approving it");
  const now = nowIso();
  const reviews = Array.isArray(strategy.reviews) ? strategy.reviews : [];
  reviews.push({ status, by: userId, at: now, note: note ?? null });
  strategy.reviews = reviews.slice(-20);
  await db.run("UPDATE product_strategies SET status = ?, approved_by = ?, approved_at = ?, strategy = ?, updated_at = ? WHERE id = ?", [status, status === "approved" ? userId : null, status === "approved" ? now : null, toJson(strategy), now, row.id]);
  return getStrategyRow(db, projectId, productKey);
}

export async function productOverviewExtras(db: Db, project: ProjectRow, productKey: string) {
  const kw = await db.get<{ total: number; tracked: number; with_volume: number; top10: number }>(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN is_tracked = 1 THEN 1 ELSE 0 END) AS tracked, SUM(CASE WHEN volume IS NOT NULL THEN 1 ELSE 0 END) AS with_volume, SUM(CASE WHEN current_position IS NOT NULL AND current_position <= 10 THEN 1 ELSE 0 END) AS top10 FROM keywords WHERE project_id = ? AND product = ?",
    [project.id, productKey],
  );
  const product = productDefs(project).find((p) => p.key === productKey);
  const issues = product
    ? await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM issues WHERE project_id = ? AND status IN ('open','in_progress') AND url LIKE ?", [project.id, `%${product.path}%`])
    : undefined;
  return {
    keywordStats: { total: Number(kw?.total ?? 0), tracked: Number(kw?.tracked ?? 0), withVolume: Number(kw?.with_volume ?? 0), top10: Number(kw?.top10 ?? 0) },
    openIssues: Number(issues?.c ?? 0),
    themes: product?.themes ?? [],
  };
}
