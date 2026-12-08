import type { FastifyRequest } from "fastify";
import { z, type ZodTypeAny } from "zod";
import type { Db } from "../db/index.js";
import { clampInt, parseJson } from "../db/helpers.js";
import { badRequest, notFound } from "./errors.js";

export interface ProjectRow {
  id: number;
  name: string;
  domain: string;
  base_url: string;
  timezone: string;
  brand_terms: string;
  settings: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface ProjectDto {
  id: number;
  name: string;
  domain: string;
  baseUrl: string;
  timezone: string;
  brandTerms: string[];
  settings: Record<string, unknown>;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export function toProjectDto(row: ProjectRow): ProjectDto {
  return {
    id: row.id,
    name: row.name,
    domain: row.domain,
    baseUrl: row.base_url,
    timezone: row.timezone,
    brandTerms: parseJson<string[]>(row.brand_terms, []),
    settings: parseJson<Record<string, unknown>>(row.settings, {}),
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Validates `data` against a zod schema, converting failures to a 400 AppError. */
export function parseWith<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const res = schema.safeParse(data);
  if (!res.success) throw badRequest("Validation failed", res.error.flatten());
  return res.data;
}

export function idParam(request: FastifyRequest, name = "id"): number {
  const raw = (request.params as Record<string, string>)[name];
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`Invalid ${name}`);
  return n;
}

export async function loadProject(db: Db, projectId: number): Promise<ProjectRow> {
  const row = await db.get<ProjectRow>("SELECT * FROM projects WHERE id = ?", [projectId]);
  if (!row) throw notFound("Project");
  return row;
}

export function paging(query: Record<string, unknown>): { page: number; pageSize: number } {
  return {
    page: clampInt(query.page, 1, 100000, 1),
    pageSize: clampInt(query.pageSize ?? query.limit, 1, 500, 50),
  };
}

export const dateRangeSchema = z.object({
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  days: z.coerce.number().int().min(1).max(540).optional(),
});

export function resolveRange(q: z.infer<typeof dateRangeSchema>, tz: string, defaultDays = 28, lagDays = 0): { startDate: string; endDate: string } {
  const fmt = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  if (q.startDate && q.endDate) return { startDate: q.startDate, endDate: q.endDate };
  const end = new Date(Date.now() - lagDays * 86400000);
  const start = new Date(end.getTime() - (q.days ?? defaultDays) * 86400000);
  return { startDate: fmt(start), endDate: fmt(end) };
}
