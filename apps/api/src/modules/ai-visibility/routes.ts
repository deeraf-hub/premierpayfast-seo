import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireManager, requireWriter } from "../../core/auth.js";
import { badRequest, notFound } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { insert, nowIso, paginate, parseJson, update } from "../../db/helpers.js";
import { checkToDto, ENGINE_KEYS, engineStatuses, recordManualCheck, runEntityChecks, runSampledChecks, SAMPLED_DISCLAIMER, visibilitySummary } from "./service.js";

const questionSchema = z.object({
  question: z.string().min(5).max(500),
  category: z.string().max(50).nullable().optional(),
  product: z.string().max(50).nullable().optional(),
  isActive: z.boolean().optional(),
});

const manualSchema = z.object({
  questionId: z.number().int(),
  engine: z.enum(ENGINE_KEYS),
  observedAt: z.string().datetime().nullable().optional(),
  responseText: z.string().max(20000).nullable().optional(),
  brandMentioned: z.boolean().optional(),
  brandCited: z.boolean().optional(),
  citedUrls: z.array(z.string().max(2000)).max(50).optional(),
  competitorsMentioned: z.array(z.string().max(100)).max(30).optional(),
  notes: z.string().max(2000).nullable().optional(),
});

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/ai-visibility/engines", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    return { engines: await engineStatuses(db, projectId), disclaimer: SAMPLED_DISCLAIMER };
  });

  app.get("/projects/:id/ai-visibility/summary", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    return { ...(await visibilitySummary(db, projectId)), engines: await engineStatuses(db, projectId) };
  });

  // ---------------------------------------------------------------- questions
  app.get("/projects/:id/ai-visibility/questions", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const rows = await db.all<Record<string, unknown>>(
      `SELECT q.*, (SELECT COUNT(*) FROM ai_visibility_checks v WHERE v.question_id = q.id) AS checks,
              (SELECT SUM(brand_mentioned) FROM ai_visibility_checks v WHERE v.question_id = q.id) AS mentioned,
              (SELECT SUM(brand_cited) FROM ai_visibility_checks v WHERE v.question_id = q.id) AS cited,
              (SELECT MAX(checked_at) FROM ai_visibility_checks v WHERE v.question_id = q.id) AS last_checked_at
       FROM ai_questions q WHERE q.project_id = ? ORDER BY q.id`,
      [projectId],
    );
    return { items: rows.map((r) => ({ id: r.id, question: r.question, category: r.category, product: r.product, isActive: Number(r.is_active) === 1, checks: Number(r.checks ?? 0), mentioned: Number(r.mentioned ?? 0), cited: Number(r.cited ?? 0), lastCheckedAt: r.last_checked_at, createdAt: r.created_at })), disclaimer: SAMPLED_DISCLAIMER };
  });

  app.post("/projects/:id/ai-visibility/questions", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const b = parseWith(questionSchema, request.body);
    const id = await insert(db, "ai_questions", { project_id: projectId, question: b.question, category: b.category ?? null, product: b.product ?? null, is_active: b.isActive === false ? 0 : 1, created_at: nowIso() });
    await auditFromRequest(db, request, { action: "ai_question.created", entity: "ai_question", entityId: id, projectId });
    return reply.status(201).send({ id, ...b, isActive: b.isActive !== false });
  });

  app.patch("/projects/:id/ai-visibility/questions/:qid", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const qid = idParam(request, "qid");
    const b = parseWith(questionSchema.partial(), request.body);
    const patch: Record<string, unknown> = {};
    if (b.question !== undefined) patch.question = b.question;
    if (b.category !== undefined) patch.category = b.category;
    if (b.product !== undefined) patch.product = b.product;
    if (b.isActive !== undefined) patch.is_active = b.isActive ? 1 : 0;
    const n = await update(db, "ai_questions", patch, "id = ? AND project_id = ?", [qid, projectId]);
    if (!n && Object.keys(patch).length) throw notFound("Question");
    await auditFromRequest(db, request, { action: "ai_question.updated", entity: "ai_question", entityId: qid, projectId, details: b });
    return db.get("SELECT * FROM ai_questions WHERE id = ?", [qid]);
  });

  app.delete("/projects/:id/ai-visibility/questions/:qid", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const qid = idParam(request, "qid");
    const r = await db.run("DELETE FROM ai_questions WHERE id = ? AND project_id = ?", [qid, projectId]);
    if (!r.changes) throw notFound("Question");
    await db.run("DELETE FROM ai_visibility_checks WHERE question_id = ? AND project_id = ?", [qid, projectId]);
    await auditFromRequest(db, request, { action: "ai_question.deleted", entity: "ai_question", entityId: qid, projectId });
    return { ok: true };
  });

  // ---------------------------------------------------------------- observations
  app.get("/projects/:id/ai-visibility/checks", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const where = ["v.project_id = ?"];
    const params: unknown[] = [projectId];
    for (const [key, col] of [["engine", "v.engine"], ["method", "v.method"], ["questionId", "v.question_id"]] as const) {
      if (q[key]) {
        where.push(`${col} = ?`);
        params.push(key === "questionId" ? Number(q[key]) : q[key]);
      }
    }
    if (q.mentioned === "true" || q.mentioned === "false") {
      where.push("v.brand_mentioned = ?");
      params.push(q.mentioned === "true" ? 1 : 0);
    }
    const res = await paginate<Record<string, unknown>>(
      db,
      `SELECT v.*, q.question, q.category, q.product FROM ai_visibility_checks v LEFT JOIN ai_questions q ON q.id = v.question_id WHERE ${where.join(" AND ")}`,
      `SELECT COUNT(*) AS c FROM ai_visibility_checks v WHERE ${where.join(" AND ")}`,
      params,
      page,
      pageSize,
      "ORDER BY v.checked_at DESC",
    );
    return { ...res, items: res.items.map(checkToDto), disclaimer: SAMPLED_DISCLAIMER };
  });

  app.post("/projects/:id/ai-visibility/checks/run", { preHandler: requireWriter }, async (request) => {
    const project = await loadProject(db, idParam(request));
    const b = parseWith(z.object({ questionIds: z.array(z.number().int()).max(25).optional() }), request.body ?? {});
    const res = await runSampledChecks(db, project, b.questionIds);
    await auditFromRequest(db, request, { action: "ai_visibility.sampled_run", entity: "ai_visibility", projectId: project.id, details: { checked: res.checked, errors: res.errors.length } });
    return res;
  });

  app.post("/projects/:id/ai-visibility/checks/manual", { preHandler: requireWriter }, async (request, reply) => {
    const project = await loadProject(db, idParam(request));
    const b = parseWith(manualSchema, request.body);
    const q = await db.get("SELECT id FROM ai_questions WHERE id = ? AND project_id = ?", [b.questionId, project.id]);
    if (!q) throw badRequest("questionId does not belong to this project");
    if (b.engine === "gemini_grounded") throw badRequest("Use a manual engine (chatgpt_search, perplexity, copilot, google_ai_overviews) for manual observations");
    const res = await recordManualCheck(db, project, b, request.user?.id ?? null);
    await auditFromRequest(db, request, { action: "ai_visibility.manual_observation", entity: "ai_visibility_check", entityId: res.id, projectId: project.id, details: { engine: b.engine, questionId: b.questionId } });
    const row = await db.get<Record<string, unknown>>("SELECT v.*, q.question, q.category, q.product FROM ai_visibility_checks v LEFT JOIN ai_questions q ON q.id = v.question_id WHERE v.id = ?", [res.id]);
    return reply.status(201).send({ check: checkToDto(row!), autoDetected: res.autoDetected, disclaimer: SAMPLED_DISCLAIMER });
  });

  app.delete("/projects/:id/ai-visibility/checks/:checkId", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const checkId = idParam(request, "checkId");
    const r = await db.run("DELETE FROM ai_visibility_checks WHERE id = ? AND project_id = ?", [checkId, projectId]);
    if (!r.changes) throw notFound("Observation");
    await auditFromRequest(db, request, { action: "ai_visibility.check_deleted", entity: "ai_visibility_check", entityId: checkId, projectId });
    return { ok: true };
  });

  // ---------------------------------------------------------------- entity / readiness
  app.get("/projects/:id/ai-visibility/entity-checks", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const rows = await db.all<Record<string, unknown>>("SELECT * FROM ai_entity_checks WHERE project_id = ? ORDER BY CASE status WHEN 'fail' THEN 0 WHEN 'unverified' THEN 1 ELSE 2 END, check_key", [projectId]);
    return { items: rows.map((r) => ({ key: r.check_key, label: r.label, status: r.status, detail: r.detail, evidence: parseJson(r.evidence, {}), checkedAt: r.checked_at })), note: "Readiness checks are derived from crawl and audit data already in the platform." };
  });

  app.post("/projects/:id/ai-visibility/entity-checks/run", { preHandler: requireWriter }, async (request) => {
    const project = await loadProject(db, idParam(request));
    const checks = await runEntityChecks(db, project);
    await auditFromRequest(db, request, { action: "ai_visibility.entity_checks", entity: "ai_visibility", projectId: project.id });
    return { items: checks, summary: { pass: checks.filter((c) => c.status === "pass").length, fail: checks.filter((c) => c.status === "fail").length, unverified: checks.filter((c) => c.status === "unverified").length } };
  });
};

export default routes;
