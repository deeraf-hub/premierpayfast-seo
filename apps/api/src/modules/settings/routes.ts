import { z } from "zod";
import { pendingModules, type RouteModule } from "../../app.js";
import { config, SECURITY_WARNINGS } from "../../config.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAdmin, requireAuth, requireManager } from "../../core/auth.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { getBudgets, getMonthlySpend, usageSummary } from "../../core/usage.js";
import { nowIso, paginate, parseJson, toJson, update } from "../../db/helpers.js";
import { schedulerStatus } from "../automation/scheduler.js";

const routes: RouteModule = async (app, { db, version, startedAt }) => {
  app.get("/settings/system", { preHandler: requireAdmin }, async () => ({
    version,
    startedAt,
    node: process.version,
    env: config.NODE_ENV,
    database: { dialect: db.dialect, url: config.DATABASE_URL.replace(/\/\/[^@]+@/, "//***@") },
    dataDir: config.DATA_DIR,
    readOnlyMode: true,
    securityWarnings: SECURITY_WARNINGS,
    pendingModules,
    scheduler: schedulerStatus(),
    crawler: {
      userAgent: config.CRAWLER_USER_AGENT,
      maxPages: config.CRAWLER_MAX_PAGES,
      concurrency: config.CRAWLER_CONCURRENCY,
      delayMs: config.CRAWLER_DELAY_MS,
      timeoutMs: config.CRAWLER_TIMEOUT_MS,
    },
    envCredentials: {
      gemini: Boolean(config.GEMINI_API_KEY),
      pagespeed: Boolean(config.PAGESPEED_API_KEY),
      dataforseo: Boolean(config.DATAFORSEO_LOGIN && config.DATAFORSEO_PASSWORD),
      googleOauth: Boolean(config.GOOGLE_OAUTH_CLIENT_ID && config.GOOGLE_OAUTH_CLIENT_SECRET),
    },
    budgets: { dataforseoUsd: config.BUDGET_DATAFORSEO_USD, geminiUsd: config.BUDGET_GEMINI_USD },
  }));

  app.get("/projects/:id/usage", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const budgets = await getBudgets(db, projectId);
    const summary = await usageSummary(db, projectId);
    const providers = ["dataforseo", "gemini", "openai", "anthropic", "psi", "gsc", "ga4"];
    const monthly = [];
    for (const p of providers) {
      const spent = await getMonthlySpend(db, projectId, p);
      const row = summary.find((s) => s.provider === p);
      monthly.push({ provider: p, calls: row?.calls ?? 0, units: row?.units ?? 0, costUsd: Math.round(spent * 10000) / 10000, budgetUsd: budgets[p] ?? null, pctUsed: budgets[p] ? Math.round((spent / budgets[p]) * 100) : null });
    }
    const daily = await db.all("SELECT date, provider, calls, units, cost_usd FROM api_usage WHERE project_id = ? ORDER BY date DESC LIMIT 200", [projectId]);
    return { month: new Date().toISOString().slice(0, 7), budgets, providers: monthly, daily };
  });

  app.patch("/projects/:id/budgets", { preHandler: requireAdmin }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(z.object({ dataforseo: z.number().min(0).max(100000).optional(), gemini: z.number().min(0).max(100000).optional(), openai: z.number().min(0).max(100000).optional(), anthropic: z.number().min(0).max(100000).optional() }), request.body);
    const settings = parseJson<Record<string, unknown>>(project.settings, {});
    const budgets = { ...((settings.budgets as Record<string, number>) ?? {}), ...body };
    await update(db, "projects", { settings: toJson({ ...settings, budgets }), updated_at: nowIso() }, "id = ?", [projectId]);
    await auditFromRequest(db, request, { action: "budgets.updated", entity: "project", entityId: projectId, projectId, details: body });
    return { budgets: await getBudgets(db, projectId) };
  });

  app.get("/audit-logs", { preHandler: requireManager }, async (request) => {
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.projectId) {
      where.push("a.project_id = ?");
      params.push(Number(q.projectId));
    }
    if (q.userId) {
      where.push("a.user_id = ?");
      params.push(Number(q.userId));
    }
    if (q.action) {
      where.push("a.action LIKE ?");
      params.push(`${q.action}%`);
    }
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const res = await paginate<Record<string, unknown>>(
      db,
      `SELECT a.*, u.name AS user_name, u.email AS user_email FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ${w}`,
      `SELECT COUNT(*) AS c FROM audit_logs a ${w}`,
      params,
      page,
      pageSize,
      "ORDER BY a.created_at DESC",
    );
    return { ...res, items: res.items.map((r) => ({ ...r, details: parseJson(r.details, null) })) };
  });
};

export default routes;
