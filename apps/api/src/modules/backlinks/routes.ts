import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireManager, requireWriter } from "../../core/auth.js";
import { getDataSource } from "../../core/datasources.js";
import { AppError, badRequest } from "../../core/errors.js";
import { idParam, loadProject, paging, parseWith } from "../../core/request.js";
import { insert, nowIso, orderClause, paginate, parseJson, update } from "../../db/helpers.js";
import { isConfigured } from "../../integrations/store.js";
import {
  backlinkSignals,
  canTransition,
  classifyAnchor,
  detectProhibitedTactic,
  growth,
  LINK_POLICY,
  OPPORTUNITY_STATUSES,
  OPPORTUNITY_TYPES,
  STATUS_TRANSITIONS,
  type SignalLink,
} from "./analysis.js";
import {
  backlinkToDto,
  draftOutreach,
  getSnapshots,
  loadOpportunity,
  opportunityToDto,
  saveDraft,
  snapshotToDto,
  suggestIntersectionOpportunities,
  syncBacklinks,
  type BacklinkRow,
  type OpportunityRow,
  type SnapshotRow,
} from "./service.js";

const listQuery = z.object({
  status: z.enum(["active", "lost", "broken", "all"]).optional(),
  dofollow: z.enum(["true", "false"]).optional(),
  domain: z.string().optional(),
  q: z.string().optional(),
  sort: z.string().optional(),
  page: z.coerce.number().optional(),
  pageSize: z.coerce.number().optional(),
});

const oppCreate = z.object({
  domain: z.string().min(3).max(253),
  name: z.string().max(200).optional().nullable(),
  url: z.string().url().optional().nullable(),
  type: z.enum(OPPORTUNITY_TYPES),
  rationale: z.string().max(4000).optional().nullable(),
  contactHint: z.string().max(500).optional().nullable(),
  targetPage: z.string().url().optional().nullable(),
  notes: z.string().max(4000).optional().nullable(),
});

const oppPatch = oppCreate.partial().extend({
  status: z.enum(OPPORTUNITY_STATUSES).optional(),
  outreachSubject: z.string().max(300).optional().nullable(),
  outreachDraft: z.string().max(20000).optional().nullable(),
});

const normDomain = (d: string) => d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");

function backlinkWhere(projectId: number, q: z.infer<typeof listQuery>) {
  const where = ["project_id = ?"];
  const params: unknown[] = [projectId];
  const status = q.status ?? "active";
  if (status !== "all") {
    where.push("status = ?");
    params.push(status);
  }
  if (q.dofollow) {
    where.push("is_dofollow = ?");
    params.push(q.dofollow === "true" ? 1 : 0);
  }
  if (q.domain) {
    where.push("source_domain = ?");
    params.push(normDomain(q.domain));
  }
  if (q.q) {
    where.push("(LOWER(source_url) LIKE ? OR LOWER(anchor) LIKE ? OR LOWER(target_url) LIKE ?)");
    const like = `%${q.q.toLowerCase()}%`;
    params.push(like, like, like);
  }
  return { w: where.join(" AND "), params };
}

