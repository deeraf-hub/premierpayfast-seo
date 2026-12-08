import { z } from "zod";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth, requireManager, requireWriter } from "../../core/auth.js";
import { AppError, conflict, notFound } from "../../core/errors.js";
import { getDataSource } from "../../core/datasources.js";
import { dateRangeSchema, idParam, loadProject, parseWith, type ProjectRow } from "../../core/request.js";
import { dateInTz, insert, nowIso, update } from "../../db/helpers.js";
import type { Db } from "../../db/index.js";
import { requireIntegration } from "../../integrations/store.js";
import { listKeyEvents } from "../../integrations/ga4.js";
import { previousPeriod, reportingRange, round, toCsv } from "../gsc/analysis.js";
import {
  coverage,
  eventTotals,
  ga4Status,
  ga4SyncState,
  groupedAll,
  groupedPage,
  latestDate,
  listMappings,
  summary,
  syncGa4,
  timeseries,
  type GroupedGa4Query,
} from "./service.js";

const listQuery = dateRangeSchema.extend({
  q: z.string().max(200).optional(),
  sort: z.string().max(40).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(500).optional(),
});

const OBJECTIVES = ["merchant_lead", "engagement", "developer_interest", "support", "other"] as const;
const mappingCreate = z.object({
  eventName: z.string().min(1).max(40).regex(/^[A-Za-z][A-Za-z0-9_]*$/, "GA4 event names use letters, digits and underscores"),
  businessObjective: z.enum(OBJECTIVES),
  label: z.string().min(1).max(200),
  isPrimary: z.boolean().optional(),
});
const mappingPatch = mappingCreate.partial().omit({ eventName: true });

const UNITS = {
  sessions: "count (organic search unless stated)",
  activeUsers: "sum of daily active users (not de-duplicated across days)",
  engagementRate: "ratio (0-1)",
  avgEngagementTime: "seconds per active user",
  keyEvents: "count",
  merchantLeads: "count of mapped primary lead events",
};

async function context(db: Db, projectId: number) {
  const project = await loadProject(db, projectId);
  const latest = await latestDate(db, projectId, "date");
  const ds = await getDataSource(db, projectId, "ga4");
  const today = dateInTz(new Date(), project.timezone || "Asia/Karachi");
  return { project, latest, ds, today };
}

function unavailable(project: ProjectRow, ds: Awaited<ReturnType<typeof getDataSource>>) {
  return {
    available: false,
    reason: ds.lastError ? `No GA4 data stored. Last sync error: ${ds.lastError}` : "No GA4 data yet. Connect Google Analytics 4 on the Integrations page and run a sync.",
    projectId: project.id,
    freshness: { lastSyncAt: ds.lastSyncAt, source: ds.source, lastError: ds.lastError },
  };
}

function freshness(ds: Awaited<ReturnType<typeof getDataSource>>, latest: string | null) {
  return { lastSyncAt: ds.lastSyncAt, latestDataDate: latest, source: ds.source, lastError: ds.lastError, note: "GA4 data for the last 24-48 hours may still change." };
}

