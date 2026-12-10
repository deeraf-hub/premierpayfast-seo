/**
 * Job scheduler: node-cron timers (Asia/Karachi by default), job_runs logging,
 * retries with backoff, failure notifications and a registry that other modules
 * plug their handlers into.
 */
import cron, { type ScheduledTask } from "node-cron";
import { config } from "../../config.js";
import { AppError, conflict } from "../../core/errors.js";
import type { ProjectRow } from "../../core/request.js";
import { sleep } from "../../core/http.js";
import type { Db } from "../../db/index.js";
import { insert, nowIso, parseJson, toJson, update } from "../../db/helpers.js";
import { describeCron, isValidCron, nextCronRun } from "./cron.js";

export type JobTrigger = "schedule" | "manual" | "api" | "cli";

export interface JobStep {
  name: string;
  status: "ok" | "skipped" | "failed";
  detail?: string;
  at: string;
}

export interface JobContext {
  db: Db;
  project: ProjectRow;
  trigger: JobTrigger;
  runId: number;
  log: (msg: string) => void;
  step: (name: string, status: JobStep["status"], detail?: string) => void;
}

export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown> | void>;

export interface JobDefinition {
  key: string;
  name: string;
  description: string;
  cron: string;
  group: "daily" | "weekly" | "monthly";
  retries: number;
  /** Paid providers this job can call; shown in the UI and used for budget messaging. */
  providers: string[];
}

const definitions = new Map<string, JobDefinition>();
const handlers = new Map<string, JobHandler>();
const timers = new Map<string, ScheduledTask>();
const running = new Set<string>();
let schedulerDb: Db | null = null;
let schedulerLog: (msg: string) => void = () => undefined;

export function defineJob(def: JobDefinition): void {
  definitions.set(def.key, def);
}

export function registerJobHandler(key: string, handler: JobHandler): void {
  handlers.set(key, handler);
}

export function listJobDefinitions(): JobDefinition[] {
  return [...definitions.values()];
}

export function hasHandler(key: string): boolean {
  return handlers.has(key);
}

/** Creates the default job rows for a project without overwriting user changes. */
export async function ensureDefaultJobs(db: Db, projectId: number, timezone = config.SCHEDULER_TIMEZONE): Promise<void> {
  const now = nowIso();
  for (const def of definitions.values()) {
    const existing = await db.get<{ id: number }>("SELECT id FROM jobs WHERE project_id = ? AND job_key = ?", [projectId, def.key]);
    if (existing) continue;
    await insert(db, "jobs", {
      project_id: projectId,
      job_key: def.key,
      name: def.name,
      description: def.description,
      schedule_cron: def.cron,
      timezone,
      is_enabled: 1,
      next_run_at: nextCronRun(def.cron, timezone)?.toISOString() ?? null,
      created_at: now,
      updated_at: now,
    });
  }
}

export interface JobRunResult {
  runId: number;
  status: "success" | "failed" | "skipped";
  attempts: number;
  durationMs: number;
  stats: Record<string, unknown>;
  error: string | null;
  steps: JobStep[];
}

export function isJobRunning(projectId: number, key: string): boolean {
  return running.has(`${projectId}:${key}`);
}

