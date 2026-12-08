import fs from "node:fs";
import path from "node:path";
import { config } from "../../config.js";
import type { Db } from "../../db/index.js";
import { insert, nowIso, parseJson, toJson, update } from "../../db/helpers.js";
import { notConfigured, notFound } from "../../core/errors.js";
import type { ProjectRow } from "../../core/request.js";
import { getIntegrationConfig, isConfigured, requireIntegration } from "../../integrations/store.js";
import { parseRecipients, sendMail } from "../../integrations/smtp.js";
import { uploadToDrive } from "../../integrations/drive.js";
import { createTaskFromRecommendation, syncIssuesToTasks } from "../tasks/service.js";
import type { JobContext } from "../automation/scheduler.js";
import { defaultPeriod, previousComparable, todayInTz, type Period, type ReportType } from "./period.js";
import { buildSnapshot, REPORT_TYPES, type ReportSnapshot } from "./snapshot.js";
import { renderCsv, renderPdf, renderXlsx } from "./render.js";

export const REPORT_TYPE_KEYS = Object.keys(REPORT_TYPES) as ReportType[];
export type ReportFormat = "pdf" | "xlsx" | "csv";

export const FORMAT_MIME: Record<ReportFormat, string> = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv; charset=utf-8",
};

export interface ReportFile {
  name: string;
  size: number;
  driveId?: string;
  driveLink?: string | null;
}

export interface ReportRow {
  id: number;
  project_id: number;
  type: string;
  title: string;
  period_start: string | null;
  period_end: string | null;
  data: string;
  files: string;
  created_by: number | null;
  generated_by: string;
  created_at: string;
  status: string;
  error: string | null;
  creator_name?: string | null;
}

export function reportDir(reportId: number): string {
  return path.resolve(config.DATA_DIR, "reports", String(reportId));
}

export function reportToDto(r: ReportRow, opts: { includeData?: boolean } = {}) {
  const files = parseJson<Partial<Record<ReportFormat, ReportFile>>>(r.files, {});
  const data = parseJson<ReportSnapshot | null>(r.data, null);
  return {
    id: r.id,
    type: r.type,
    typeLabel: REPORT_TYPES[r.type as ReportType]?.title ?? r.type,
    title: r.title,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    status: r.status,
    error: r.error,
    generatedBy: r.generated_by,
    createdBy: r.created_by,
    creatorName: r.creator_name ?? null,
    createdAt: r.created_at,
    files: Object.fromEntries(
      Object.entries(files).map(([fmt, f]) => [fmt, { ...f, downloadUrl: `/api/v1/projects/${r.project_id}/reports/${r.id}/download/${fmt}` }]),
    ),
    dataAvailability: data?.dataAvailability ?? [],
    ...(opts.includeData ? { data } : {}),
  };
}

