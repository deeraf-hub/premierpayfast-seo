import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { background } from "../../core/background.js";
import { requireAuth, requireManager, requireWriter } from "../../core/auth.js";
import { badRequest, notFound } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { nowIso, paginate, update } from "../../db/helpers.js";
import { isValidCron, nextCronRun } from "./cron.js";
import { ensureDefaultJobs, isJobRunning, jobRowToDto, parseRunRow, reloadScheduler, runJob, schedulerStatus } from "./scheduler.js";

const patchSchema = z.object({
  isEnabled: z.boolean().optional(),
  cron: z.string().min(9).max(100).optional(),
  timezone: z.string().optional(),
});

const routes: RouteModule = async (app, { db }) => {
  app.get("/automation/status", { preHandler: requireAuth }, async () => schedulerStatus());

  app.get("/projects/:id/jobs", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    await ensureDefaultJobs(db, projectId, project.timezone);
    const rows = await db.all<Record<string, unknown>>("SELECT * FROM jobs WHERE project_id = ? ORDER BY job_key", [projectId]);
    const lastRuns = await db.all<Record<string, unknown>>(
      "SELECT r.* FROM job_runs r WHERE r.project_id = ? AND r.id IN (SELECT MAX(id) FROM job_runs WHERE project_id = ? GROUP BY job_key)",
      [projectId, projectId],
    );
    const lastByKey = new Map(lastRuns.map((r) => [String(r.job_key), parseRunRow(r)]));
    return { items: rows.map((r) => ({ ...jobRowToDto(r), lastRun: lastByKey.get(String(r.job_key)) ?? null })), scheduler: schedulerStatus() };
  });

  app.patch("/projects/:id/jobs/:key", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const key = (request.params as { key: string }).key;
    const body = parseWith(patchSchema, request.body);
    const row = await db.get<Record<string, unknown>>("SELECT * FROM jobs WHERE project_id = ? AND job_key = ?", [projectId, key]);
    if (!row) throw notFound("Job");
    const data: Record<string, unknown> = { updated_at: nowIso() };
    if (body.isEnabled !== undefined) data.is_enabled = body.isEnabled ? 1 : 0;
    if (body.cron) {
      if (!isValidCron(body.cron)) throw badRequest("Invalid cron expression (expected 5 fields, e.g. '0 9 * * *')");
      data.schedule_cron = body.cron;
    }
    if (body.timezone) {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: body.timezone });
      } catch {
        throw badRequest("Invalid IANA timezone");
      }
      data.timezone = body.timezone;
    }
    const cronExpr = String(data.schedule_cron ?? row.schedule_cron);
    const tz = String(data.timezone ?? row.timezone);
    data.next_run_at = (data.is_enabled ?? row.is_enabled) === 1 ? nextCronRun(cronExpr, tz)?.toISOString() ?? null : null;
    await update(db, "jobs", data, "id = ?", [row.id]);
    await reloadScheduler(db);
    await auditFromRequest(db, request, { action: "job.updated", entity: "job", entityId: key, projectId, details: body });
    return jobRowToDto((await db.get<Record<string, unknown>>("SELECT * FROM jobs WHERE id = ?", [row.id])) as Record<string, unknown>);
  });

  app.post("/projects/:id/jobs/:key/run", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const key = (request.params as { key: string }).key;
    const row = await db.get("SELECT id FROM jobs WHERE project_id = ? AND job_key = ?", [projectId, key]);
    if (!row) throw notFound("Job");
    if (isJobRunning(projectId, key)) throw badRequest("Job is already running");
    await auditFromRequest(db, request, { action: "job.run_now", entity: "job", entityId: key, projectId });
    const wait = (request.query as { wait?: string }).wait === "true";
    const promise = background(runJob(db, project, key, "manual"));
    if (wait) return promise;
    promise.catch((err) => app.log.error({ err }, `job ${key} failed`));
    return reply.status(202).send({ ok: true, key, status: "started" });
  });

  app.get("/projects/:id/job-runs", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const where = ["project_id = ?"];
    const params: unknown[] = [projectId];
    if (q.key) {
      where.push("job_key = ?");
      params.push(q.key);
    }
    if (q.status) {
      where.push("status = ?");
      params.push(q.status);
    }
    const res = await paginate<Record<string, unknown>>(
      db,
      `SELECT id, project_id, job_key, trigger, status, attempt, started_at, finished_at, duration_ms, error, stats FROM job_runs WHERE ${where.join(" AND ")}`,
      `SELECT COUNT(*) AS c FROM job_runs WHERE ${where.join(" AND ")}`,
      params,
      page,
      pageSize,
      "ORDER BY started_at DESC",
    );
    return { ...res, items: res.items.map((r) => ({ ...r, stats: JSON.parse(String(r.stats ?? "{}")) })) };
  });

  app.get("/projects/:id/job-runs/:runId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const runId = idParam(request, "runId");
    const row = await db.get<Record<string, unknown>>("SELECT * FROM job_runs WHERE id = ? AND project_id = ?", [runId, projectId]);
    if (!row) throw notFound("Job run");
    return parseRunRow(row);
  });

  app.get("/projects/:id/notifications", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const { page, pageSize } = paging(request.query as Record<string, unknown>);
    return paginate(db, "SELECT * FROM notifications WHERE project_id = ?", "SELECT COUNT(*) AS c FROM notifications WHERE project_id = ?", [projectId], page, pageSize, "ORDER BY created_at DESC");
  });

  app.post("/projects/:id/notifications/:notificationId/read", { preHandler: requireAuth }, async (request) => {
    const id = idParam(request, "notificationId");
    await db.run("UPDATE notifications SET status = 'read' WHERE id = ? AND project_id = ?", [id, idParam(request)]);
    return { ok: true };
  });
};

export default routes;
