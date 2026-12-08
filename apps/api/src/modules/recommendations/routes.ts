import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireWriter } from "../../core/auth.js";
import { notFound } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { nowIso, paginate, parseJson, update } from "../../db/helpers.js";
import { createTaskFromRecommendation, taskToDto } from "../tasks/service.js";

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/recommendations", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const where = ["project_id = ?"];
    const params: unknown[] = [projectId];
    if (q.status && q.status !== "all") {
      where.push("status = ?");
      params.push(q.status);
    } else if (!q.status) where.push("status IN ('open','in_progress')");
    if (q.module) {
      where.push("module = ?");
      params.push(q.module);
    }
    if (q.source) {
      where.push("source = ?");
      params.push(q.source);
    }
    const res = await paginate<Record<string, unknown>>(
      db,
      `SELECT * FROM recommendations WHERE ${where.join(" AND ")}`,
      `SELECT COUNT(*) AS c FROM recommendations WHERE ${where.join(" AND ")}`,
      params,
      page,
      pageSize,
      "ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, updated_at DESC",
    );
    return { ...res, items: res.items.map((r) => ({ ...r, evidence: parseJson(r.evidence, {}) })) };
  });

  app.patch("/projects/:id/recommendations/:recId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const recId = idParam(request, "recId");
    const body = parseWith(z.object({ status: z.enum(["open", "in_progress", "resolved", "ignored"]) }), request.body);
    const row = await db.get("SELECT id FROM recommendations WHERE id = ? AND project_id = ?", [recId, projectId]);
    if (!row) throw notFound("Recommendation");
    await update(db, "recommendations", { status: body.status, updated_at: nowIso() }, "id = ?", [recId]);
    await auditFromRequest(db, request, { action: "recommendation.updated", entity: "recommendation", entityId: recId, projectId, details: body });
    const r = (await db.get<Record<string, unknown>>("SELECT * FROM recommendations WHERE id = ?", [recId])) as Record<string, unknown>;
    return { ...r, evidence: parseJson(r.evidence, {}) };
  });

  app.post("/projects/:id/recommendations/:recId/task", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    const recId = idParam(request, "recId");
    const res = await createTaskFromRecommendation(db, projectId, recId, request.user?.id ?? null);
    if (res.created) await auditFromRequest(db, request, { action: "task.created_from_recommendation", entity: "task", entityId: res.task.id, projectId, details: { recId } });
    return reply.status(res.created ? 201 : 200).send({ task: taskToDto(res.task), created: res.created });
  });
};

export default routes;
