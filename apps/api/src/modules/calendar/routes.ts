import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireManager, requireWriter, TEAMS } from "../../core/auth.js";
import { badRequest, forbidden, notFound } from "../../core/errors.js";
import { idParam, loadProject, parseWith, type ProjectRow } from "../../core/request.js";
import { dateInTz, insert, nowIso, update } from "../../db/helpers.js";
import type { Db } from "../../db/index.js";
import { INTENTS } from "../content/generators.js";
import { contentToDto, generateContent, saveGenerated } from "../content/service.js";
import { addDays, CAL_FORMATS, CAL_PRIORITIES, PUBLISH_STATUSES, REVIEW_STATUSES } from "./planner.js";
import { calendarToDto, generatePlan, toCsv, toPdf, toXlsx, type CalendarRow } from "./service.js";

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const itemSchema = z.object({
  publishDate: DATE,
  title: z.string().min(1).max(300),
  targetKeyword: z.string().max(200).nullable().optional(),
  intent: z.enum(INTENTS).nullable().optional(),
  product: z.string().max(50).nullable().optional(),
  format: z.enum(CAL_FORMATS).default("blog"),
  outline: z.array(z.string().max(500)).max(30).optional(),
  priority: z.enum(CAL_PRIORITIES).default("medium"),
  assigneeId: z.number().int().nullable().optional(),
  assigneeTeam: z.enum(TEAMS).nullable().optional(),
  reviewStatus: z.enum(REVIEW_STATUSES).optional(),
  publishStatus: z.enum(PUBLISH_STATUSES).optional(),
  contentItemId: z.number().int().nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
});

const bulkSchema = z.object({
  ids: z.array(z.number().int()).min(1).max(500),
  reviewStatus: z.enum(REVIEW_STATUSES).optional(),
  publishStatus: z.enum(PUBLISH_STATUSES).optional(),
  priority: z.enum(CAL_PRIORITIES).optional(),
  assigneeTeam: z.enum(TEAMS).nullable().optional(),
  assigneeId: z.number().int().nullable().optional(),
  shiftDays: z.number().int().min(-90).max(90).optional(),
  delete: z.boolean().optional(),
});

const generateSchema = z.object({
  startDate: DATE.optional(),
  days: z.number().int().min(7).max(180).default(90),
  perWeek: z.number().int().min(1).max(5).default(2),
  products: z.array(z.string()).optional(),
  replaceExisting: z.boolean().default(false),
  useAi: z.boolean().default(false),
});

const isManager = (role?: string) => role === "admin" || role === "manager";

async function listItems(db: Db, projectId: number, q: Record<string, string | undefined>) {
  const where = ["c.project_id = ?"];
  const params: unknown[] = [projectId];
  if (q.month && /^\d{4}-\d{2}$/.test(q.month)) {
    where.push("c.publish_date LIKE ?");
    params.push(`${q.month}-%`);
  }
  if (q.from) {
    where.push("c.publish_date >= ?");
    params.push(q.from);
  }
  if (q.to) {
    where.push("c.publish_date <= ?");
    params.push(q.to);
  }
  for (const [key, col] of [["product", "c.product"], ["format", "c.format"], ["reviewStatus", "c.review_status"], ["publishStatus", "c.publish_status"], ["team", "c.assignee_team"], ["priority", "c.priority"]] as const) {
    if (q[key] && q[key] !== "all") {
      const list = String(q[key]).split(",");
      where.push(`${col} IN (${list.map(() => "?").join(",")})`);
      params.push(...list);
    }
  }
  if (q.q) {
    where.push("(c.title LIKE ? OR c.target_keyword LIKE ?)");
    params.push(`%${q.q}%`, `%${q.q}%`);
  }
  const rows = await db.all<CalendarRow & { assignee_name: string | null; content_status: string | null }>(
    `SELECT c.*, u.name AS assignee_name, ci.status AS content_status FROM calendar_items c LEFT JOIN users u ON u.id = c.assignee_id LEFT JOIN content_items ci ON ci.id = c.content_item_id WHERE ${where.join(" AND ")} ORDER BY c.publish_date ASC, c.id ASC LIMIT 2000`,
    params,
  );
  return rows.map(calendarToDto);
}

