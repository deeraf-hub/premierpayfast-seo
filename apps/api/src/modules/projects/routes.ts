import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireManager } from "../../core/auth.js";
import { listDataSources } from "../../core/datasources.js";
import { conflict } from "../../core/errors.js";
import { idParam, loadProject, parseWith, toProjectDto, type ProjectRow } from "../../core/request.js";
import { insert, nowIso, parseJson, toJson, update } from "../../db/helpers.js";
import { ensureDefaultJobs } from "../automation/scheduler.js";

const createSchema = z.object({
  name: z.string().min(1).max(120),
  baseUrl: z.string().url(),
  timezone: z.string().default("Asia/Karachi"),
  brandTerms: z.array(z.string()).default([]),
  settings: z.record(z.unknown()).default({}),
});
const patchSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  baseUrl: z.string().url().optional(),
  timezone: z.string().optional(),
  brandTerms: z.array(z.string()).optional(),
  settings: z.record(z.unknown()).optional(),
  isActive: z.boolean().optional(),
});

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects", { preHandler: requireAuth }, async () => {
    const rows = await db.all<ProjectRow>("SELECT * FROM projects ORDER BY created_at");
    return { items: rows.map(toProjectDto) };
  });

  app.post("/projects", { preHandler: requireManager }, async (request, reply) => {
    const body = parseWith(createSchema, request.body);
    const domain = new URL(body.baseUrl).hostname.toLowerCase();
    const dup = await db.get("SELECT id FROM projects WHERE domain = ?", [domain]);
    if (dup) throw conflict("A project for this domain already exists");
    const now = nowIso();
    const id = await insert(db, "projects", {
      name: body.name,
      domain,
      base_url: body.baseUrl.replace(/\/$/, ""),
      timezone: body.timezone,
      brand_terms: toJson(body.brandTerms),
      settings: toJson(body.settings),
      is_active: 1,
      created_at: now,
      updated_at: now,
    });
    await ensureDefaultJobs(db, id, body.timezone);
    await auditFromRequest(db, request, { action: "project.created", entity: "project", entityId: id, projectId: id, details: { domain } });
    return reply.status(201).send(toProjectDto(await loadProject(db, id)));
  });

  app.get("/projects/:id", { preHandler: requireAuth }, async (request) => {
    const project = await loadProject(db, idParam(request));
    return toProjectDto(project);
  });

  app.patch("/projects/:id", { preHandler: requireManager }, async (request) => {
    const id = idParam(request);
    const project = await loadProject(db, id);
    const body = parseWith(patchSchema, request.body);
    const data: Record<string, unknown> = { updated_at: nowIso() };
    if (body.name !== undefined) data.name = body.name;
    if (body.baseUrl !== undefined) {
      data.base_url = body.baseUrl.replace(/\/$/, "");
      data.domain = new URL(body.baseUrl).hostname.toLowerCase();
    }
    if (body.timezone !== undefined) data.timezone = body.timezone;
    if (body.brandTerms !== undefined) data.brand_terms = toJson(body.brandTerms);
    if (body.settings !== undefined) {
      // Shallow-merge so partial settings updates (e.g. only crawler options) keep the rest.
      const current = parseJson<Record<string, unknown>>(project.settings, {});
      data.settings = toJson({ ...current, ...body.settings });
    }
    if (body.isActive !== undefined) data.is_active = body.isActive ? 1 : 0;
    await update(db, "projects", data, "id = ?", [id]);
    await auditFromRequest(db, request, { action: "project.updated", entity: "project", entityId: id, projectId: id, details: Object.keys(body) });
    return toProjectDto(await loadProject(db, id));
  });

  app.get("/projects/:id/data-sources", { preHandler: requireAuth }, async (request) => {
    const id = idParam(request);
    await loadProject(db, id);
    return { items: await listDataSources(db, id) };
  });
};

export default routes;
