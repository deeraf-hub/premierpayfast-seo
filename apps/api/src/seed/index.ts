/**
 * Idempotent seed: admin user, default project, jobs, seed keywords and clusters,
 * competitor candidates, product strategy skeletons, AI question list, GA4 key-event
 * mapping defaults and the manually verified baseline audit.
 */
import { config } from "../config.js";
import { hashPassword } from "../core/auth.js";
import { setDataSource } from "../core/datasources.js";
import type { Db } from "../db/index.js";
import { insert, nowIso, toJson, upsert } from "../db/helpers.js";
import { ensureDefaultJobs } from "../modules/automation/scheduler.js";
import { ISSUE_CATALOG, renderFix, type IssueCategory, type Severity } from "../modules/crawler/catalog.js";
import { issueFingerprint } from "../modules/crawler/crawl.js";
import { computeHealthScore } from "../modules/crawler/score.js";
import { BASELINE_CHECKS, BASELINE_DATE, BASELINE_ISSUES, BASELINE_METHOD, BASELINE_PAGES } from "./baseline-findings.js";

export const PRODUCTS = [
  { key: "onecheckout", name: "OneCheckout", path: "/onecheckout/", themes: ["online payment gateway", "e-commerce payments", "checkout solutions", "payment integrations"] },
  { key: "paypos", name: "PayPOS", path: "/paypos/", themes: ["retail payment solutions", "POS machines", "card acceptance", "in-store payments"] },
  { key: "paylink", name: "PayLink", path: "/paylink/", themes: ["payment links", "remote payments", "WhatsApp payment collection", "businesses without websites"] },
  { key: "1bill", name: "1Bill", path: "/1bill/", themes: ["invoice collection", "billing solutions", "recurring payments", "utility payment collection"] },
  { key: "raastpay", name: "RaastPay", path: "/raastpay/", themes: ["Raast merchant payments", "QR payments", "account-to-account payments"] },
];

const SEED_KEYWORDS: Array<{ keyword: string; intent: string; cluster: string; product: string | null; relevance: number }> = [
  { keyword: "payment gateway Pakistan", intent: "commercial", cluster: "Payment gateway (core)", product: "onecheckout", relevance: 5 },
  { keyword: "online payment gateway Pakistan", intent: "commercial", cluster: "Payment gateway (core)", product: "onecheckout", relevance: 5 },
  { keyword: "best payment gateway in Pakistan", intent: "commercial", cluster: "Payment gateway (core)", product: "onecheckout", relevance: 5 },
  { keyword: "digital payment solutions Pakistan", intent: "commercial", cluster: "Payment gateway (core)", product: null, relevance: 4 },
  { keyword: "online payment solutions for businesses", intent: "commercial", cluster: "Payment gateway (core)", product: "onecheckout", relevance: 4 },
  { keyword: "payment gateway for Shopify Pakistan", intent: "transactional", cluster: "E-commerce integrations", product: "onecheckout", relevance: 5 },
  { keyword: "WooCommerce payment gateway Pakistan", intent: "transactional", cluster: "E-commerce integrations", product: "onecheckout", relevance: 5 },
  { keyword: "payment gateway API Pakistan", intent: "informational", cluster: "E-commerce integrations", product: "onecheckout", relevance: 4 },
  { keyword: "accept online payments Pakistan", intent: "commercial", cluster: "Payment collection", product: "onecheckout", relevance: 5 },
  { keyword: "card payment solutions Pakistan", intent: "commercial", cluster: "POS & card acceptance", product: "paypos", relevance: 4 },
  { keyword: "POS machine Pakistan", intent: "commercial", cluster: "POS & card acceptance", product: "paypos", relevance: 5 },
  { keyword: "payment link Pakistan", intent: "transactional", cluster: "Payment links", product: "paylink", relevance: 5 },
  { keyword: "Raast payment gateway", intent: "commercial", cluster: "Raast", product: "raastpay", relevance: 5 },
  { keyword: "Raast merchant payments", intent: "commercial", cluster: "Raast", product: "raastpay", relevance: 5 },
  { keyword: "online billing solutions", intent: "commercial", cluster: "Billing & recurring", product: "1bill", relevance: 4 },
  { keyword: "recurring payment solutions", intent: "commercial", cluster: "Billing & recurring", product: "1bill", relevance: 4 },
  { keyword: "e-commerce payment gateway", intent: "commercial", cluster: "Payment gateway (core)", product: "onecheckout", relevance: 4 },
  { keyword: "payment collection solutions", intent: "commercial", cluster: "Payment collection", product: "1bill", relevance: 4 },
];