const routes: RouteModule = async (app, { db }) => {
  app.get("/backlinks/policy", { preHandler: requireAuth }, async () => ({ ...LINK_POLICY, statuses: OPPORTUNITY_STATUSES, transitions: STATUS_TRANSITIONS }));

  // ---------------------------------------------------------------- monitor
  app.get("/projects/:id/backlinks/summary", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const configured = await isConfigured(db, projectId, "dataforseo");
    const [latest, previous] = await getSnapshots(db, projectId, 2);
    const counts = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM backlinks WHERE project_id = ? GROUP BY status", [projectId]);
    const byStatus: Record<string, number> = { active: 0, lost: 0, broken: 0 };
    for (const r of counts) byStatus[r.status] = Number(r.c);
    const opp = await db.all<{ status: string; c: number }>("SELECT status, COUNT(*) AS c FROM link_opportunities WHERE project_id = ? GROUP BY status", [projectId]);
    const pipeline: Record<string, number> = Object.fromEntries(OPPORTUNITY_STATUSES.map((s) => [s, 0]));
    for (const r of opp) pipeline[r.status] = Number(r.c);
    return {
      available: !!latest,
      configured,
      message: latest
        ? null
        : configured
          ? "No backlink data yet. Run a sync or wait for the weekly Monday 10:50 check."
          : "Connection pending: add DataForSEO credentials on the Integrations page to monitor backlinks.",
      latest: snapshotToDto(latest),
      previous: snapshotToDto(previous),
      growth: {
        backlinks: growth(latest?.total_backlinks, previous?.total_backlinks),
        referringDomains: growth(latest?.referring_domains, previous?.referring_domains),
      },
      stored: byStatus,
      pipeline,
      dataSource: await getDataSource(db, projectId, "backlinks"),
      note: "Backlink counts come from the DataForSEO index, a third-party estimate of the web's links; they are not a complete record.",
    };
  });

  app.get("/projects/:id/backlinks/history", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const days = Math.min(1095, Math.max(7, Number((request.query as Record<string, string>).days ?? 365)));
    const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const rows = await db.all<SnapshotRow>("SELECT * FROM backlink_snapshots WHERE project_id = ? AND check_date >= ? ORDER BY check_date ASC", [projectId, since]);
    return { points: rows.map((r) => { const d = snapshotToDto(r)!; return { ...d, anchors: undefined }; }) };
  });

  app.post("/projects/:id/backlinks/sync", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    await auditFromRequest(db, request, { projectId, action: "backlinks.sync", entity: "project", entityId: projectId });
    return syncBacklinks(db, project, (m) => request.log.debug(m));
  });

  app.get("/projects/:id/backlinks", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const q = parseWith(listQuery, request.query);
    const { page, pageSize } = paging(q);
    const { w, params } = backlinkWhere(projectId, q);
    const order = orderClause(q.sort, ["domain_rank", "first_seen", "last_seen", "source_domain", "anchor", "status"], "domain_rank DESC, id ASC");
    const res = await paginate<BacklinkRow>(db, `SELECT * FROM backlinks WHERE ${w}`, `SELECT COUNT(*) AS c FROM backlinks WHERE ${w}`, params, page, pageSize, order);
    return { ...res, items: res.items.map(backlinkToDto) };
  });

  app.get("/projects/:id/backlinks/export.csv", { preHandler: requireAuth }, async (request, reply) => {
    const projectId = idParam(request);
    const q = parseWith(listQuery, request.query);
    const { w, params } = backlinkWhere(projectId, q);
    const rows = await db.all<BacklinkRow>(`SELECT * FROM backlinks WHERE ${w} ORDER BY domain_rank DESC LIMIT 50000`, params);
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const header = ["source_url", "source_domain", "target_url", "anchor", "domain_rank", "dofollow", "first_seen", "last_seen", "status", "source"];
    const lines = rows.map((r) => [r.source_url, r.source_domain, r.target_url, r.anchor, r.domain_rank, r.is_dofollow ? "yes" : "no", r.first_seen, r.last_seen, r.status, r.source].map(esc).join(","));
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="backlinks-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send("﻿" + [header.join(","), ...lines].join("\r\n"));
  });

  app.get("/projects/:id/backlinks/referring-domains", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const status = q.status === "lost" ? "lost" : q.status === "all" ? null : "active";
    const where = status ? "project_id = ? AND status = ?" : "project_id = ?";
    const params: unknown[] = status ? [projectId, status] : [projectId];
    const res = await paginate<Record<string, unknown>>(
      db,
      `SELECT source_domain, COUNT(*) AS links, SUM(is_dofollow) AS dofollow, MAX(domain_rank) AS domain_rank, MIN(first_seen) AS first_seen, MAX(last_seen) AS last_seen FROM backlinks WHERE ${where} GROUP BY source_domain`,
      `SELECT COUNT(DISTINCT source_domain) AS c FROM backlinks WHERE ${where}`,
      params,
      page,
      pageSize,
      "ORDER BY MAX(domain_rank) DESC, COUNT(*) DESC",
    );
    return {
      ...res,
      items: res.items.map((r) => ({ domain: r.source_domain, links: Number(r.links), dofollowLinks: Number(r.dofollow ?? 0), domainRank: r.domain_rank, firstSeen: r.first_seen, lastSeen: r.last_seen })),
    };
  });

  app.get("/projects/:id/backlinks/anchors", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const brand = [...parseJson<string[]>(project.brand_terms, []), project.name, "premier payfast", "payfast", project.domain.replace(/^www\./, "").split(".")[0]];
    const keywords = (await db.all<{ keyword: string }>("SELECT keyword FROM keywords WHERE project_id = ? AND is_branded = 0", [projectId])).map((k) => k.keyword);
    const [latest] = await getSnapshots(db, projectId, 1);
    let source: "snapshot" | "stored_links" | "none" = "none";
    let items: Array<{ anchor: string; backlinks: number; referringDomains: number | null }> = [];
    const snap = snapshotToDto(latest);
    if (snap && snap.anchors.length) {
      source = "snapshot";
      items = snap.anchors.map((a) => ({ anchor: a.anchor, backlinks: a.backlinks, referringDomains: a.referring_domains }));
    } else {
      const rows = await db.all<{ anchor: string | null; c: number; d: number }>(
        "SELECT anchor, COUNT(*) AS c, COUNT(DISTINCT source_domain) AS d FROM backlinks WHERE project_id = ? AND status = 'active' GROUP BY anchor ORDER BY c DESC LIMIT 100",
        [projectId],
      );
      if (rows.length) source = "stored_links";
      items = rows.map((r) => ({ anchor: r.anchor ?? "", backlinks: Number(r.c), referringDomains: Number(r.d) }));
    }
    const classified = items.map((i) => ({ ...i, class: classifyAnchor(i.anchor, brand, keywords) }));
    const total = classified.reduce((a, b) => a + b.backlinks, 0);
    const distribution: Record<string, { backlinks: number; share: number | null }> = {};
    for (const c of classified) {
      distribution[c.class] ??= { backlinks: 0, share: null };
      distribution[c.class].backlinks += c.backlinks;
    }
    for (const k of Object.keys(distribution)) distribution[k].share = total ? Math.round((distribution[k].backlinks / total) * 1000) / 10 : null;
    return { available: items.length > 0, source, items: classified, distribution, note: "Classes are rule-based (brand terms, URLs, generic phrases, tracked keywords) applied to provider anchor data." };
  });

  app.get("/projects/:id/backlinks/signals", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const links = await db.all<SignalLink>("SELECT id, source_url, source_domain, anchor, domain_rank, is_dofollow, status FROM backlinks WHERE project_id = ? AND status != 'lost'", [projectId]);
    return {
      available: links.length > 0,
      linksReviewed: links.length,
      signals: backlinkSignals(links),
      note: "These are rule-based review flags from the stored link data, not a toxicity score. Do not disavow links without manual review; Google ignores most low-quality links automatically.",
    };
  });

  // ---------------------------------------------------------------- opportunities
  app.get("/projects/:id/backlinks/opportunities", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const q = request.query as Record<string, string | undefined>;
    const { page, pageSize } = paging(q);
    const where = ["o.project_id = ?"];
    const params: unknown[] = [projectId];
    if (q.status) {
      const list = q.status.split(",").filter((s) => (OPPORTUNITY_STATUSES as readonly string[]).includes(s));
      if (list.length) {
        where.push(`o.status IN (${list.map(() => "?").join(",")})`);
        params.push(...list);
      }
    }
    if (q.type) {
      where.push("o.type = ?");
      params.push(q.type);
    }
    if (q.q) {
      where.push("(LOWER(o.domain) LIKE ? OR LOWER(o.name) LIKE ?)");
      params.push(`%${q.q.toLowerCase()}%`, `%${q.q.toLowerCase()}%`);
    }
    const w = where.join(" AND ");
    const order = orderClause(q.sort, ["created_at", "updated_at", "domain", "status", "type"], "o.updated_at DESC").replace(/ORDER BY (?!o\.)/, "ORDER BY o.");
    const res = await paginate<OpportunityRow>(
      db,
      `SELECT o.*, u.name AS approver_name FROM link_opportunities o LEFT JOIN users u ON u.id = o.approved_by WHERE ${w}`,
      `SELECT COUNT(*) AS c FROM link_opportunities o WHERE ${w}`,
      params,
      page,
      pageSize,
      order,
    );
    return { ...res, items: res.items.map(opportunityToDto) };
  });

  app.post("/projects/:id/backlinks/opportunities", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const body = parseWith(oppCreate, request.body);
    const flagged = detectProhibitedTactic(body.name, body.rationale, body.notes, body.domain);
    if (flagged) throw new AppError(422, "prohibited_tactic", `${flagged.label} are not permitted. Only legitimate, relevant opportunities can be tracked.`, flagged);
    const domain = normDomain(body.domain);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw badRequest("Enter a valid domain, e.g. example.com");
    const dup = await db.get<{ id: number }>("SELECT id FROM link_opportunities WHERE project_id = ? AND domain = ? AND type = ? AND status NOT IN ('won','lost')", [projectId, domain, body.type]);
    if (dup) throw new AppError(409, "conflict", "An open opportunity for this domain and type already exists.", { id: dup.id });
    const now = nowIso();
    const id = await insert(db, "link_opportunities", {
      project_id: projectId,
      domain,
      name: body.name ?? null,
      url: body.url ?? null,
      type: body.type,
      rationale: body.rationale ?? null,
      contact_hint: body.contactHint ?? null,
      target_page: body.targetPage ?? null,
      notes: body.notes ?? null,
      status: "identified",
      source: "manual",
      metrics: "{}",
      created_by: request.user?.id ?? null,
      created_at: now,
      updated_at: now,
    });
    await auditFromRequest(db, request, { projectId, action: "link_opportunity.create", entity: "link_opportunity", entityId: id, details: { domain, type: body.type } });
    reply.code(201);
    return opportunityToDto(await loadOpportunity(db, projectId, id));
  });

  app.post("/projects/:id/backlinks/opportunities/suggest", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const project = await loadProject(db, projectId);
    const limit = Math.min(100, Math.max(5, Number((request.body as Record<string, unknown> | undefined)?.limit ?? 30)));
    const res = await suggestIntersectionOpportunities(db, project, request.user?.id ?? null, limit);
    await auditFromRequest(db, request, { projectId, action: "link_opportunity.suggest", entity: "project", entityId: projectId, details: res });
    return res;
  });

  app.get("/projects/:id/backlinks/opportunities/:oppId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    return opportunityToDto(await loadOpportunity(db, projectId, idParam(request, "oppId")));
  });

  app.patch("/projects/:id/backlinks/opportunities/:oppId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const oppId = idParam(request, "oppId");
    const opp = await loadOpportunity(db, projectId, oppId);
    const body = parseWith(oppPatch, request.body);
    const flagged = detectProhibitedTactic(body.name, body.rationale, body.notes, body.outreachSubject, body.outreachDraft);
    if (flagged) throw new AppError(422, "prohibited_tactic", `${flagged.label} are not permitted.`, flagged);
    const patch: Record<string, unknown> = {};
    if (body.domain !== undefined) patch.domain = normDomain(body.domain);
    if (body.name !== undefined) patch.name = body.name;
    if (body.url !== undefined) patch.url = body.url;
    if (body.type !== undefined) patch.type = body.type;
    if (body.rationale !== undefined) patch.rationale = body.rationale;
    if (body.contactHint !== undefined) patch.contact_hint = body.contactHint;
    if (body.targetPage !== undefined) patch.target_page = body.targetPage;
    if (body.notes !== undefined) patch.notes = body.notes;
    const draftEdited = (body.outreachDraft !== undefined && body.outreachDraft !== opp.outreach_draft) || (body.outreachSubject !== undefined && body.outreachSubject !== opp.outreach_subject);
    if (body.outreachDraft !== undefined) patch.outreach_draft = body.outreachDraft;
    if (body.outreachSubject !== undefined) patch.outreach_subject = body.outreachSubject;
    let status = opp.status;
    if (draftEdited) {
      // Any edit to an approved draft needs re-approval.
      if (opp.status === "contacted" || opp.status === "won") throw badRequest("The draft cannot be edited after outreach was sent.");
      status = body.outreachDraft ? "drafted" : opp.status === "approved" ? "drafted" : opp.status;
      patch.draft_provider = "edited";
      patch.approved_by = null;
      patch.approved_at = null;
    }
    if (body.status && body.status !== status) {
      if (body.status === "approved") throw badRequest("Use the approve action; approval requires a manager or admin.");
      if (!canTransition(status, body.status)) throw badRequest(`Cannot move an opportunity from '${status}' to '${body.status}'.`, { allowed: STATUS_TRANSITIONS[status as keyof typeof STATUS_TRANSITIONS] });
      if (body.status === "drafted" && !(patch.outreach_draft ?? opp.outreach_draft)) throw badRequest("Add or generate an outreach draft first.");
      status = body.status;
      if (status === "contacted") patch.contacted_at = nowIso();
      if (status === "won" || status === "lost") patch.closed_at = nowIso();
      if (status === "identified") {
        patch.approved_by = null;
        patch.approved_at = null;
        patch.closed_at = null;
      }
    }
    patch.status = status;
    patch.updated_at = nowIso();
    await update(db, "link_opportunities", patch, "id = ?", [oppId]);
    await auditFromRequest(db, request, { projectId, action: "link_opportunity.update", entity: "link_opportunity", entityId: oppId, details: { fields: Object.keys(body), status } });
    return opportunityToDto(await loadOpportunity(db, projectId, oppId));
  });

  app.post("/projects/:id/backlinks/opportunities/:oppId/draft", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const oppId = idParam(request, "oppId");
    const project = await loadProject(db, projectId);
    const opp = await loadOpportunity(db, projectId, oppId);
    if (["contacted", "won"].includes(opp.status)) throw badRequest("Outreach was already sent for this opportunity.");
    const body = parseWith(z.object({ useAi: z.boolean().optional(), instructions: z.string().max(1000).optional() }), request.body ?? {});
    const draft = await draftOutreach(db, project, opp, body);
    await saveDraft(db, oppId, draft);
    await auditFromRequest(db, request, { projectId, action: "link_opportunity.draft", entity: "link_opportunity", entityId: oppId, details: { provider: draft.provider } });
    return { ...opportunityToDto(await loadOpportunity(db, projectId, oppId)), notice: "Draft saved. A manager or admin must approve it before use. The platform never sends outreach emails." };
  });

  app.post("/projects/:id/backlinks/opportunities/:oppId/approve", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const oppId = idParam(request, "oppId");
    const opp = await loadOpportunity(db, projectId, oppId);
    if (opp.status !== "drafted" || !opp.outreach_draft) throw badRequest("Only drafted opportunities with an outreach draft can be approved.");
    const flagged = detectProhibitedTactic(opp.outreach_subject, opp.outreach_draft);
    if (flagged) throw new AppError(422, "prohibited_tactic", `${flagged.label} are not permitted.`, flagged);
    await update(db, "link_opportunities", { status: "approved", approved_by: request.user?.id ?? null, approved_at: nowIso(), updated_at: nowIso() }, "id = ?", [oppId]);
    await auditFromRequest(db, request, { projectId, action: "link_opportunity.approve", entity: "link_opportunity", entityId: oppId });
    return opportunityToDto(await loadOpportunity(db, projectId, oppId));
  });

  app.post("/projects/:id/backlinks/opportunities/:oppId/reject", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const oppId = idParam(request, "oppId");
    const opp = await loadOpportunity(db, projectId, oppId);
    if (!["drafted", "approved"].includes(opp.status)) throw badRequest("Only drafted or approved opportunities can be sent back.");
    const reason = parseWith(z.object({ reason: z.string().max(1000).optional() }), request.body ?? {}).reason;
    const notes = reason ? `${opp.notes ? opp.notes + "\n" : ""}[Draft returned ${nowIso().slice(0, 10)}] ${reason}` : opp.notes;
    await update(db, "link_opportunities", { status: "identified", approved_by: null, approved_at: null, notes, updated_at: nowIso() }, "id = ?", [oppId]);
    await auditFromRequest(db, request, { projectId, action: "link_opportunity.reject", entity: "link_opportunity", entityId: oppId, details: { reason } });
    return opportunityToDto(await loadOpportunity(db, projectId, oppId));
  });

  app.delete("/projects/:id/backlinks/opportunities/:oppId", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const oppId = idParam(request, "oppId");
    await loadOpportunity(db, projectId, oppId);
    await db.run("DELETE FROM link_opportunities WHERE id = ? AND project_id = ?", [oppId, projectId]);
    await auditFromRequest(db, request, { projectId, action: "link_opportunity.delete", entity: "link_opportunity", entityId: oppId });
    return { ok: true };
  });

  app.get("/projects/:id/backlinks/opportunities.csv", { preHandler: requireAuth }, async (request, reply) => {
    const projectId = idParam(request);
    const rows = await db.all<OpportunityRow>("SELECT * FROM link_opportunities WHERE project_id = ? ORDER BY updated_at DESC", [projectId]);
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const header = ["domain", "name", "type", "status", "rationale", "target_page", "approved_at", "contacted_at", "source", "created_at"];
    const lines = rows.map((r) => [r.domain, r.name, r.type, r.status, r.rationale, r.target_page, r.approved_at, r.contacted_at, r.source, r.created_at].map(esc).join(","));
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="link-opportunities-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send("﻿" + [header.join(","), ...lines].join("\r\n"));
  });
};

export default routes;
