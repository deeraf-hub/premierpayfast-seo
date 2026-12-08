import type { FastifyRequest } from "fastify";
import type { Db } from "../db/index.js";
import { insert, nowIso, toJson } from "../db/helpers.js";

export interface AuditEntry {
  userId?: number | null;
  projectId?: number | null;
  action: string;
  entity?: string;
  entityId?: string | number;
  details?: unknown;
  ip?: string;
}

export async function auditLog(db: Db, entry: AuditEntry): Promise<void> {
  await insert(db, "audit_logs", {
    user_id: entry.userId ?? null,
    project_id: entry.projectId ?? null,
    action: entry.action,
    entity: entry.entity ?? null,
    entity_id: entry.entityId !== undefined ? String(entry.entityId) : null,
    details: entry.details !== undefined ? toJson(entry.details) : null,
    ip: entry.ip ?? null,
    created_at: nowIso(),
  });
}

export function auditFromRequest(
  db: Db,
  request: FastifyRequest,
  entry: Omit<AuditEntry, "userId" | "ip">,
): Promise<void> {
  return auditLog(db, { ...entry, userId: request.user?.id ?? null, ip: request.ip });
}