const COMPETITORS = [
  { name: "Safepay", domain: "getsafepay.com", type: "commercial", notes: "Candidate from brief. Domain to verify in Competitor Intelligence before analysis." },
  { name: "JazzCash", domain: "jazzcash.com.pk", type: "commercial", notes: "Candidate from brief (wallet + merchant services)." },
  { name: "Easypaisa", domain: "easypaisa.com.pk", type: "commercial", notes: "Candidate from brief (wallet + merchant services)." },
  { name: "PayPro", domain: "paypro.com.pk", type: "commercial", notes: "Candidate from brief." },
  { name: "Keenu", domain: "keenu.pk", type: "commercial", notes: "Candidate from brief." },
];

const AI_QUESTIONS = [
  { q: "What is the best payment gateway in Pakistan for an online store?", category: "comparison", product: "onecheckout" },
  { q: "Which payment gateways in Pakistan support Shopify?", category: "integration", product: "onecheckout" },
  { q: "Which payment gateway works with WooCommerce in Pakistan?", category: "integration", product: "onecheckout" },
  { q: "How can a business in Pakistan accept credit and debit card payments online?", category: "how-to", product: "onecheckout" },
  { q: "Does any payment gateway in Pakistan support Apple Pay?", category: "feature", product: "onecheckout" },
  { q: "What is Raast and how can merchants accept Raast payments?", category: "education", product: "raastpay" },
  { q: "Which companies provide POS machines for shops in Pakistan?", category: "comparison", product: "paypos" },
  { q: "How can I collect payments through a link or WhatsApp in Pakistan without a website?", category: "how-to", product: "paylink" },
  { q: "How can a Pakistani business collect recurring bills or invoices online?", category: "how-to", product: "1bill" },
  { q: "Is Premier PayFast a licensed payment service provider in Pakistan?", category: "brand", product: null },
  { q: "What is Premier PayFast (formerly PayFast) and what services does it offer?", category: "brand", product: null },
  { q: "What are the fees of payment gateways in Pakistan?", category: "pricing", product: null },
];

const GA4_EVENTS = [
  { event: "generate_lead", objective: "merchant_lead", label: "Merchant lead (sign-up form submitted)", primary: 1 },
  { event: "form_submit", objective: "merchant_lead", label: "Form submission (sign-up / contact)", primary: 0 },
  { event: "sign_up", objective: "merchant_lead", label: "Merchant sign-up started", primary: 0 },
  { event: "contact", objective: "merchant_lead", label: "Contact request", primary: 0 },
  { event: "click_whatsapp", objective: "merchant_lead", label: "WhatsApp click (custom event, configure in GTM)", primary: 0 },
  { event: "file_download", objective: "engagement", label: "Developer docs / brochure download", primary: 0 },
];