function mappingDto(m: Record<string, unknown>) {
  return { id: Number(m.id), eventName: String(m.event_name), businessObjective: String(m.business_objective), label: String(m.label), isPrimary: Number(m.is_primary) === 1, createdAt: m.created_at };
}

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/ga4/status", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    return ga4Status(db, projectId);
  });

  app.get("/projects/:id/ga4/summary", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const { project, latest, ds, today } = await context(db, projectId);
    if (!latest) return unavailable(project, ds);
    const range = reportingRange(parseWith(dateRangeSchema, request.query ?? {}), latest, today);
    const s = await summary(db, projectId, range.startDate, range.endDate);
    return {
      available: !!s.current,
      reason: s.current ? null : "No GA4 data stored for the selected period.",
      ...s,
      deltaUnits: { sessions: "%", activeUsers: "%", engagedSessions: "%", engagementRatePts: "percentage points", keyEvents: "%", merchantLeads: "%" },
      units: UNITS,
      metricLabels: { sessions: "Organic sessions", activeUsers: "Users", engagementRate: "Engagement rate", avgEngagementTime: "Avg. engagement time", keyEvents: "Key events", merchantLeads: "Merchant leads" },
      scope: "Organic Search sessions (sessionDefaultChannelGroup = Organic Search)",
      coverage: await coverage(db, projectId, "date"),
      freshness: freshness(ds, latest),
    };
  });

  app.get("/projects/:id/ga4/timeseries", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const { project, latest, ds, today } = await context(db, projectId);
    if (!latest) return unavailable(project, ds);
    const q = parseWith(dateRangeSchema.extend({ compare: z.enum(["true", "false"]).optional() }), request.query ?? {});
    const range = reportingRange(q, latest, today, 90);
    const points = await timeseries(db, projectId, range.startDate, range.endDate);
    let previous: typeof points | null = null;
    if (q.compare === "true") {
      const p = previousPeriod(range.startDate, range.endDate);
      previous = await timeseries(db, projectId, p.startDate, p.endDate);
    }
    return { available: points.length > 0, period: range, points, previous, units: UNITS, scope: "Organic Search", freshness: freshness(ds, latest) };
  });

  async function list(request: FastifyRequest, dimensionType: GroupedGa4Query["dimensionType"], scope: string) {
    const projectId = idParam(request);
    const { project, latest, ds, today } = await context(db, projectId);
    if (!latest) return unavailable(project, ds);
    const q = parseWith(listQuery, request.query ?? {});
    const range = reportingRange(q, latest, today);
    const res = await groupedPage(db, projectId, { dimensionType, startDate: range.startDate, endDate: range.endDate, search: q.q, sort: q.sort, page: q.page, pageSize: q.pageSize });
    let items = res.items;
    if (dimensionType !== "landing_page") {
      const all = await groupedAll(db, projectId, { dimensionType, startDate: range.startDate, endDate: range.endDate });
      const total = all.reduce((s, r) => s + r.sessions, 0);
      items = items.map((i) => ({ ...i, share: total ? round(i.sessions / total, 4) : null }));
    }
    const cov = await coverage(db, projectId, dimensionType);
    return {
      available: true,
      dimension: dimensionType,
      scope,
      ...res,
      items,
      coverage: cov,
      coverageNote: cov.startDate && cov.startDate > range.startDate ? `Breakdown data starts ${cov.startDate}; earlier days are not stored.` : null,
      units: UNITS,
      freshness: freshness(ds, latest),
    };
  }

  app.get("/projects/:id/ga4/landing-pages", { preHandler: requireAuth }, (request) => list(request, "landing_page", "Organic Search"));
  app.get("/projects/:id/ga4/channels", { preHandler: requireAuth }, (request) => list(request, "channel", "All channels (for context)"));
  app.get("/projects/:id/ga4/devices", { preHandler: requireAuth }, (request) => list(request, "device", "Organic Search"));

  app.get("/projects/:id/ga4/events", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const { project, latest, ds, today } = await context(db, projectId);
    const mappings = (await listMappings(db, projectId)).map((m) => mappingDto(m as unknown as Record<string, unknown>));
    if (!latest) return { ...unavailable(project, ds), mappings };
    const range = reportingRange(parseWith(dateRangeSchema, request.query ?? {}), latest, today);
    const prev = previousPeriod(range.startDate, range.endDate);
    const curr = await eventTotals(db, projectId, range.startDate, range.endDate);
    const before = new Map((await eventTotals(db, projectId, prev.startDate, prev.endDate)).map((e) => [e.event, e]));
    const byName = new Map(mappings.map((m) => [m.eventName, m]));
    const items = curr
      .map((e) => ({ ...e, previousEventCount: before.get(e.event)?.eventCount ?? null, mapping: byName.get(e.event) ?? null, isKeyEvent: e.keyEvents > 0 }))
      .sort((a, b) => b.eventCount - a.eventCount);
    const seen = new Set(curr.map((e) => e.event));
    return {
      available: true,
      scope: "Organic Search",
      period: range,
      previousPeriod: prev,
      items,
      mappedButNotSeen: mappings.filter((m) => !seen.has(m.eventName)),
      mappings,
      freshness: freshness(ds, latest),
    };
  });

  // ---------------------------------------------------------------- event mappings
  app.get("/projects/:id/ga4/event-mappings", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    return { items: (await listMappings(db, projectId)).map((m) => mappingDto(m as unknown as Record<string, unknown>)), objectives: OBJECTIVES };
  });

  app.post("/projects/:id/ga4/event-mappings", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const body = parseWith(mappingCreate, request.body ?? {});
    const exists = await db.get("SELECT id FROM ga4_event_mappings WHERE project_id = ? AND event_name = ?", [projectId, body.eventName]);
    if (exists) throw conflict(`A mapping for "${body.eventName}" already exists`);
    const id = await insert(db, "ga4_event_mappings", { project_id: projectId, event_name: body.eventName, business_objective: body.businessObjective, label: body.label, is_primary: body.isPrimary ? 1 : 0, created_at: nowIso() });
    await auditFromRequest(db, request, { action: "ga4.event_mapping_created", entity: "ga4_event_mapping", entityId: id, projectId, details: body });
    return reply.status(201).send(mappingDto((await db.get<Record<string, unknown>>("SELECT * FROM ga4_event_mappings WHERE id = ?", [id]))!));
  });

  app.patch("/projects/:id/ga4/event-mappings/:mappingId", { preHandler: requireWriter }, async (request) => {
    const projectId = idParam(request);
    const mappingId = idParam(request, "mappingId");
    const body = parseWith(mappingPatch, request.body ?? {});
    const row = await db.get("SELECT id FROM ga4_event_mappings WHERE id = ? AND project_id = ?", [mappingId, projectId]);
    if (!row) throw notFound("Event mapping");
    const data: Record<string, unknown> = {};
    if (body.businessObjective) data.business_objective = body.businessObjective;
    if (body.label) data.label = body.label;
    if (body.isPrimary !== undefined) data.is_primary = body.isPrimary ? 1 : 0;
    await update(db, "ga4_event_mappings", data, "id = ?", [mappingId]);
    await auditFromRequest(db, request, { action: "ga4.event_mapping_updated", entity: "ga4_event_mapping", entityId: mappingId, projectId, details: body });
    return mappingDto((await db.get<Record<string, unknown>>("SELECT * FROM ga4_event_mappings WHERE id = ?", [mappingId]))!);
  });

  app.delete("/projects/:id/ga4/event-mappings/:mappingId", { preHandler: requireManager }, async (request) => {
    const projectId = idParam(request);
    const mappingId = idParam(request, "mappingId");
    const row = await db.get<Record<string, unknown>>("SELECT * FROM ga4_event_mappings WHERE id = ? AND project_id = ?", [mappingId, projectId]);
    if (!row) throw notFound("Event mapping");
    await db.run("DELETE FROM ga4_event_mappings WHERE id = ?", [mappingId]);
    await auditFromRequest(db, request, { action: "ga4.event_mapping_deleted", entity: "ga4_event_mapping", entityId: mappingId, projectId, details: { eventName: row.event_name } });
    return { ok: true };
  });

  /** Live list of events that produced key events in the property (last 90 days). */
  app.get("/projects/:id/ga4/property-key-events", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const cfg = await requireIntegration(db, projectId, "ga4");
    const names = await listKeyEvents(db, projectId, cfg);
    const mapped = new Set((await listMappings(db, projectId)).map((m) => m.event_name));
    return { source: "live", window: "last 90 days", items: names.map((n) => ({ eventName: n, mapped: mapped.has(n) })) };
  });

  // ---------------------------------------------------------------- sync
  app.post("/projects/:id/ga4/sync", { preHandler: requireWriter }, async (request, reply) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const body = parseWith(z.object({ days: z.number().int().min(1).max(395).optional(), full: z.boolean().optional() }), request.body ?? {});
    const wait = (request.query as Record<string, string | undefined>).wait === "true";
    await requireIntegration(db, projectId, "ga4");
    if (ga4SyncState(projectId).running) throw new AppError(409, "sync_running", "A GA4 sync is already running for this project.");
    await auditFromRequest(db, request, { action: "ga4.sync_started", entity: "ga4", projectId, details: { ...body, wait } });
    const opts = { ...body, trigger: `user:${request.user?.id ?? 0}`, log: (m: string) => app.log.info({ projectId, module: "ga4" }, m) };
    if (wait) return { status: "completed", stats: await syncGa4(db, projectId, opts) };
    void syncGa4(db, projectId, opts).catch((err) => app.log.warn({ projectId, err: (err as Error).message }, "GA4 sync failed"));
    return reply.status(202).send({ status: "started", state: ga4SyncState(projectId) });
  });

  app.get("/projects/:id/ga4/sync", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    return { ...ga4SyncState(projectId), dataSource: await getDataSource(db, projectId, "ga4") };
  });

  app.get("/projects/:id/ga4/landing-pages/export.csv", { preHandler: requireAuth }, async (request, reply: FastifyReply) => {
    const projectId = idParam(request);
    const { latest, today } = await context(db, projectId);
    const header = ["landing_page", "sessions", "active_users", "engaged_sessions", "engagement_rate", "avg_engagement_time_s", "key_events", "start_date", "end_date", "scope", "source"];
    let rows: Array<Record<string, unknown>> = [];
    if (latest) {
      const q = parseWith(listQuery, request.query ?? {});
      const range = reportingRange(q, latest, today);
      rows = (await groupedAll(db, projectId, { dimensionType: "landing_page", startDate: range.startDate, endDate: range.endDate, search: q.q })).map((r) => ({
        landing_page: r.key, sessions: r.sessions, active_users: r.activeUsers, engaged_sessions: r.engagedSessions, engagement_rate: r.engagementRate, avg_engagement_time_s: r.avgEngagementTime, key_events: r.keyEvents,
        start_date: range.startDate, end_date: range.endDate, scope: "Organic Search", source: "Google Analytics 4",
      }));
    }
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", `attachment; filename="ga4-landing-pages-${new Date().toISOString().slice(0, 10)}.csv"`);
    return reply.send(toCsv(header, rows));
  });
};

export default routes;
