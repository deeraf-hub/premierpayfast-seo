import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireManager, requireWriter } from "../../core/auth.js";
import { notFound } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { nowIso, orderClause, paginate, parseJson, toJson, update } from "../../db/helpers.js";
import { isAiAvailable } from "../../integrations/ai.js";
import { CONTENT_STATUSES, CONTENT_TYPE_DEFS, CONTENT_TYPES, INTENTS } from "./generators.js";
import { contentToDto, generateContent, insertManual, projectProducts, recordVersion, saveGenerated, transition, WORKFLOW, type ContentRow, type WorkflowAction } from "./service.js";

const generateSchema = z.object({
  type: z.enum(CONTENT_TYPES),
  targetKeyword: z.string().max(200).nullable().optional(),
  product: z.string().max(50).nullable().optional(),
  url: z.string().max(2000).nullable().optional(),
  topic: z.string().max(500).nullable().optional(),
  audience: z.string().max(500).nullable().optional(),
  intent: z.enum(INTENTS).nullable().optional(),
  count: z.number().int().min(1).max(30).optional(),
  mode: z.enum(["auto", "ai", "rule_based"]).default("auto"),
  save: z.boolean().default(true),
});

const createSchema = z.object({
  type: z.enum(CONTENT_TYPES),
  title: z.string().min(1).max(300),
  body: z.string().max(200000).nullable().optional(),
  targetKeyword: z.string().max(200).nullable().optional(),
  intent: z.enum(INTENTS).nullable().optional(),
  audience: z.string().max(500).nullable().optional(),
  product: z.string().max(50).nullable().optional(),
  meta: z.record(z.unknown()).optional(),
});

const patchSchema = createSchema.partial().omit({ type: true }).extend({ note: z.string().max(1000).optional() });

