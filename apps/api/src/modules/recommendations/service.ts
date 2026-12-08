import type { Db } from "../../db/index.js";
import { nowIso, toJson, upsert } from "../../db/helpers.js";

export interface RecommendationInput {
  source: string;
  module: string;
  title: string;
  detail: string | null;
  evidence?: Record<string, unknown>;
  priority: "critical" | "high" | "medium" | "low";
  expectedImpact?: string | null;
  confidence?: "verified" | "estimated" | "hypothesis";
  fingerprint: string;
}

/** Insert or refresh a recommendation. Ignored/resolved ones keep their status. */
export async function upsertRecommendation(db: Db, projectId: number, rec: RecommendationInput): Promise<void> {
  const now = nowIso();
  const existing = await db.get<{ id: number; status: string }>("SELECT id, status FROM recommendations WHERE project_id = ? AND fingerprint = ?", [projectId, rec.fingerprint]);
  if (existing) {
    await db.run(
      "UPDATE recommendations SET title = ?, detail = ?, evidence = ?, priority = ?, expected_impact = ?, confidence = ?, status = CASE WHEN status = 'resolved' THEN 'open' ELSE status END, updated_at = ? WHERE id = ?",
      [rec.title, rec.detail, toJson(rec.evidence ?? {}), rec.priority, rec.expectedImpact ?? null, rec.confidence ?? "verified", now, existing.id],
    );
    return;
  }
  await upsert(
    db,
    "recommendations",
    {
      project_id: projectId,
      source: rec.source,
      module: rec.module,
      title: rec.title,
      detail: rec.detail,
      evidence: toJson(rec.evidence ?? {}),
      priority: rec.priority,
      expected_impact: rec.expectedImpact ?? null,
      confidence: rec.confidence ?? "verified",
      status: "open",
      fingerprint: rec.fingerprint,
      created_at: now,
      updated_at: now,
    },
    ["project_id", "fingerprint"],
  );
}

/** Marks open recommendations from `source` that were not refreshed as resolved. */
export async function resolveMissingRecommendations(db: Db, projectId: number, source: string, keepFingerprints: string[]): Promise<number> {
  const now = nowIso();
  const rows = await db.all<{ id: number; fingerprint: string }>("SELECT id, fingerprint FROM recommendations WHERE project_id = ? AND source = ? AND status = 'open'", [projectId, source]);
  const keep = new Set(keepFingerprints);
  let n = 0;
  for (const r of rows) {
    if (keep.has(r.fingerprint)) continue;
    await db.run("UPDATE recommendations SET status = 'resolved', updated_at = ? WHERE id = ?", [now, r.id]);
    n++;
  }
  return n;
}