export async function seedDatabase(db: Db, log: (msg: string) => void): Promise<{ projectId: number }> {
  const now = nowIso();

  // ---------------------------------------------------------------- admin user
  const users = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM users");
  if (!Number(users?.c ?? 0)) {
    await insert(db, "users", {
      email: config.ADMIN_EMAIL.toLowerCase(),
      name: config.ADMIN_NAME,
      password_hash: hashPassword(config.ADMIN_PASSWORD),
      role: "admin",
      team: "management",
      is_active: 1,
      must_change_password: config.ADMIN_PASSWORD === "ChangeMe-Now-2026!" ? 1 : 0,
      created_at: now,
      updated_at: now,
    });
    log(`seed: created administrator ${config.ADMIN_EMAIL}`);
  }

  // ---------------------------------------------------------------- default project
  const domain = new URL(config.DEFAULT_PROJECT_URL).hostname.toLowerCase();
  let project = await db.get<{ id: number; settings: string }>("SELECT id, settings FROM projects WHERE domain = ?", [domain]);
  if (!project) {
    const root = domain.replace(/^www\./, "");
    const id = await insert(db, "projects", {
      name: config.DEFAULT_PROJECT_NAME,
      domain,
      base_url: config.DEFAULT_PROJECT_URL.replace(/\/$/, ""),
      timezone: config.DEFAULT_TIMEZONE,
      brand_terms: toJson(["Premier PayFast", "PayFast", "OneCheckout", "PayPOS", "PayLink", "1Bill", "RaastPay"]),
      settings: toJson({
        legacyDomains: ["gopayfast.com", "www.gopayfast.com"],
        legacyTerms: ["gopayfast"],
        crawler: { stagingHosts: [`uat.${root}`, `staging.${root}`, `dev.${root}`] },
        products: PRODUCTS.map((p) => ({ key: p.key, name: p.name, path: p.path })),
        keyPages: ["/", ...PRODUCTS.map((p) => p.path), "/apple-pay/", "/contact-us/", "/signup/", "/developers/"],
        budgets: { dataforseo: config.BUDGET_DATAFORSEO_USD, gemini: config.BUDGET_GEMINI_USD },
        readOnlyMode: true,
        country: "PK",
        locationCode: 2586,
      }),
      is_active: 1,
      created_at: now,
      updated_at: now,
    });
    project = { id, settings: "{}" };
    log(`seed: created project ${config.DEFAULT_PROJECT_NAME} (${domain})`);
  }
  const projectId = project.id;
  await ensureDefaultJobs(db, projectId, config.DEFAULT_TIMEZONE);

  // ---------------------------------------------------------------- keywords & clusters
  const kwCount = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM keywords WHERE project_id = ?", [projectId]);
  if (!Number(kwCount?.c ?? 0)) {
    const clusterIds = new Map<string, number>();
    for (const k of SEED_KEYWORDS) {
      if (!clusterIds.has(k.cluster)) {
        const cid = await insert(db, "keyword_clusters", { project_id: projectId, name: k.cluster, product: k.product, description: null, created_at: now });
        clusterIds.set(k.cluster, cid);
      }
      const product = PRODUCTS.find((p) => p.key === k.product);
      await insert(db, "keywords", {
        project_id: projectId,
        keyword: k.keyword,
        intent: k.intent,
        cluster_id: clusterIds.get(k.cluster),
        product: k.product,
        recommended_url: product ? `${config.DEFAULT_PROJECT_URL.replace(/\/$/, "")}${product.path}` : null,
        business_relevance: k.relevance,
        is_tracked: 1,
        is_branded: 0,
        is_seed: 1,
        source: "brief",
        location_code: 2586,
        created_at: now,
        updated_at: now,
      });
    }
    log(`seed: ${SEED_KEYWORDS.length} seed keywords in ${clusterIds.size} clusters (volumes unavailable until DataForSEO/GSC connect)`);
  }

  // ---------------------------------------------------------------- competitors
  for (const c of COMPETITORS) {
    await upsert(db, "competitors", { project_id: projectId, domain: c.domain, name: c.name, type: c.type, notes: c.notes, metrics: "{}", metrics_source: null, is_active: 1, created_at: now }, ["project_id", "domain"], []);
  }

  // ---------------------------------------------------------------- product strategies (skeletons from the brief; filled by the Product SEO module)
  for (const p of PRODUCTS) {
    await upsert(
      db,
      "product_strategies",
      {
        project_id: projectId,
        product_key: p.key,
        product_name: p.name,
        page_url: `${config.DEFAULT_PROJECT_URL.replace(/\/$/, "")}${p.path}`,
        strategy: toJson({ targetThemes: p.themes, status: "Awaiting generation: run 'Generate strategy' in Product SEO (uses verified page content + keyword data)." }),
        verified_claims: "[]",
        generated_by: "brief",
        status: "draft",
        created_at: now,
        updated_at: now,
      },
      ["project_id", "product_key"],
      [],
    );
  }

  // ---------------------------------------------------------------- AI visibility questions
  const qCount = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM ai_questions WHERE project_id = ?", [projectId]);
  if (!Number(qCount?.c ?? 0)) {
    for (const q of AI_QUESTIONS) await insert(db, "ai_questions", { project_id: projectId, question: q.q, category: q.category, product: q.product, is_active: 1, created_at: now });
  }

  // ---------------------------------------------------------------- GA4 key-event mapping defaults
  for (const e of GA4_EVENTS) {
    await upsert(db, "ga4_event_mappings", { project_id: projectId, event_name: e.event, business_objective: e.objective, label: e.label, is_primary: e.primary, created_at: now }, ["project_id", "event_name"], []);
  }

  // ---------------------------------------------------------------- baseline audit (manual inspection)
  await seedBaselineAudit(db, projectId, log);

  return { projectId };
}