/** Runs a job now, with retries, logging to job_runs and notifying on final failure. */
export async function runJob(db: Db, project: ProjectRow, key: string, trigger: JobTrigger = "manual"): Promise<JobRunResult> {
  const def = definitions.get(key);
  if (!def) throw new AppError(404, "not_found", `Unknown job ${key}`);
  const lock = `${project.id}:${key}`;
  if (running.has(lock)) throw conflict(`Job ${def.name} is already running`);
  running.add(lock);
  const startedAt = nowIso();
  const started = Date.now();
  const logLines: string[] = [];
  const steps: JobStep[] = [];
  const log = (msg: string) => {
    logLines.push(`[${new Date().toISOString()}] ${msg}`);
    schedulerLog(`[${key}#${project.id}] ${msg}`);
  };
  const runId = await insert(db, "job_runs", { project_id: project.id, job_key: key, trigger, status: "running", attempt: 1, started_at: startedAt, log: "", steps: "[]", stats: "{}" });
  const ctx: JobContext = {
    db,
    project,
    trigger,
    runId,
    log,
    step: (name, status, detail) => steps.push({ name, status, detail, at: nowIso() }),
  };

  let status: JobRunResult["status"] = "failed";
  let stats: Record<string, unknown> = {};
  let error: string | null = null;
  let attempt = 0;
  const maxAttempts = def.retries + 1;
  const handler = handlers.get(key);
  try {
    if (!handler) {
      status = "skipped";
      error = null;
      ctx.step("handler", "skipped", "No handler registered for this job yet (module pending).");
      log("skipped: no handler registered");
    } else {
      for (attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          if (attempt > 1) await update(db, "job_runs", { attempt }, "id = ?", [runId]);
          log(`attempt ${attempt}/${maxAttempts} started`);
          const result = await handler(ctx);
          stats = (result as Record<string, unknown>) ?? {};
          status = stats.skipped === true ? "skipped" : "success";
          error = null;
          log(`finished: ${status}`);
          break;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          // Integration-not-configured / budget errors are expected states, not failures to retry.
          if (err instanceof AppError && (err.code === "integration_not_configured" || err.code === "budget_exceeded")) {
            status = "skipped";
            error = message;
            ctx.step("prerequisites", "skipped", message);
            log(`skipped: ${message}`);
            break;
          }
          error = message;
          log(`attempt ${attempt} failed: ${message}`);
          if (attempt < maxAttempts) {
            const delay = Math.min(60000, 5000 * 2 ** (attempt - 1));
            log(`retrying in ${Math.round(delay / 1000)}s`);
            await sleep(delay);
          }
        }
      }
    }
  } finally {
    running.delete(lock);
  }
  const durationMs = Date.now() - started;
  const finishedAt = nowIso();
  await update(db, "job_runs", { status, finished_at: finishedAt, duration_ms: durationMs, log: logLines.join("\n").slice(-200000), steps: toJson(steps), error, stats: toJson(stats) }, "id = ?", [runId]);
  const jobRow = await db.get<{ schedule_cron: string; timezone: string }>("SELECT schedule_cron, timezone FROM jobs WHERE project_id = ? AND job_key = ?", [project.id, key]);
  await update(
    db,
    "jobs",
    { last_run_at: finishedAt, last_status: status, next_run_at: jobRow ? nextCronRun(jobRow.schedule_cron, jobRow.timezone)?.toISOString() ?? null : null, updated_at: finishedAt },
    "project_id = ? AND job_key = ?",
    [project.id, key],
  );
  if (status === "failed") await notifyFailure(db, project, def, error ?? "Unknown error", runId).catch((e) => schedulerLog(`notify failed: ${e instanceof Error ? e.message : String(e)}`));
  return { runId, status, attempts: Math.max(1, Math.min(attempt, maxAttempts)), durationMs, stats, error, steps };
}

async function notifyFailure(db: Db, project: ProjectRow, def: JobDefinition, error: string, runId: number): Promise<void> {
  const subject = `[SEO Intelligence] Job failed: ${def.name} (${project.name})`;
  const body = `The scheduled job "${def.name}" failed after retries.\n\nProject: ${project.name}\nRun: #${runId}\nError: ${error}\n\nOpen the Automation Center for the full log.`;
  const { sendMail } = await import("../../integrations/smtp.js");
  const sent = await sendMail(db, project.id, { to: [], subject, text: body, html: `<pre>${body.replace(/</g, "&lt;")}</pre>` }).catch(() => false);
  if (!sent) {
    await insert(db, "notifications", { project_id: project.id, channel: "in_app", recipient: null, subject, body, status: "unread", created_at: nowIso() });
  }
}

// ---------------------------------------------------------------- timers
function scheduleRow(db: Db, row: { id: number; project_id: number; job_key: string; schedule_cron: string; timezone: string }, projectsById: Map<number, ProjectRow>): void {
  const id = `${row.project_id}:${row.job_key}`;
  timers.get(id)?.stop();
  timers.delete(id);
  if (!isValidCron(row.schedule_cron) || !cron.validate(row.schedule_cron)) {
    schedulerLog(`job ${id} has an invalid cron expression "${row.schedule_cron}" - not scheduled`);
    return;
  }
  const project = projectsById.get(row.project_id);
  if (!project) return;
  const task = cron.schedule(
    row.schedule_cron,
    () => {
      runJob(db, project, row.job_key, "schedule").catch((err) => schedulerLog(`job ${id} crashed: ${err instanceof Error ? err.message : String(err)}`));
    },
    { timezone: row.timezone || config.SCHEDULER_TIMEZONE },
  );
  timers.set(id, task);
}

