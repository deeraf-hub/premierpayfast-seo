import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireManager, requireWriter, TEAMS } from "../../core/auth.js";
import { forbidden, notFound } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { orderClause, paginate } from "../../db/helpers.js";
import { addComment, APPROVAL_STATUSES, createTask, TASK_PRIORITIES, TASK_STATUSES, taskToDto, updateTask, type TaskRow } from "./service.js";

const createSchema = z.object({
  title: z.string().min(1).max(300),
  description: z.string().max(10000).nullable().optional(),
  priority: z.enum(TASK_PRIORITIES).default("medium"),
  dueDate: z.string().nullable().optional(),
  assigneeId: z.number().nullable().optional(),
  team: z.enum(TEAMS).nullable().optional(),
  status: z.enum(TASK_STATUSES).optional(),
  approvalStatus: z.enum(APPROVAL_STATUSES).optional(),
  recommendedFix: z.string().max(20000).nullable().optional(),
  url: z.string().max(2000).nullable().optional(),
  evidence: z.record(z.unknown()).optional(),
});

const patchSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  description: z.string().max(10000).nullable().optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  dueDate: z.string().nullable().optional(),
  assigneeId: z.number().nullable().optional(),
  team: z.enum(TEAMS).nullable().optional(),
  status: z.enum(TASK_STATUSES).optional(),
  approvalStatus: z.enum(APPROVAL_STATUSES).optional(),
  recommendedFix: z.string().max(20000).nullable().optional(),
});

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/tasks", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const where = ["t.project_id = ?"];
    const params: unknown[] = [projectId];
    for (const [key, col] of [["status", "t.status"], ["priority", "t.priority"], ["team", "t.team"], ["sourceType", "t.source_type"], ["approvalStatus", "t.approval_status"]] as const) {
      if (q[key] && q[key] !== "all") {
        const list = String(q[key]).split(",");
        where.push(`${col} IN (${list.map(() => "?").join(",")})`);
        params.push(...list);
      }
    }
    if (q.assigneeId) {
      where.push("t.assignee_id = ?");
      params.push(Number(q.assigneeId));
    }
    if (q.q) {
      where.push("(t.title LIKE ? OR t.url LIKE ?)");
      params.push(`%${q.q}%`, `%${q.q}%`);
    }
    const prio = "CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END";
    const order = q.sort ? orderClause(q.sort, ["t.due_date", "t.created_at", "t.updated_at", "t.status", "t.title"], `${prio}, t.created_at DESC`) : `ORDER BY ${prio}, t.created_at DESC`;
    const res = await paginate<TaskRow & { assignee_name: string | null; comments_count: number }>(
      db,
      `SELECT t.*, u.name AS assignee_name, (SELECT COUNT(*) FROM task_comments c WHERE c.task_id = t.id) AS comments_count FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id WHERE ${where.join(" AND ")}`,
      `SELECT COUNT(*) AS c FROM tasks t WHERE ${where.join(" AND ")}`,
      params,
      page,
      pageSize,
      order,
    );
    const counts = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM tasks WHERE project_id = ? GROUP BY status", [projectId]);
    return { ...res, items: res.items.map(taskToDto), byStatus: Object.fromEntries(counts.map((r) => [r.status, Number(r.c)])), statuses: TASK_STATUSES, priorities: TASK_PRIORITIES, teams: TEAMS };
  });

  app.post("/projects/:id/tasks", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const body = parseWith(createSchema, request.body);
    const task = await createTask(db, projectId, body, request.user?.id ?? null);
    await auditFromRequest(db, request, { action: "task.created", entity: "task", entityId: task.id, projectId });
    return reply.status(201).send(taskToDto(task));
  });

  app.get("/projects/:id/tasks/:taskId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const taskId = idParam(request, "taskId");
    const row = await db.get<TaskRow & { assignee_name: string | null }>("SELECT t.*, u.name AS assignee_name FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id WHERE t.id = ? AND t.project_id = ?", [taskId, projectId]);
    if (!row) throw notFound("Task");
    const comments = await db.all("SELECT c.*, u.name AS user_name FROM task_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.task_id = ? ORDER BY c.created_at", [taskId]);
    const history = await db.all("SELECT h.*, u.name AS user_name FROM task_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.task_id = ? ORDER BY h.created_at", [taskId]);
    const issue = row.source_type === "issue" && row.source_id ? await db.get("SELECT id, issue_type, severity, status, url, title FROM issues WHERE id = ?", [Number(row.source_id)]) : null;
    return { task: taskToDto(row), comments, history, issue };
  });

  app.patch("/projects/:id/tasks/:taskId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const taskId = idParam(request, "taskId");
    const body = parseWith(patchSchema, request.body);
    const existing = await db.get<TaskRow>("SELECT * FROM tasks WHERE id = ? AND project_id = ?", [taskId, projectId]);
    if (!existing) throw notFound("Task");
    // Approval decisions are reserved for managers and admins.
    if (body.approvalStatus && (body.approvalStatus === "approved" || body.approvalStatus === "rejected") && !["admin", "manager"].includes(request.user?.role ?? "")) {
      throw forbidden("Only managers or administrators can approve or reject");
    }
    if (body.status === "approved" && !["admin", "manager"].includes(request.user?.role ?? "")) throw forbidden("Only managers or administrators can mark a task approved");
    const task = await updateTask(
      db,
      taskId,
      {
        title: body.title,
        description: body.description,
        priority: body.priority,
        due_date: body.dueDate,
        assignee_id: body.assigneeId,
        team: body.team,
        status: body.status,
        approval_status: body.approvalStatus,
        recommended_fix: body.recommendedFix,
      },
      request.user?.id ?? null,
    );
    await auditFromRequest(db, request, { action: "task.updated", entity: "task", entityId: taskId, projectId, details: body });
    return taskToDto(task);
  });

  app.post("/projects/:id/tasks/:taskId/comments", { preHandler: requireWriter }, async (request, reply) => {
    const taskId = idParam(request, "taskId");
    const body = parseWith(z.object({ body: z.string().min(1).max(5000) }), request.body);
    const comment = await addComment(db, taskId, request.user?.id ?? null, body.body);
    return reply.status(201).send(comment);
  });

  app.delete("/projects/:id/tasks/:taskId", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const taskId = idParam(request, "taskId");
    const existing = await db.get<TaskRow>("SELECT * FROM tasks WHERE id = ? AND project_id = ?", [taskId, projectId]);
    if (!existing) throw notFound("Task");
    await db.run("DELETE FROM task_comments WHERE task_id = ?", [taskId]);
    await db.run("DELETE FROM task_history WHERE task_id = ?", [taskId]);
    await db.run("DELETE FROM tasks WHERE id = ?", [taskId]);
    await db.run("UPDATE issues SET task_id = NULL WHERE task_id = ?", [taskId]);
    await auditFromRequest(db, request, { action: "task.deleted", entity: "task", entityId: taskId, projectId });
    return { ok: true };
  });
};

export default routes;