async function seedBaselineAudit(db: Db, projectId: number, log: (msg: string) => void): Promise<void> {
  const existing = await db.get<{ id: number }>("SELECT id FROM crawls WHERE project_id = ? AND mode = 'baseline'", [projectId]);
  if (existing) return;
  const anyCrawl = await db.get<{ id: number }>("SELECT id FROM crawls WHERE project_id = ? AND status = 'completed' AND pages_crawled > 5", [projectId]);
  if (anyCrawl) return; // a real crawl already exists; no need for the manual baseline
  const now = nowIso();
  const startedAt = `${BASELINE_DATE}T09:00:00.000Z`;
  const crawlId = await insert(db, "crawls", {
    project_id: projectId,
    status: "completed",
    mode: "baseline",
    started_at: startedAt,
    finished_at: startedAt,
    pages_crawled: BASELINE_PAGES.length,
    urls_discovered: BASELINE_PAGES.length,
    issues_count: 0,
    config: toJson({ method: BASELINE_METHOD }),
    triggered_by: "manual_inspection",
    created_at: now,
  });

  const scoreInput: Array<{ issue_type: string; category: IssueCategory; severity: Severity; url: string | null }> = [];
  let inserted = 0;
  await db.transaction(async (tx) => {
    for (const b of BASELINE_ISSUES) {
      const def = ISSUE_CATALOG[b.type];
      if (!def) continue;
      const fingerprint = issueFingerprint(b.type, b.url, b.evidenceKey);
      const dup = await tx.get("SELECT id FROM issues WHERE project_id = ? AND fingerprint = ?", [projectId, fingerprint]);
      if (dup) continue;
      const severity = b.severity ?? def.severity;
      await tx.run(
        "INSERT INTO issues (project_id, crawl_id, issue_type, category, severity, url, title, description, evidence, impact, recommendation, effort, suggested_fix, status, fingerprint, first_seen_at, last_seen_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)",
        [projectId, crawlId, b.type, def.category, severity, b.url, def.title, def.description, toJson(b.evidence), def.impact, def.recommendation, def.effort, renderFix(def, { url: b.url, ...(b.fixVars ?? {}) }), fingerprint, startedAt, startedAt, now, now],
      );
      scoreInput.push({ issue_type: b.type, category: def.category, severity, url: b.url });
      inserted++;
    }
    for (const url of BASELINE_PAGES) {
      await tx.run("INSERT INTO pages (crawl_id, project_id, url, normalized_url, final_url, status_code, content_type, found_via, is_indexable, in_sitemap, flags, created_at) VALUES (?, ?, ?, ?, ?, 200, 'text/html', 'manual', 1, ?, ?, ?)", [
        crawlId,
        projectId,
        url,
        url,
        url,
        /apple-pay|developers|why-security-matters/.test(url) ? 0 : 1,
        toJson({ method: "manual_inspection", note: "Only fields verified manually are populated." }),
        now,
      ]);
    }
  });

  const breakdown = computeHealthScore(scoreInput, BASELINE_PAGES.length);
  const bySev: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const s of scoreInput) bySev[s.severity]++;
  await db.run("UPDATE crawls SET issues_count = ?, health_score = ?, score_breakdown = ?, summary = ? WHERE id = ?", [
    inserted,
    breakdown.score,
    toJson(breakdown),
    toJson({
      status: "completed",
      source: "manual_inspection",
      method: BASELINE_METHOD,
      note: "Baseline recorded by hand because the automated crawler receives a Cloudflare challenge. Issue counts per page (for example images without alt text) are therefore conservative; a full crawl will reconcile every entry.",
      startedAt,
      finishedAt: startedAt,
      pagesFetched: BASELINE_PAGES.length,
      htmlPages: BASELINE_PAGES.length,
      indexablePages: BASELINE_PAGES.length,
      wafBlocked: true,
      checks: BASELINE_CHECKS,
      bySeverity: bySev,
      categories: breakdown.categories.map((c) => ({ category: c.category, label: c.label, weight: c.weight, points: c.points, penaltyPct: c.penaltyPct, issues: c.issues })),
      topIssueTypes: Object.entries(
        scoreInput.reduce<Record<string, number>>((acc, s) => {
          acc[s.issue_type] = (acc[s.issue_type] ?? 0) + 1;
          return acc;
        }, {}),
      )
        .map(([type, count]) => ({ type, count, title: ISSUE_CATALOG[type]?.title ?? type, severity: ISSUE_CATALOG[type]?.severity ?? "low", category: ISSUE_CATALOG[type]?.category ?? "technical" }))
        .sort((a, b) => b.count - a.count),
      inspectedUrls: BASELINE_PAGES,
    }),
    crawlId,
  ]);
  await setDataSource(db, projectId, "crawler", "partial", { crawlId, pages: BASELINE_PAGES.length, healthScore: breakdown.score, status: "baseline" }, "Automated crawler blocked by Cloudflare; baseline recorded manually on " + BASELINE_DATE);
  const { upsertRecommendation } = await import("../modules/recommendations/service.js");
  const byType = new Map<string, { count: number; urls: string[]; severity: Severity }>();
  for (const s of scoreInput) {
    const e = byType.get(s.issue_type) ?? { count: 0, urls: [], severity: s.severity };
    e.count++;
    if (s.url && e.urls.length < 5) e.urls.push(s.url);
    byType.set(s.issue_type, e);
  }
  for (const [type, e] of byType) {
    const def = ISSUE_CATALOG[type];
    await upsertRecommendation(db, projectId, {
      source: "crawler",
      module: "technical_seo",
      title: e.count > 1 ? `${def.title} (${e.count} URLs)` : def.title,
      detail: def.recommendation,
      evidence: { issueType: type, count: e.count, sampleUrls: e.urls, effort: def.effort, method: "manual_inspection" },
      priority: e.severity,
      expectedImpact: def.impact,
      confidence: "verified",
      fingerprint: `crawler:${type}`,
    });
  }
  log(`seed: baseline audit recorded (${inserted} verified issues across ${BASELINE_PAGES.length} inspected pages, score ${breakdown.score})`);
}
