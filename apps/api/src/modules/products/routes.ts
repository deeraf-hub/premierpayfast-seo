import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireManager, requireWriter } from "../../core/auth.js";
import { getDataSource } from "../../core/datasources.js";
import { conflict, notFound } from "../../core/errors.js";
import { idParam, loadProject, parseWith } from "../../core/request.js";
import { nowIso, parseJson, toJson } from "../../db/helpers.js";
import { isAiAvailable } from "../../integrations/ai.js";
import { flagUnverifiedClaims } from "./builder.js";
import { generateStrategy, getStrategyRow, productDefs, productOverviewExtras, setStrategyStatus, STATUS_LABELS, strategyToDto } from "./service.js";

const generating = new Set<string>();

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/products", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const items = [];
    for (const p of productDefs(project)) {
      const row = await db.get<any>("SELECT * FROM product_strategies WHERE project_id = ? AND product_key = ?", [projectId, p.key]);
      if (!row) continue;
      const dto = strategyToDto(row, await productOverviewExtras(db, project, p.key));
      items.push({ ...dto, strategy: undefined, summary: dto.isGenerated ? { primaryKeyword: (dto.strategy as any).keywords?.primary?.keyword ?? null, metaTitle: (dto.strategy as any).onPage?.metaTitle ?? null, dataGaps: (dto.strategy as any).dataGaps ?? [] } : null });
    }
    return { items, statuses: STATUS_LABELS, aiAvailable: await isAiAvailable(db, projectId), dataSource: await getDataSource(db, projectId, "products") };
  });

  app.get("/projects/:id/products/:productKey", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const key = String((request.params as Record<string, string>).productKey);
    const row = await getStrategyRow(db, projectId, key);
    return strategyToDto(row, await productOverviewExtras(db, project, key));
  });

  app.post("/projects/:id/products/:productKey/generate", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const key = String((request.params as Record<string, string>).productKey);
    const body = parseWith(z.object({ verifiedContent: z.string().max(20000).optional(), useAi: z.boolean().optional() }), request.body ?? {});
    const lock = `${projectId}:${key}`;
    if (generating.has(lock)) throw conflict("Strategy generation is already running for this product");
    generating.add(lock);
    try {
      const row = await generateStrategy(db, project, key, body, request.user?.id ?? null);
      await auditFromRequest(db, request, { action: "product_strategy.generated", entity: "product_strategy", entityId: row.id, projectId, details: { product: key, generatedBy: row.generated_by, verifiedContentChars: body.verifiedContent?.length ?? 0 } });
      return strategyToDto(row, await productOverviewExtras(db, project, key));
    } finally {
      generating.delete(lock);
    }
  });

  /** Manual edits to the strategy. Any edit returns the strategy to draft and re-runs the claim check. */
  app.patch("/projects/:id/products/:productKey", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const key = String((request.params as Record<string, string>).productKey);
    const row = await getStrategyRow(db, projectId, key);
    const body = parseWith(
      z.object({
        pageUrl: z.string().url().nullable().optional(),
        onPage: z.object({ metaTitle: z.string().max(70).optional(), metaDescription: z.string().max(200).optional(), h1: z.string().max(200).optional() }).optional(),
        notes: z.string().max(5000).nullable().optional(),
        strategy: z.record(z.unknown()).optional(),
      }),
      request.body ?? {},
    );
    const strategy = { ...parseJson<Record<string, any>>(row.strategy, {}), ...(body.strategy ?? {}) };
    const warnings: string[] = [];
    if (body.onPage) {
      strategy.onPage = { ...(strategy.onPage ?? {}), ...body.onPage };
      const verifiedText = String(strategy.verifiedSource?.text ?? "");
      for (const field of ["metaTitle", "metaDescription", "h1"] as const) {
        const v = body.onPage[field];
        if (!v) continue;
        const g = flagUnverifiedClaims(v, verifiedText);
        if (g.flagged.length) warnings.push(`${field}: contains claims not found in verified content (${g.flagged.flatMap((f) => f.types).join(", ")}).`);
      }
      if (body.onPage.metaTitle !== undefined) {
        strategy.onPage.metaTitleLength = body.onPage.metaTitle.length;
        if (body.onPage.metaTitle.length > 60) warnings.push("metaTitle is longer than 60 characters.");
      }
      if (body.onPage.metaDescription !== undefined) {
        strategy.onPage.metaDescriptionLength = body.onPage.metaDescription.length;
        if (body.onPage.metaDescription.length < 120 || body.onPage.metaDescription.length > 155) warnings.push("metaDescription should be 120-155 characters.");
      }
    }
    if (body.notes !== undefined) strategy.notes = body.notes;
    strategy.lastEditedAt = nowIso();
    strategy.lastEditedBy = request.user?.id ?? null;
    await db.run("UPDATE product_strategies SET strategy = ?, page_url = COALESCE(?, page_url), status = 'draft', approved_by = NULL, approved_at = NULL, updated_at = ? WHERE id = ?", [toJson(strategy), body.pageUrl ?? null, nowIso(), row.id]);
    await auditFromRequest(db, request, { action: "product_strategy.edited", entity: "product_strategy", entityId: row.id, projectId, details: { product: key, fields: Object.keys(body), warnings } });
    return { ...strategyToDto(await getStrategyRow(db, projectId, key), await productOverviewExtras(db, project, key)), warnings };
  });

  app.post("/projects/:id/products/:productKey/status", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const key = String((request.params as Record<string, string>).productKey);
    const body = parseWith(z.object({ status: z.enum(["approved", "rejected", "draft"]), note: z.string().max(2000).optional() }), request.body);
    const row = await setStrategyStatus(db, projectId, key, body.status, request.user?.id ?? null, body.note);
    await auditFromRequest(db, request, { action: `product_strategy.${body.status}`, entity: "product_strategy", entityId: row.id, projectId, details: { product: key, note: body.note } });
    return strategyToDto(row, await productOverviewExtras(db, project, key));
  });

  app.post("/projects/:id/products/:productKey/approve", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const key = String((request.params as Record<string, string>).productKey);
    const note = parseWith(z.object({ note: z.string().max(2000).optional() }), request.body ?? {}).note;
    const row = await setStrategyStatus(db, projectId, key, "approved", request.user?.id ?? null, note);
    if (!row) throw notFound("Product strategy");
    await auditFromRequest(db, request, { action: "product_strategy.approved", entity: "product_strategy", entityId: row.id, projectId, details: { product: key, note } });
    return strategyToDto(row, await productOverviewExtras(db, project, key));
  });
};

export default routes;
