import { google } from "googleapis";
import type { Db } from "../db/index.js";
import { retry } from "../core/http.js";
import { recordUsage } from "../core/usage.js";
import { buildGoogleAuth } from "./google.js";
import type { IntegrationConfig } from "./store.js";

const SCOPES = ["https://www.googleapis.com/auth/analytics.readonly"];

export interface Ga4ReportOptions {
  startDate: string;
  endDate: string;
  dimensions: string[];
  metrics: string[];
  limit?: number;
  dimensionFilter?: unknown;
  orderBys?: unknown[];
}

export interface Ga4Row {
  dimensions: string[];
  metrics: number[];
}

async function client(db: Db, projectId: number, cfg: IntegrationConfig) {
  const auth = await buildGoogleAuth(db, projectId, cfg, SCOPES);
  return google.analyticsdata({ version: "v1beta", auth: auth as never });
}

export function propertyPath(cfg: IntegrationConfig): string {
  const id = String(cfg.property_id).replace(/^properties\//, "");
  return `properties/${id}`;
}

export async function runReport(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  opts: Ga4ReportOptions,
): Promise<Ga4Row[]> {
  const ad = await client(db, projectId, cfg);
  const limit = opts.limit ?? 10000;
  const rows: Ga4Row[] = [];
  let offset = 0;
  while (true) {
    const res = await retry(() =>
      ad.properties.runReport({
        property: propertyPath(cfg),
        requestBody: {
          dateRanges: [{ startDate: opts.startDate, endDate: opts.endDate }],
          dimensions: opts.dimensions.map((name) => ({ name })),
          metrics: opts.metrics.map((name) => ({ name })),
          limit: String(Math.min(limit, 100000)),
          offset: String(offset),
          dimensionFilter: (opts.dimensionFilter as never) ?? undefined,
          orderBys: (opts.orderBys as never) ?? undefined,
          keepEmptyRows: false,
        },
      }),
    );
    await recordUsage(db, projectId, "ga4", 1);
    const batch = (res.data.rows ?? []).map((r) => ({
      dimensions: (r.dimensionValues ?? []).map((d) => d.value ?? ""),
      metrics: (r.metricValues ?? []).map((m) => Number(m.value ?? 0)),
    }));
    rows.push(...batch);
    const total = Number(res.data.rowCount ?? 0);
    offset += batch.length;
    if (batch.length === 0 || offset >= total || offset >= limit) break;
  }
  return rows;
}

/** Lists event names that produced key events in the last 90 days. */
export async function listKeyEvents(db: Db, projectId: number, cfg: IntegrationConfig): Promise<string[]> {
  const rows = await runReport(db, projectId, cfg, {
    startDate: "90daysAgo",
    endDate: "today",
    dimensions: ["eventName"],
    metrics: ["keyEvents"],
    limit: 200,
  });
  return rows.filter((r) => r.metrics[0] > 0).map((r) => r.dimensions[0]);
}

export async function testGa4(db: Db, projectId: number, cfg: IntegrationConfig) {
  const rows = await runReport(db, projectId, cfg, {
    startDate: "7daysAgo",
    endDate: "today",
    dimensions: [],
    metrics: ["sessions", "activeUsers"],
    limit: 1,
  });
  const sessions = rows[0]?.metrics[0] ?? 0;
  return { ok: true, message: `Connected to ${propertyPath(cfg)}. Sessions in last 7 days: ${sessions}.` };
}
