import type { Db, Row } from "./index.js";

export function nowIso(): string {
  return new Date().toISOString();
}

/** YYYY-MM-DD in the given IANA timezone (defaults to UTC). */
export function dateInTz(d: Date = new Date(), tz = "UTC"): string {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  return fmt.format(d);
}

export function daysAgoDate(days: number, tz = "UTC", from: Date = new Date()): string {
  const d = new Date(from.getTime() - days * 86400000);
  return dateInTz(d, tz);
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "object") return value as T;
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function toJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export async function insert(db: Db, table: string, data: Record<string, unknown>): Promise<number> {
  const keys = Object.keys(data);
  const sql = `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`;
  const res = await db.run(sql, keys.map((k) => data[k]));
  return res.lastId ?? 0;
}

export async function insertMany(db: Db, table: string, rows: Record<string, unknown>[]): Promise<void> {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const sql = `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`;
  for (const row of rows) {
    await db.run(sql, keys.map((k) => row[k]));
  }
}

export async function update(
  db: Db,
  table: string,
  data: Record<string, unknown>,
  whereSql: string,
  whereParams: unknown[] = [],
): Promise<number> {
  const keys = Object.keys(data);
  if (!keys.length) return 0;
  const sql = `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE ${whereSql}`;
  const res = await db.run(sql, [...keys.map((k) => data[k]), ...whereParams]);
  return res.changes;
}

/**
 * Upsert using the SQL standard ON CONFLICT clause (SQLite >= 3.24 and PostgreSQL).
 */
export async function upsert(
  db: Db,
  table: string,
  data: Record<string, unknown>,
  conflictKeys: string[],
  updateKeys?: string[],
): Promise<void> {
  const keys = Object.keys(data);
  const upd = (updateKeys ?? keys.filter((k) => !conflictKeys.includes(k))).map((k) => `${k} = excluded.${k}`);
  const sql =
    `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")}) ` +
    `ON CONFLICT(${conflictKeys.join(", ")}) DO ${upd.length ? `UPDATE SET ${upd.join(", ")}` : "NOTHING"}`;
  await db.run(sql, keys.map((k) => data[k]));
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export async function paginate<T = Row>(
  db: Db,
  selectSql: string,
  countSql: string,
  params: unknown[],
  page = 1,
  pageSize = 50,
  orderBy = "",
): Promise<Page<T>> {
  const safePage = Math.max(1, Math.floor(page));
  const safeSize = Math.min(500, Math.max(1, Math.floor(pageSize)));
  const countRow = await db.get<{ c: number }>(countSql, params);
  const total = Number(countRow?.c ?? 0);
  const items = await db.all<T>(`${selectSql} ${orderBy} LIMIT ? OFFSET ?`, [...params, safeSize, (safePage - 1) * safeSize]);
  return { items, total, page: safePage, pageSize: safeSize };
}

export function clampInt(v: unknown, min: number, max: number, dflt: number): number {
  const n = typeof v === "string" ? parseInt(v, 10) : typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** Safe ORDER BY builder: only allows whitelisted columns. */
export function orderClause(sort: string | undefined, allowed: string[], dflt: string): string {
  if (!sort) return `ORDER BY ${dflt}`;
  const desc = sort.startsWith("-");
  const col = desc ? sort.slice(1) : sort;
  if (!allowed.includes(col)) return `ORDER BY ${dflt}`;
  return `ORDER BY ${col} ${desc ? "DESC" : "ASC"}`;
}