function checkApprovalRole(role: string | undefined, reviewStatus?: string) {
  if (reviewStatus === "approved" && !isManager(role)) throw forbidden("Only managers or administrators can approve calendar items");
}

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/calendar/meta", { preHandler: requireAuth }, async () => ({
    formats: CAL_FORMATS,
    reviewStatuses: REVIEW_STATUSES,
    publishStatuses: PUBLISH_STATUSES,
    priorities: CAL_PRIORITIES,
    teams: TEAMS,
    views: ["month", "table", "kanban"],
    policy: "Calendar items are proposals. Publishing is recorded manually; nothing is pushed to the live website.",
  }));

  app.get("/projects/:id/calendar", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = request.query as Record<string, string | undefined>;
    const items = await listItems(db, projectId, q);
    const byDate: Record<string, typeof items> = {};
    for (const i of items) (byDate[i.publishDate] ??= []).push(i);
    const kanban = (statuses: readonly string[], key: "reviewStatus" | "publishStatus") => statuses.map((s) => ({ status: s, items: items.filter((i) => i[key] === s) }));
    const count = (key: "reviewStatus" | "publishStatus" | "product" | "format") => items.reduce<Record<string, number>>((acc, i) => ((acc[String(i[key] ?? "general")] = (acc[String(i[key] ?? "general")] ?? 0) + 1), acc), {});
    return {
      items,
      total: items.length,
      byDate,
      kanban: { review: kanban(REVIEW_STATUSES, "reviewStatus"), publish: kanban(PUBLISH_STATUSES, "publishStatus") },
      counts: { reviewStatus: count("reviewStatus"), publishStatus: count("publishStatus"), product: count("product"), format: count("format") },
    };
  });

  app.post("/projects/:id/calendar/generate", { preHandler: requireWriter }, async (request, reply) => {
    const project = await loadProject(db, idParam(request));
    const body = parseWith(generateSchema, request.body ?? {});
    const startDate = body.startDate ?? addDays(dateInTz(new Date(), project.timezone || "Asia/Karachi"), 1);
    const res = await generatePlan(db, project, { ...body, startDate });
    await auditFromRequest(db, request, { action: "calendar.generated", entity: "calendar", projectId: project.id, details: { ...res.range, created: res.created, removed: res.removed, generatedBy: res.generatedBy } });
    return reply.status(201).send({ created: res.created, removed: res.removed, range: res.range, generatedBy: res.generatedBy, warnings: res.warnings, items: await listItems(db, project.id, { from: res.range.from, to: res.range.to }) });
  });

  app.post("/projects/:id/calendar", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const b = parseWith(itemSchema, request.body);
    checkApprovalRole(request.user?.role, b.reviewStatus);
    const now = nowIso();
    const id = await insert(db, "calendar_items", {
      project_id: projectId,
      publish_date: b.publishDate,
      title: b.title,
      target_keyword: b.targetKeyword ?? null,
      intent: b.intent ?? null,
      product: b.product ?? null,
      format: b.format,
      outline: JSON.stringify(b.outline ?? []),
      priority: b.priority,
      assignee_id: b.assigneeId ?? null,
      assignee_team: b.assigneeTeam ?? null,
      review_status: b.reviewStatus ?? "not_started",
      publish_status: b.publishStatus ?? "planned",
      content_item_id: b.contentItemId ?? null,
      notes: b.notes ?? null,
      generated_by: "manual",
      created_at: now,
      updated_at: now,
    });
    await auditFromRequest(db, request, { action: "calendar.created", entity: "calendar_item", entityId: id, projectId });
    const row = await db.get<CalendarRow>("SELECT * FROM calendar_items WHERE id = ?", [id]);
    return reply.status(201).send(calendarToDto(row!));
  });

  app.post("/projects/:id/calendar/bulk", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const b = parseWith(bulkSchema, request.body);
    checkApprovalRole(request.user?.role, b.reviewStatus);
    if (b.delete && !isManager(request.user?.role)) throw forbidden("Only managers or administrators can delete calendar items in bulk");
    const marks = b.ids.map(() => "?").join(",");
    if (b.delete) {
      const r = await db.run(`DELETE FROM calendar_items WHERE project_id = ? AND id IN (${marks})`, [projectId, ...b.ids]);
      await auditFromRequest(db, request, { action: "calendar.bulk_deleted", entity: "calendar", projectId, details: { ids: b.ids } });
      return { updated: 0, deleted: r.changes };
    }
    const patch: Record<string, unknown> = { updated_at: nowIso() };
    if (b.reviewStatus) patch.review_status = b.reviewStatus;
    if (b.publishStatus) patch.publish_status = b.publishStatus;
    if (b.priority) patch.priority = b.priority;
    if (b.assigneeTeam !== undefined) patch.assignee_team = b.assigneeTeam;
    if (b.assigneeId !== undefined) patch.assignee_id = b.assigneeId;
    let updated = Object.keys(patch).length > 1 ? await update(db, "calendar_items", patch, `project_id = ? AND id IN (${marks})`, [projectId, ...b.ids]) : 0;
    if (b.shiftDays) {
      const rows = await db.all<{ id: number; publish_date: string }>(`SELECT id, publish_date FROM calendar_items WHERE project_id = ? AND id IN (${marks})`, [projectId, ...b.ids]);
      for (const r of rows) await db.run("UPDATE calendar_items SET publish_date = ?, updated_at = ? WHERE id = ?", [addDays(r.publish_date, b.shiftDays), nowIso(), r.id]);
      updated = Math.max(updated, rows.length);
    }
    await auditFromRequest(db, request, { action: "calendar.bulk_updated", entity: "calendar", projectId, details: b });
    return { updated, deleted: 0 };
  });

  for (const fmt of ["csv", "xlsx", "pdf"] as const) {
    app.get(`/projects/:id/calendar/export.${fmt}`, { preHandler: requireAuth }, async (request, reply) => {
      const project: ProjectRow = await loadProject(db, idParam(request));
      const q = request.query as Record<string, string | undefined>;
      const items = await listItems(db, project.id, q);
      const range = q.month ?? (q.from || q.to ? `${q.from ?? "start"}_to_${q.to ?? "end"}` : "all");
      const fname = `content-calendar-${range}.${fmt}`;
      const title = `${project.name} – Content calendar`;
      reply.header("Content-Disposition", `attachment; filename="${fname}"`);
      if (fmt === "csv") {
        reply.header("Content-Type", "text/csv; charset=utf-8");
        return reply.send(toCsv(items));
      }
      if (fmt === "xlsx") {
        reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        return reply.send(await toXlsx(items, title));
      }
      reply.header("Content-Type", "application/pdf");
      return reply.send(await toPdf(items, title, `Range: ${range.replace(/_/g, " ")} · ${items.length} items · exported ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`));
    });
  }

  app.get("/projects/:id/calendar/:itemId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const row = await db.get<CalendarRow & { assignee_name: string | null; content_status: string | null }>(
      "SELECT c.*, u.name AS assignee_name, ci.status AS content_status FROM calendar_items c LEFT JOIN users u ON u.id = c.assignee_id LEFT JOIN content_items ci ON ci.id = c.content_item_id WHERE c.id = ? AND c.project_id = ?",
      [idParam(request, "itemId"), projectId],
    );
    if (!row) throw notFound("Calendar item");
    return calendarToDto(row);
  });

  app.patch("/projects/:id/calendar/:itemId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const itemId = idParam(request, "itemId");
    const b = parseWith(itemSchema.partial(), request.body);
    checkApprovalRole(request.user?.role, b.reviewStatus);
    const existing = await db.get<CalendarRow>("SELECT * FROM calendar_items WHERE id = ? AND project_id = ?", [itemId, projectId]);
    if (!existing) throw notFound("Calendar item");
    if (b.contentItemId) {
      const ci = await db.get("SELECT id FROM content_items WHERE id = ? AND project_id = ?", [b.contentItemId, projectId]);
      if (!ci) throw badRequest("contentItemId does not belong to this project");
    }
    const map: Record<string, string> = { publishDate: "publish_date", title: "title", targetKeyword: "target_keyword", intent: "intent", product: "product", format: "format", priority: "priority", assigneeId: "assignee_id", assigneeTeam: "assignee_team", reviewStatus: "review_status", publishStatus: "publish_status", contentItemId: "content_item_id", notes: "notes" };
    const patch: Record<string, unknown> = { updated_at: nowIso() };
    for (const [k, col] of Object.entries(map)) if ((b as Record<string, unknown>)[k] !== undefined) patch[col] = (b as Record<string, unknown>)[k];
    if (b.outline !== undefined) patch.outline = JSON.stringify(b.outline);
    await update(db, "calendar_items", patch, "id = ?", [itemId]);
    await auditFromRequest(db, request, { action: "calendar.updated", entity: "calendar_item", entityId: itemId, projectId, details: b });
    const row = await db.get<CalendarRow>("SELECT * FROM calendar_items WHERE id = ?", [itemId]);
    return calendarToDto(row!);
  });

  app.delete("/projects/:id/calendar/:itemId", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const itemId = idParam(request, "itemId");
    const r = await db.run("DELETE FROM calendar_items WHERE id = ? AND project_id = ?", [itemId, projectId]);
    if (!r.changes) throw notFound("Calendar item");
    await auditFromRequest(db, request, { action: "calendar.deleted", entity: "calendar_item", entityId: itemId, projectId });
    return { ok: true };
  });

  /** Create a content brief (rule-based, or AI when configured and requested) for a calendar item and link it. */
  app.post("/projects/:id/calendar/:itemId/brief", { preHandler: requireWriter }, async (request, reply) => {
    const project = await loadProject(db, idParam(request));
    const itemId = idParam(request, "itemId");
    const body = parseWith(z.object({ mode: z.enum(["auto", "ai", "rule_based"]).default("rule_based"), type: z.enum(["content_brief", "outline", "article_draft"]).default("content_brief") }), request.body ?? {});
    const row = await db.get<CalendarRow>("SELECT * FROM calendar_items WHERE id = ? AND project_id = ?", [itemId, project.id]);
    if (!row) throw notFound("Calendar item");
    const { content, warnings } = await generateContent(db, project, { type: body.type, targetKeyword: row.target_keyword, product: row.product, topic: row.title, intent: (row.intent as never) ?? null }, body.mode);
    content.meta.calendarItemId = row.id;
    const saved = await saveGenerated(db, project.id, content, request.user?.id ?? null);
    await update(db, "calendar_items", { content_item_id: saved.id, review_status: row.review_status === "not_started" ? "drafting" : row.review_status, updated_at: nowIso() }, "id = ?", [row.id]);
    await auditFromRequest(db, request, { action: "calendar.brief_created", entity: "calendar_item", entityId: row.id, projectId: project.id, details: { contentItemId: saved.id } });
    return reply.status(201).send({ item: contentToDto(saved), warnings });
  });
};

export default routes;