export async function loadReport(db: Db, projectId: number, reportId: number): Promise<ReportRow> {
  const row = await db.get<ReportRow>(
    "SELECT r.*, u.name AS creator_name FROM reports r LEFT JOIN users u ON u.id = r.created_by WHERE r.id = ? AND r.project_id = ?",
    [reportId, projectId],
  );
  if (!row) throw notFound("Report");
  return row;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export interface GenerateInput {
  type: ReportType;
  periodStart?: string;
  periodEnd?: string;
  userId: number | null;
  generatedBy: "manual" | "schedule";
}

export async function generateReport(db: Db, project: ProjectRow, input: GenerateInput): Promise<ReportRow> {
  const tz = project.timezone || "Asia/Karachi";
  const today = todayInTz(tz);
  const def = REPORT_TYPES[input.type];
  const period: Period = input.periodStart && input.periodEnd ? { start: input.periodStart, end: input.periodEnd } : defaultPeriod(input.type, today);
  if (period.start > period.end) throw new Error("periodStart must be on or before periodEnd");
  const title = `${def.title}: ${period.start} to ${period.end}`;
  const id = await insert(db, "reports", {
    project_id: project.id,
    type: input.type,
    title,
    period_start: period.start,
    period_end: period.end,
    data: "{}",
    files: "{}",
    created_by: input.userId,
    generated_by: input.generatedBy,
    status: "generating",
    created_at: nowIso(),
  });
  try {
    const snap = await buildSnapshot(db, project, input.type, period, { today, comparison: previousComparable(period) });
    const dir = reportDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const base = `${slug(project.name)}-${slug(input.type)}-${period.start}_${period.end}`;
    const files: Record<ReportFormat, ReportFile> = {} as Record<ReportFormat, ReportFile>;
    const pdfName = `${base}.pdf`;
    await renderPdf(snap, path.join(dir, pdfName));
    files.pdf = { name: pdfName, size: fs.statSync(path.join(dir, pdfName)).size };
    const xlsxName = `${base}.xlsx`;
    await renderXlsx(snap, path.join(dir, xlsxName));
    files.xlsx = { name: xlsxName, size: fs.statSync(path.join(dir, xlsxName)).size };
    const csvName = `${base}.csv`;
    fs.writeFileSync(path.join(dir, csvName), renderCsv(snap), "utf8");
    files.csv = { name: csvName, size: fs.statSync(path.join(dir, csvName)).size };
    await update(db, "reports", { data: toJson(snap), files: toJson(files), status: "ready", error: null }, "id = ?", [id]);
  } catch (err) {
    await update(db, "reports", { status: "failed", error: (err instanceof Error ? err.message : String(err)).slice(0, 2000) }, "id = ?", [id]);
    throw err;
  }
  return loadReport(db, project.id, id);
}

export function reportFilePath(row: ReportRow, format: ReportFormat): { filePath: string; name: string } {
  const files = parseJson<Partial<Record<ReportFormat, ReportFile>>>(row.files, {});
  const f = files[format];
  if (!f) throw notFound(`${format.toUpperCase()} file`);
  const filePath = path.join(reportDir(row.id), path.basename(f.name));
  if (!fs.existsSync(filePath)) throw notFound(`${format.toUpperCase()} file`);
  return { filePath, name: f.name };
}

export async function deleteReport(db: Db, projectId: number, reportId: number) {
  await loadReport(db, projectId, reportId);
  await db.run("DELETE FROM reports WHERE id = ? AND project_id = ?", [reportId, projectId]);
  fs.rmSync(reportDir(reportId), { recursive: true, force: true });
}

async function smtpReady(db: Db, projectId: number): Promise<boolean> {
  const cfg = await getIntegrationConfig(db, projectId, "smtp");
  return !!(cfg?.host && cfg.user && cfg.password);
}

function summaryHtml(snap: ReportSnapshot | null, title: string): string {
  if (!snap) return `<p>${title}</p>`;
  const summary = snap.sections.find((s) => s.key === "summary") ?? snap.sections[0];
  const rows = (summary?.metrics ?? [])
    .slice(0, 12)
    .map((m) => `<tr><td>${m.label}</td><td><b>${m.value ?? "unavailable"}</b></td><td>${m.change != null ? `${m.change > 0 ? "+" : ""}${m.change}%` : ""}</td><td style="color:#6b7280">${m.status}</td></tr>`)
    .join("");
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111827">
<h2 style="color:#0B5FFF;margin:0 0 4px">Premier PayFast SEO Intelligence</h2>
<p style="margin:0 0 12px">${snap.title} for ${snap.project.name}, ${snap.period.start} to ${snap.period.end}.</p>
<table cellpadding="6" style="border-collapse:collapse;border:1px solid #e5e7eb">${rows}</table>
<p style="color:#6b7280;font-size:12px">Verified = measured; estimated = third-party estimate or sample; unavailable = source not connected. Full report attached.</p></div>`;
}

/** Emails the report files. Throws integration_not_configured when SMTP is not set up. */
export async function emailReport(db: Db, project: ProjectRow, reportId: number, to?: string[]) {
  if (!(await smtpReady(db, project.id))) throw notConfigured("SMTP email");
  const row = await loadReport(db, project.id, reportId);
  if (row.status !== "ready") throw new Error("Report is not ready.");
  const files = parseJson<Partial<Record<ReportFormat, ReportFile>>>(row.files, {});
  const attachments = (["pdf", "xlsx"] as ReportFormat[])
    .filter((f) => files[f])
    .map((f) => ({ filename: files[f]!.name, path: path.join(reportDir(row.id), files[f]!.name) }));
  const cfg = await getIntegrationConfig(db, project.id, "smtp");
  const recipients = to?.length ? to : parseRecipients(cfg?.recipients);
  if (!recipients.length) throw notConfigured("SMTP email", "No recipients: add default recipients on the Integrations page or pass 'to'.");
  const sent = await sendMail(db, project.id, { to: recipients, subject: `[SEO] ${row.title}`, html: summaryHtml(parseJson<ReportSnapshot | null>(row.data, null), row.title), attachments });
  return { sent, recipients };
}

/** Uploads report files to the configured Google Drive folder. */
export async function uploadReportToDrive(db: Db, project: ProjectRow, reportId: number) {
  const cfg = await requireIntegration(db, project.id, "google_drive");
  const row = await loadReport(db, project.id, reportId);
  const files = parseJson<Partial<Record<ReportFormat, ReportFile>>>(row.files, {});
  const out: Record<string, { id: string; webViewLink: string | null }> = {};
  for (const fmt of ["pdf", "xlsx"] as ReportFormat[]) {
    const f = files[fmt];
    if (!f) continue;
    const res = await uploadToDrive(db, project.id, cfg, path.join(reportDir(row.id), f.name), f.name);
    files[fmt] = { ...f, driveId: res.id, driveLink: res.webViewLink };
    out[fmt] = res;
  }
  await update(db, "reports", { files: toJson(files) }, "id = ?", [row.id]);
  return out;
}

// ------------------------------------------------------------------ daily digest
export interface DigestItem {
  priority: "critical" | "high" | "medium" | "low";
  kind: "issue" | "recommendation" | "task" | "job";
  title: string;
  detail: string | null;
  link: string;
}

const PRI = { critical: 0, high: 1, medium: 2, low: 3 } as const;

export async function buildDigest(db: Db, project: ProjectRow) {
  const tz = project.timezone || "Asia/Karachi";
  const today = todayInTz(tz);
  const items: DigestItem[] = [];
  const issues = await db.all<{ id: number; severity: string; title: string; url: string | null; c: number }>(
    "SELECT MIN(id) AS id, severity, title, MIN(url) AS url, COUNT(*) AS c FROM issues WHERE project_id = ? AND status = 'open' AND severity IN ('critical','high') AND task_id IS NULL GROUP BY issue_type, severity, title ORDER BY CASE severity WHEN 'critical' THEN 0 ELSE 1 END, COUNT(*) DESC LIMIT 10",
    [project.id],
  );
  for (const i of issues) items.push({ priority: i.severity as DigestItem["priority"], kind: "issue", title: i.title, detail: `${i.c} affected URL(s)${i.url ? `, e.g. ${i.url}` : ""}. Not yet assigned to a task.`, link: `/audit?issue=${i.id}` });
  const recs = await db.all<{ id: number; priority: string; title: string; module: string }>(
    "SELECT id, priority, title, module FROM recommendations WHERE project_id = ? AND status = 'open' AND task_id IS NULL AND priority IN ('critical','high') ORDER BY CASE priority WHEN 'critical' THEN 0 ELSE 1 END, updated_at DESC LIMIT 8",
    [project.id],
  );
  for (const r of recs) items.push({ priority: r.priority as DigestItem["priority"], kind: "recommendation", title: r.title, detail: `From ${r.module}.`, link: `/tasks?recommendation=${r.id}` });
  const overdue = await db.all<{ id: number; title: string; priority: string; due_date: string; team: string | null }>(
    "SELECT id, title, priority, due_date, team FROM tasks WHERE project_id = ? AND due_date IS NOT NULL AND due_date < ? AND status NOT IN ('done','rejected','approved') ORDER BY due_date LIMIT 10",
    [project.id, today],
  );
  for (const t of overdue) items.push({ priority: (t.priority as DigestItem["priority"]) ?? "medium", kind: "task", title: `Overdue: ${t.title}`, detail: `Due ${t.due_date}${t.team ? `, team ${t.team}` : ""}.`, link: `/tasks/${t.id}` });
  const since = new Date(Date.now() - 36 * 3600000).toISOString();
  const failed = await db.all<{ id: number; job_key: string; error: string | null }>(
    "SELECT id, job_key, error FROM job_runs WHERE project_id = ? AND status = 'failed' AND started_at >= ? ORDER BY started_at DESC LIMIT 10",
    [project.id, since],
  );
  for (const f of failed) items.push({ priority: "high", kind: "job", title: `Scheduled job failed: ${f.job_key}`, detail: f.error?.slice(0, 200) ?? null, link: `/automation?run=${f.id}` });
  items.sort((a, b) => PRI[a.priority] - PRI[b.priority]);
  const sev = await db.all<{ severity: string; c: number }>("SELECT severity, COUNT(*) AS c FROM issues WHERE project_id = ? AND status IN ('open','in_progress') GROUP BY severity", [project.id]);
  const counts: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const s of sev) counts[s.severity] = Number(s.c);
  return { date: today, items, openIssues: counts, overdueTasks: overdue.length, failedJobs: failed.length };
}

function digestText(project: ProjectRow, d: Awaited<ReturnType<typeof buildDigest>>): string {
  const lines = [`Daily SEO action list for ${project.name} (${d.date})`, `Open issues: ${d.openIssues.critical} critical, ${d.openIssues.high} high, ${d.openIssues.medium} medium, ${d.openIssues.low} low.`, ""];
  if (!d.items.length) lines.push("No urgent actions today.");
  d.items.forEach((i, n) => lines.push(`${n + 1}. [${i.priority.toUpperCase()}] ${i.title}${i.detail ? ` - ${i.detail}` : ""}`));
  return lines.join("\n");
}

/** Scheduled job: daily 09:45. Emails when SMTP is configured, otherwise stores an in-app notification. */
export async function runDailyDigest(ctx: JobContext) {
  const { db, project } = ctx;
  const digest = await buildDigest(db, project);
  const text = digestText(project, digest);
  ctx.step("build", "ok", `${digest.items.length} action item(s)`);
  let channel: "email" | "in_app" = "in_app";
  let emailed = false;
  if (await smtpReady(db, project.id)) {
    const html = `<div style="font-family:Arial,sans-serif;font-size:14px"><h2 style="color:#0B5FFF">Daily SEO action list</h2><pre style="font-family:inherit;white-space:pre-wrap">${text.replace(/</g, "&lt;")}</pre><p><a href="${config.DASHBOARD_URL}/tasks">Open the dashboard</a></p></div>`;
    emailed = await sendMail(db, project.id, { subject: `[SEO] Daily action list ${digest.date}`, html, text });
    channel = emailed ? "email" : "in_app";
    ctx.step("email", emailed ? "ok" : "failed", emailed ? "Sent" : "Email failed; stored in-app instead");
  } else {
    ctx.step("email", "skipped", "SMTP not configured; stored as in-app notification");
  }
  if (!emailed) {
    await insert(db, "notifications", { project_id: project.id, channel: "in_app", recipient: null, subject: `Daily SEO action list ${digest.date}`, body: text, status: "unread", created_at: nowIso() });
  }
  return { items: digest.items.length, channel, openIssues: digest.openIssues, overdueTasks: digest.overdueTasks, failedJobs: digest.failedJobs };
}

async function distribute(ctx: JobContext, report: ReportRow) {
  const out: Record<string, unknown> = {};
  if (await smtpReady(ctx.db, ctx.project.id)) {
    try {
      out.email = await emailReport(ctx.db, ctx.project, report.id);
      ctx.step("email", "ok", "Report emailed");
    } catch (err) {
      ctx.step("email", "failed", (err as Error).message);
    }
  } else ctx.step("email", "skipped", "SMTP not configured");
  if (await isConfigured(ctx.db, ctx.project.id, "google_drive")) {
    try {
      out.drive = await uploadReportToDrive(ctx.db, ctx.project, report.id);
      ctx.step("drive", "ok", "Uploaded to Google Drive");
    } catch (err) {
      ctx.step("drive", "failed", (err as Error).message);
    }
  } else ctx.step("drive", "skipped", "Google Drive not configured");
  return out;
}

/** Scheduled job: Monday 11:30. Weekly report, team assignments and distribution. */
export async function runWeeklyReport(ctx: JobContext) {
  const { db, project } = ctx;
  const report = await generateReport(db, project, { type: "weekly_seo", userId: null, generatedBy: "schedule" });
  ctx.step("report", "ok", `Report #${report.id} generated`);
  const sync = await syncIssuesToTasks(db, project.id, { minSeverity: "high", createdBy: null });
  ctx.step("issue-tasks", "ok", `${sync.created} task(s) created from high/critical issues`);
  const recs = await db.all<{ id: number }>(
    "SELECT id FROM recommendations WHERE project_id = ? AND status = 'open' AND task_id IS NULL AND priority IN ('critical','high') ORDER BY CASE priority WHEN 'critical' THEN 0 ELSE 1 END, updated_at DESC LIMIT 5",
    [project.id],
  );
  let recTasks = 0;
  for (const r of recs) {
    const res = await createTaskFromRecommendation(db, project.id, r.id, null);
    if (res.created) recTasks++;
  }
  ctx.step("recommendation-tasks", "ok", `${recTasks} task(s) created from top recommendations`);
  const dist = await distribute(ctx, report);
  return { reportId: report.id, tasksFromIssues: sync.created, tasksFromRecommendations: recTasks, ...dist };
}

/** Scheduled job: 1st of the month 09:00. Executive report for the previous month. */
export async function runMonthlyReport(ctx: JobContext) {
  const report = await generateReport(ctx.db, ctx.project, { type: "executive", userId: null, generatedBy: "schedule" });
  ctx.step("report", "ok", `Executive report #${report.id} (${report.period_start} to ${report.period_end})`);
  const dist = await distribute(ctx, report);
  return { reportId: report.id, periodStart: report.period_start, periodEnd: report.period_end, ...dist };
}
