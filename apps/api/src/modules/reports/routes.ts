import fs from "node:fs";
import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireManager, requireWriter } from "../../core/auth.js";
import { badRequest } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { paginate } from "../../db/helpers.js";
import { isConfigured } from "../../integrations/store.js";
import { REPORT_TYPES } from "./snapshot.js";
import { defaultPeriod, todayInTz, type ReportType } from "./period.js";
import {
  buildDigest,
  deleteReport,
  emailReport,
  FORMAT_MIME,
  generateReport,
  loadReport,
  REPORT_TYPE_KEYS,
  reportFilePath,
  reportToDto,
  uploadReportToDrive,
  type ReportFormat,
  type ReportRow,
} from "./service.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const generateSchema = z
  .object({
    type: z.enum(REPORT_TYPE_KEYS as [ReportType, ...ReportType[]]),
    periodStart: date.optional(),
    periodEnd: date.optional(),
  })
  .refine((v) => (!v.periodStart && !v.periodEnd) || (v.periodStart && v.periodEnd && v.periodStart <= v.periodEnd), {
    message: "Provide both periodStart and periodEnd (start on or before end), or neither.",
  });

const routes: RouteModule = async (app, { db }) => {
  app.get("/reports/types", { preHandler: requireAuth }, async () => ({
    items: REPORT_TYPE_KEYS.map((k) => ({ type: k, title: REPORT_TYPES[k].title, description: REPORT_TYPES[k].description, defaultPeriod: defaultPeriod(k, todayInTz("Asia/Karachi")) })),
    formats: ["pdf", "xlsx", "csv"],
  }));

  app.get("/projects/:id/reports", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const where = ["r.project_id = ?"];
    const params: unknown[] = [projectId];
    if (q.type) {
      where.push("r.type = ?");
      params.push(q.type);
    }
    const w = where.join(" AND ");
    const res = await paginate<ReportRow>(
      db,
      `SELECT r.id, r.project_id, r.type, r.title, r.period_start, r.period_end, r.files, r.created_by, r.generated_by, r.created_at, r.status, r.error, '{}' AS data, u.name AS creator_name FROM reports r LEFT JOIN users u ON u.id = r.created_by WHERE ${w}`,
      `SELECT COUNT(*) AS c FROM reports r WHERE ${w}`,
      params,
      page,
      pageSize,
      "ORDER BY r.created_at DESC, r.id DESC",
    );
    return {
      ...res,
      items: res.items.map((r) => reportToDto(r)),
      distribution: { email: await isConfigured(db, projectId, "smtp"), drive: await isConfigured(db, projectId, "google_drive") },
    };
  });

  app.post("/projects/:id/reports", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const body = parseWith(generateSchema, request.body);
    const row = await generateReport(db, project, { type: body.type, periodStart: body.periodStart, periodEnd: body.periodEnd, userId: request.user?.id ?? null, generatedBy: "manual" });
    await auditFromRequest(db, request, { projectId, action: "report.generate", entity: "report", entityId: row.id, details: { type: body.type, period: [row.period_start, row.period_end] } });
    reply.code(201);
    return reportToDto(row);
  });

  app.get("/projects/:id/reports/digest/preview", { preHandler: requireAuth }, async (request) => {
    const project = await loadProject(db, idParam(request));
    return buildDigest(db, project);
  });

  app.get("/projects/:id/reports/:reportId", { preHandler: requireAuth }, async (request) => {
    const row = await loadReport(db, idParam(request), idParam(request, "reportId"));
    return reportToDto(row, { includeData: true });
  });

  app.get("/projects/:id/reports/:reportId/download/:format", { preHandler: requireAuth }, async (request, reply) => {
    const projectId = idParam(request);
    const format = (request.params as Record<string, string>).format as ReportFormat;
    if (!["pdf", "xlsx", "csv"].includes(format)) throw badRequest("Format must be pdf, xlsx or csv");
    const row = await loadReport(db, projectId, idParam(request, "reportId"));
    const { filePath, name } = reportFilePath(row, format);
    const inline = (request.query as Record<string, string | undefined>).inline === "true" && format === "pdf";
    reply.header("Content-Type", FORMAT_MIME[format]);
    reply.header("Content-Disposition", `${inline ? "inline" : "attachment"}; filename="${name.replace(/"/g, "")}"`);
    reply.header("Content-Length", fs.statSync(filePath).size);
    return reply.send(fs.createReadStream(filePath));
  });

  app.post("/projects/:id/reports/:reportId/email", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const reportId = idParam(request, "reportId");
    const body = parseWith(z.object({ to: z.array(z.string().email()).max(20).optional() }), request.body ?? {});
    const res = await emailReport(db, project, reportId, body.to);
    await auditFromRequest(db, request, { projectId, action: "report.email", entity: "report", entityId: reportId, details: { recipients: res.recipients.length, sent: res.sent } });
    return res;
  });

  app.post("/projects/:id/reports/:reportId/drive", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const reportId = idParam(request, "reportId");
    const res = await uploadReportToDrive(db, project, reportId);
    await auditFromRequest(db, request, { projectId, action: "report.drive_upload", entity: "report", entityId: reportId });
    return { uploaded: res };
  });

  app.delete("/projects/:id/reports/:reportId", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const reportId = idParam(request, "reportId");
    await deleteReport(db, projectId, reportId);
    await auditFromRequest(db, request, { projectId, action: "report.delete", entity: "report", entityId: reportId });
    return { ok: true };
  });
};

export default routes;
