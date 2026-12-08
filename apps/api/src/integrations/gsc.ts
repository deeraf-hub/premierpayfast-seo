import { google } from "googleapis";
import type { Db } from "../db/index.js";
import { retry } from "../core/http.js";
import { recordUsage } from "../core/usage.js";
import { buildGoogleAuth } from "./google.js";
import type { IntegrationConfig } from "./store.js";

const SCOPES = ["https://www.googleapis.com/auth/webmasters.readonly"];

export type GscDimension = "date" | "query" | "page" | "country" | "device" | "searchAppearance";

export interface GscRow {
  keys: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface GscQueryOptions {
  startDate: string;
  endDate: string;
  dimensions: GscDimension[];
  rowLimit?: number;
  maxRows?: number;
  type?: "web" | "image" | "video" | "news" | "discover" | "googleNews";
  dimensionFilterGroups?: unknown[];
  dataState?: "all" | "final";
}

async function client(db: Db, projectId: number, cfg: IntegrationConfig) {
  const auth = await buildGoogleAuth(db, projectId, cfg, SCOPES);
  return google.searchconsole({ version: "v1", auth: auth as never });
}

export async function listSites(db: Db, projectId: number, cfg: IntegrationConfig) {
  const sc = await client(db, projectId, cfg);
  const res = await retry(() => sc.sites.list());
  await recordUsage(db, projectId, "gsc", 1);
  return res.data.siteEntry ?? [];
}

/** Runs a Search Analytics query, paging through results up to maxRows. */
export async function querySearchAnalytics(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  opts: GscQueryOptions,
): Promise<GscRow[]> {
  const sc = await client(db, projectId, cfg);
  const siteUrl = String(cfg.site_url);
  const pageSize = Math.min(opts.rowLimit ?? 25000, 25000);
  const maxRows = opts.maxRows ?? pageSize;
  const rows: GscRow[] = [];
  let startRow = 0;
  while (rows.length < maxRows) {
    const res = await retry(() =>
      sc.searchanalytics.query({
        siteUrl,
        requestBody: {
          startDate: opts.startDate,
          endDate: opts.endDate,
          dimensions: opts.dimensions,
          rowLimit: pageSize,
          startRow,
          type: opts.type ?? "web",
          dataState: opts.dataState ?? "final",
          dimensionFilterGroups: (opts.dimensionFilterGroups as never) ?? undefined,
        },
      }),
    );
    await recordUsage(db, projectId, "gsc", 1);
    const batch = (res.data.rows ?? []).map((r) => ({
      keys: r.keys ?? [],
      clicks: r.clicks ?? 0,
      impressions: r.impressions ?? 0,
      ctr: r.ctr ?? 0,
      position: r.position ?? 0,
    }));
    rows.push(...batch);
    if (batch.length < pageSize) break;
    startRow += pageSize;
  }
  return rows.slice(0, maxRows);
}

export async function listSitemaps(db: Db, projectId: number, cfg: IntegrationConfig) {
  const sc = await client(db, projectId, cfg);
  const res = await retry(() => sc.sitemaps.list({ siteUrl: String(cfg.site_url) }));
  await recordUsage(db, projectId, "gsc", 1);
  return res.data.sitemap ?? [];
}

export async function inspectUrl(db: Db, projectId: number, cfg: IntegrationConfig, url: string) {
  const sc = await client(db, projectId, cfg);
  const res = await retry(() =>
    sc.urlInspection.index.inspect({
      requestBody: { inspectionUrl: url, siteUrl: String(cfg.site_url), languageCode: "en-US" },
    }),
  );
  await recordUsage(db, projectId, "gsc", 1);
  return res.data.inspectionResult ?? null;
}

export async function testGsc(db: Db, projectId: number, cfg: IntegrationConfig) {
  const sites = await listSites(db, projectId, cfg);
  const wanted = String(cfg.site_url);
  const match = sites.find((s) => s.siteUrl === wanted);
  if (!match) {
    return {
      ok: false,
      message: `Connected, but property "${wanted}" is not accessible. Available: ${
        sites.map((s) => s.siteUrl).join(", ") || "none"
      }`,
      details: sites,
    };
  }
  return { ok: true, message: `Connected. Permission level: ${match.permissionLevel ?? "unknown"}`, details: sites };
}