const actionSchema = z.object({
  note: z.string().max(2000).nullable().optional(),
  publishedUrl: z.string().url().max(2000).nullable().optional(),
  acknowledgePlaceholders: z.boolean().optional(),
});

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/content/types", { preHandler: requireAuth }, async (request) => {
    const project = await loadProject(db, idParam(request));
    return {
      types: CONTENT_TYPE_DEFS,
      statuses: CONTENT_STATUSES,
      intents: INTENTS,
      workflow: WORKFLOW,
      products: projectProducts(project).map((p) => ({ key: p.key, name: p.name, path: p.path })),
      aiAvailable: await isAiAvailable(db, project.id),
      policy: "Generated content is always a draft. Approval by a manager is required, and 'published' is a manual record: nothing is pushed to the live website.",
    };
  });

  app.post("/projects/:id/content/generate", { preHandler: requireWriter }, async (request, reply) => {
    const project = await loadProject(db, idParam(request));
    const body = parseWith(generateSchema, request.body);
    const { content, warnings, aiAvailable } = await generateContent(db, project, body, body.mode);
    if (!body.save) return { preview: content, warnings, aiAvailable, saved: false };
    const row = await saveGenerated(db, project.id, content, request.user?.id ?? null);
    await auditFromRequest(db, request, { action: "content.generated", entity: "content_item", entityId: row.id, projectId: project.id, details: { type: body.type, generatedBy: content.meta.generatedBy } });
    return reply.status(201).send({ item: contentToDto(row), warnings, aiAvailable, saved: true });
  });

  app.get("/projects/:id/content", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const where = ["c.project_id = ?"];
    const params: unknown[] = [projectId];
    for (const [key, col] of [["type", "c.type"], ["status", "c.status"], ["product", "c.product"], ["intent", "c.intent"]] as const) {
      if (q[key] && q[key] !== "all") {
        const list = String(q[key]).split(",");
        where.push(`${col} IN (${list.map(() => "?").join(",")})`);
        params.push(...list);
      }
    }
    if (!q.status) where.push("c.status <> 'archived'");
    if (q.q) {
      where.push("(c.title LIKE ? OR c.target_keyword LIKE ?)");
      params.push(`%${q.q}%`, `%${q.q}%`);
    }
    const res = await paginate<ContentRow & { created_by_name: string | null; approved_by_name: string | null }>(
      db,
      `SELECT c.*, u.name AS created_by_name, a.name AS approved_by_name FROM content_items c LEFT JOIN users u ON u.id = c.created_by LEFT JOIN users a ON a.id = c.approved_by WHERE ${where.join(" AND ")}`,
      `SELECT COUNT(*) AS c FROM content_items c WHERE ${where.join(" AND ")}`,
      params,
      page,
      pageSize,
      orderClause(q.sort, ["c.updated_at", "c.created_at", "c.title", "c.status", "c.type"], "c.updated_at DESC"),
    );
    const counts = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM content_items WHERE project_id = ? GROUP BY status", [projectId]);
    return { ...res, items: res.items.map((r) => ({ ...contentToDto(r), body: undefined, excerpt: (r.body ?? "").slice(0, 280) })), byStatus: Object.fromEntries(counts.map((r) => [r.status, Number(r.c)])) };
  });

  app.get("/projects/:id/content/export.csv", { preHandler: requireAuth }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const rows = await db.all<ContentRow>("SELECT * FROM content_items WHERE project_id = ? AND status <> 'archived' ORDER BY updated_at DESC", [projectId]);
    const header = ["id", "type", "status", "title", "target_keyword", "intent", "product", "meta_title", "meta_description", "generated_by", "verify_placeholders", "approved_at", "updated_at"];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = rows.map((r) => {
      const m = parseJson<Record<string, unknown>>(r.meta, {});
      return [r.id, r.type, r.status, r.title, r.target_keyword, r.intent, r.product, m.metaTitle, m.metaDescription, m.generatedBy ?? "manual", (r.body?.match(/\[VERIFY/g) ?? []).length, r.approved_at, r.updated_at].map(esc).join(",");
    });
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="content-items-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send("﻿" + [header.join(","), ...lines].join("\r\n"));
  });

  app.post("/projects/:id/content", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const body = parseWith(createSchema, request.body);
    const row = await insertManual(db, projectId, body, request.user?.id ?? null);
    await auditFromRequest(db, request, { action: "content.created", entity: "content_item", entityId: row.id, projectId });
    return reply.status(201).send(contentToDto(row));
  });

  app.get("/projects/:id/content/:itemId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const itemId = idParam(request, "itemId");
    const row = await db.get<ContentRow & { created_by_name: string | null; approved_by_name: string | null }>(
      "SELECT c.*, u.name AS created_by_name, a.name AS approved_by_name FROM content_items c LEFT JOIN users u ON u.id = c.created_by LEFT JOIN users a ON a.id = c.approved_by WHERE c.id = ? AND c.project_id = ?",
      [itemId, projectId],
    );
    if (!row) throw notFound("Content item");
    const versions = await db.all<Record<string, unknown>>("SELECT v.id, v.version, v.action, v.status, v.title, v.note, v.user_id, u.name AS user_name, v.created_at FROM content_versions v LEFT JOIN users u ON u.id = v.user_id WHERE v.content_item_id = ? ORDER BY v.version DESC", [itemId]);
    const calendar = await db.all("SELECT id, publish_date, title, review_status, publish_status FROM calendar_items WHERE content_item_id = ? AND project_id = ?", [itemId, projectId]);
    const allowed = (Object.keys(WORKFLOW) as WorkflowAction[]).filter((a) => WORKFLOW[a].from.includes(row.status as never));
    return { item: contentToDto(row), versions, calendar, allowedActions: allowed };
  });

  app.get("/projects/:id/content/:itemId/versions/:versionId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const v = await db.get<Record<string, unknown>>("SELECT * FROM content_versions WHERE id = ? AND content_item_id = ? AND project_id = ?", [idParam(request, "versionId"), idParam(request, "itemId"), projectId]);
    if (!v) throw notFound("Version");
    return { ...v, meta: parseJson(v.meta, {}) };
  });

  app.patch("/projects/:id/content/:itemId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const itemId = idParam(request, "itemId");
    const body = parseWith(patchSchema, request.body);
    const row = await db.get<ContentRow>("SELECT * FROM content_items WHERE id = ? AND project_id = ?", [itemId, projectId]);
    if (!row) throw notFound("Content item");
    const patch: Record<string, unknown> = { updated_at: nowIso() };
    if (body.title !== undefined) patch.title = body.title;
    if (body.body !== undefined) patch.body = body.body;
    if (body.targetKeyword !== undefined) patch.target_keyword = body.targetKeyword;
    if (body.intent !== undefined) patch.intent = body.intent;
    if (body.audience !== undefined) patch.audience = body.audience;
    if (body.product !== undefined) patch.product = body.product;
    if (body.meta !== undefined) patch.meta = toJson({ ...parseJson<Record<string, unknown>>(row.meta, {}), ...body.meta, editedByHuman: true });
    else if (body.body !== undefined) patch.meta = toJson({ ...parseJson<Record<string, unknown>>(row.meta, {}), editedByHuman: true });
    // Substantive edits to approved/published content send it back for review.
    const substantive = body.body !== undefined || body.title !== undefined || body.meta !== undefined;
    let reset = false;
    if (substantive && ["approved", "published", "in_review"].includes(row.status)) {
      patch.status = "draft";
      patch.approved_by = null;
      patch.approved_at = null;
      reset = true;
    }
    await update(db, "content_items", patch, "id = ?", [itemId]);
    await recordVersion(db, itemId, "edited", request.user?.id ?? null, body.note ?? (reset ? `Edited after ${row.status}; returned to draft for re-review` : null));
    await auditFromRequest(db, request, { action: "content.updated", entity: "content_item", entityId: itemId, projectId, details: { fields: Object.keys(body), statusReset: reset } });
    const fresh = await db.get<ContentRow>("SELECT * FROM content_items WHERE id = ?", [itemId]);
    return { item: contentToDto(fresh!), statusReset: reset };
  });

  for (const action of Object.keys(WORKFLOW) as WorkflowAction[]) {
    const path = action === "publish" ? "mark-published" : action;
    app.post(`/projects/:id/content/:itemId/${path}`, { preHandler: WORKFLOW[action].manager ? requireManager : requireWriter }, async (request) => {
      const projectId = idParam(request);
      const itemId = idParam(request, "itemId");
      const body = parseWith(actionSchema, request.body ?? {});
      const row = await transition(db, projectId, itemId, action, { id: request.user?.id ?? null, role: request.user?.role ?? "viewer" }, body);
      await auditFromRequest(db, request, { action: `content.${action}`, entity: "content_item", entityId: itemId, projectId, details: body });
      return { item: contentToDto(row), note: action === "publish" ? "Recorded as published. The platform does not change the live website." : undefined };
    });
  }

  app.delete("/projects/:id/content/:itemId", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const itemId = idParam(request, "itemId");
    const row = await db.get<ContentRow>("SELECT id FROM content_items WHERE id = ? AND project_id = ?", [itemId, projectId]);
    if (!row) throw notFound("Content item");
    await db.run("UPDATE calendar_items SET content_item_id = NULL WHERE content_item_id = ?", [itemId]);
    await db.run("DELETE FROM content_versions WHERE content_item_id = ?", [itemId]);
    await db.run("DELETE FROM content_items WHERE id = ?", [itemId]);
    await auditFromRequest(db, request, { action: "content.deleted", entity: "content_item", entityId: itemId, projectId });
    return { ok: true };
  });
};

export default routes;
