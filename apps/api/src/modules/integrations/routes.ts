import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { config } from "../../config.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAdmin, requireAuth } from "../../core/auth.js";
import { badRequest, notFound } from "../../core/errors.js";
import { idParam, loadProject, parseWith } from "../../core/request.js";
import { createOAuthStartUrl, handleOAuthCallback } from "../../integrations/google.js";
import { PROVIDER_MAP, PROVIDERS, type ProviderKey } from "../../integrations/providers.js";
import { deleteIntegration, getIntegrationState, listIntegrationStates, saveIntegration, testIntegration } from "../../integrations/store.js";

function providerParam(request: { params: unknown }): ProviderKey {
  const p = (request.params as Record<string, string>).provider;
  if (!PROVIDER_MAP[p]) throw notFound(`Provider ${p}`);
  return p as ProviderKey;
}

const routes: RouteModule = async (app, { db }) => {
  /** Catalogue of providers (fields, docs, setup steps) for the Integrations page. */
  app.get("/integrations/providers", { preHandler: requireAuth }, async () => ({
    items: PROVIDERS,
    oauthRedirectUri: config.GOOGLE_OAUTH_REDIRECT_URI,
  }));

  app.get("/projects/:id/integrations", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    return { items: await listIntegrationStates(db, projectId) };
  });

  app.get("/projects/:id/integrations/:provider", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const provider = providerParam(request);
    const state = await getIntegrationState(db, projectId, provider);
    if (!state) throw notFound("Integration");
    return { ...state, definition: PROVIDER_MAP[provider] };
  });

  app.put("/projects/:id/integrations/:provider", { preHandler: requireAdmin }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const provider = providerParam(request);
    const body = parseWith(z.record(z.unknown()), request.body);
    const state = await saveIntegration(db, projectId, provider, body);
    await auditFromRequest(db, request, {
      action: "integration.saved",
      entity: "integration",
      entityId: provider,
      projectId,
      details: { fields: Object.keys(body).filter((k) => body[k] !== "" && body[k] !== undefined) },
    });
    return { ...state, definition: PROVIDER_MAP[provider] };
  });

  app.post("/projects/:id/integrations/:provider/test", { preHandler: requireAdmin }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const provider = providerParam(request);
    const result = await testIntegration(db, projectId, provider);
    await auditFromRequest(db, request, { action: "integration.tested", entity: "integration", entityId: provider, projectId, details: { ok: result.ok } });
    return { ...result, state: await getIntegrationState(db, projectId, provider) };
  });

  app.delete("/projects/:id/integrations/:provider", { preHandler: requireAdmin }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const provider = providerParam(request);
    await deleteIntegration(db, projectId, provider);
    await auditFromRequest(db, request, { action: "integration.deleted", entity: "integration", entityId: provider, projectId });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Google OAuth (shared by GSC / GA4 / Drive)
  app.get("/projects/:id/integrations/google/oauth/start", { preHandler: requireAdmin }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const url = await createOAuthStartUrl(db, projectId, request.user?.id ?? 0);
    const q = request.query as { redirect?: string };
    if (q.redirect === "false") return { url };
    return reply.redirect(url);
  });

  app.get("/integrations/google/oauth/callback", async (request, reply) => {
    const q = request.query as { code?: string; state?: string; error?: string };
    const dash = config.DASHBOARD_URL.replace(/\/$/, "");
    if (q.error) return reply.redirect(`${dash}/integrations?google=error&message=${encodeURIComponent(q.error)}`);
    if (!q.code || !q.state) throw badRequest("Missing code or state");
    try {
      const result = await handleOAuthCallback(db, q.code, q.state);
      await auditFromRequest(db, request, { action: "integration.google_connected", entity: "integration", entityId: "google_oauth", projectId: result.projectId, details: { email: result.email } });
      return reply.redirect(`${dash}/integrations?google=connected&project=${result.projectId}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.redirect(`${dash}/integrations?google=error&message=${encodeURIComponent(message)}`);
    }
  });
};

export default routes;