/** (Re)loads enabled jobs for active projects and arms their timers. */
export async function reloadScheduler(db: Db): Promise<number> {
  for (const t of timers.values()) t.stop();
  timers.clear();
  if (!config.SCHEDULER_ENABLED) return 0;
  const projects = await db.all<ProjectRow>("SELECT * FROM projects WHERE is_active = 1");
  const byId = new Map(projects.map((p) => [p.id, p]));
  for (const p of projects) await ensureDefaultJobs(db, p.id, p.timezone || config.SCHEDULER_TIMEZONE);
  const rows = await db.all<{ id: number; project_id: number; job_key: string; schedule_cron: string; timezone: string }>("SELECT id, project_id, job_key, schedule_cron, timezone FROM jobs WHERE is_enabled = 1");
  for (const r of rows) {
    if (!byId.has(r.project_id) || !definitions.has(r.job_key)) continue;
    scheduleRow(db, r, byId);
    await update(db, "jobs", { next_run_at: nextCronRun(r.schedule_cron, r.timezone)?.toISOString() ?? null }, "id = ?", [r.id]);
  }
  return timers.size;
}

export async function startScheduler(db: Db, log: (msg: string) => void): Promise<void> {
  schedulerDb = db;
  schedulerLog = log;
  // Any run left "running" by a previous process crash is marked as failed.
  await db.run("UPDATE job_runs SET status = 'failed', error = 'Interrupted by process restart', finished_at = ? WHERE status = 'running'", [nowIso()]);
  const n = await reloadScheduler(db);
  log(config.SCHEDULER_ENABLED ? `scheduler armed: ${n} timer(s), timezone ${config.SCHEDULER_TIMEZONE}` : "scheduler disabled (SCHEDULER_ENABLED=false)");
}

/**
 * Serverless hosting has no long-lived timers. A platform cron calls this instead: it runs,
 * one after another, every enabled job whose next run time has passed, until the time budget
 * is used up. Jobs that do not fit stay due and run on the next call.
 */
export async function runDueJobs(db: Db, budgetMs: number, log: (msg: string) => void = () => undefined): Promise<Array<{ projectId: number; key: string; status: string }>> {
  schedulerDb = db;
  schedulerLog = log;
  const deadline = Date.now() + budgetMs;
  const projects = await db.all<ProjectRow>("SELECT * FROM projects WHERE is_active = 1");
  const byId = new Map(projects.map((p) => [p.id, p]));
  for (const p of projects) await ensureDefaultJobs(db, p.id, p.timezone || config.SCHEDULER_TIMEZONE);
  const now = new Date().toISOString();
  const rows = await db.all<{ project_id: number; job_key: string; schedule_cron: string; timezone: string; next_run_at: string | null }>(
    "SELECT project_id, job_key, schedule_cron, timezone, next_run_at FROM jobs WHERE is_enabled = 1 ORDER BY next_run_at",
  );
  const results: Array<{ projectId: number; key: string; status: string }> = [];
  for (const r of rows) {
    const project = byId.get(r.project_id);
    if (!project || !definitions.has(r.job_key)) continue;
    if (!r.next_run_at) {
      await update(db, "jobs", { next_run_at: nextCronRun(r.schedule_cron, r.timezone)?.toISOString() ?? null }, "project_id = ? AND job_key = ?", [r.project_id, r.job_key]);
      continue;
    }
    if (r.next_run_at > now) continue;
    if (Date.now() >= deadline) break;
    try {
      const res = await runJob(db, project, r.job_key, "schedule");
      results.push({ projectId: r.project_id, key: r.job_key, status: res.status });
    } catch (err) {
      results.push({ projectId: r.project_id, key: r.job_key, status: `error: ${err instanceof Error ? err.message : String(err)}` });
    }
  }
  return results;
}

export function stopScheduler(): void {
  for (const t of timers.values()) t.stop();
  timers.clear();
}

export function schedulerStatus() {
  return {
    enabled: config.SCHEDULER_ENABLED,
    timezone: config.SCHEDULER_TIMEZONE,
    timers: timers.size,
    running: [...running],
    hasDb: schedulerDb !== null,
    definitions: listJobDefinitions().map((d) => ({ ...d, humanSchedule: describeCron(d.cron), hasHandler: handlers.has(d.key) })),
  };
}

export function jobRowToDto(row: Record<string, unknown>) {
  const def = definitions.get(String(row.job_key));
  return {
    id: row.id,
    key: row.job_key,
    name: row.name,
    description: row.description,
    cron: row.schedule_cron,
    humanSchedule: describeCron(String(row.schedule_cron)),
    timezone: row.timezone,
    isEnabled: row.is_enabled === 1,
    lastRunAt: row.last_run_at ?? null,
    lastStatus: row.last_status ?? null,
    nextRunAt: row.next_run_at ?? null,
    group: def?.group ?? "daily",
    providers: def?.providers ?? [],
    retries: def?.retries ?? 0,
    hasHandler: handlers.has(String(row.job_key)),
    isRunning: running.has(`${row.project_id}:${row.job_key}`),
  };
}

export function parseRunRow(row: Record<string, unknown>) {
  return { ...row, steps: parseJson(row.steps, []), stats: parseJson(row.stats, {}) };
}
