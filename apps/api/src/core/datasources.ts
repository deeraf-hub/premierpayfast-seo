import type { Db } from "../db/index.js";
import { nowIso, parseJson, toJson, upsert } from "../db/helpers.js";

export type SourceKind = "live" | "demo" | "none" | "partial";

export interface DataSourceState {
  module: string;
  source: SourceKind;
  lastSyncAt: string | null;
  lastError: string | null;
  meta: Record<string, unknown>;
}

/** Record the freshness and origin of a module's data (shown as badges in the UI). */
export async function setDataSource(
  db: Db,
  projectId: number,
  module: string,
  source: SourceKind,
  meta: Record<string, unknown> = {},
  error: string | null = null,
): Promise<void> {
  await upsert(
    db,
    "data_sources",
    {
      project_id: projectId,
      module,
      source,
      last_sync_at: error ? undefined : nowIso(),
      last_error: error,
      meta: toJson(meta),
    },
    ["project_id", "module"],
    error ? ["source", "last_error", "meta"] : ["source", "last_sync_at", "last_error", "meta"],
  );
}

export async function getDataSource(db: Db, projectId: number, module: string): Promise<DataSourceState> {
  const row = await db.get<{ source: string; last_sync_at: string | null; last_error: string | null; meta: string }>(
    "SELECT source, last_sync_at, last_error, meta FROM data_sources WHERE project_id = ? AND module = ?",
    [projectId, module],
  );
  return {
    module,
    source: (row?.source as SourceKind) ?? "none",
    lastSyncAt: row?.last_sync_at ?? null,
    lastError: row?.last_error ?? null,
    meta: parseJson<Record<string, unknown>>(row?.meta, {}),
  };
}

export async function listDataSources(db: Db, projectId: number): Promise<DataSourceState[]> {
  const rows = await db.all<{ module: string; source: string; last_sync_at: string | null; last_error: string | null; meta: string }>(
    "SELECT module, source, last_sync_at, last_error, meta FROM data_sources WHERE project_id = ? ORDER BY module",
    [projectId],
  );
  return rows.map((r) => ({
    module: r.module,
    source: r.source as SourceKind,
    lastSyncAt: r.last_sync_at,
    lastError: r.last_error,
    meta: parseJson<Record<string, unknown>>(r.meta, {}),
  }));
}
