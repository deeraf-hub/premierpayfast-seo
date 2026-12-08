import path from "node:path";
import { config } from "../config.js";

export type Dialect = "sqlite" | "postgres";
export type Row = Record<string, unknown>;

export interface RunResult {
  changes: number;
  lastId: number | null;
}

/**
 * Minimal dialect-agnostic database interface. SQL is written in the common
 * subset supported by SQLite and PostgreSQL; `?` placeholders are used
 * everywhere and converted for PostgreSQL by the adapter.
 */
export interface Db {
  readonly dialect: Dialect;
  all<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = Row>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<RunResult>;
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Normalise JS values into something both drivers accept. */
export function normalizeParams(params: unknown[] = []): unknown[] {
  return params.map((p) => {
    if (p === undefined) return null;
    if (typeof p === "boolean") return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString();
    if (typeof p === "bigint") return Number(p);
    if (p !== null && typeof p === "object" && !(p instanceof Uint8Array)) return JSON.stringify(p);
    return p;
  });
}

let instance: Db | null = null;

export async function createDb(url: string = config.DATABASE_URL): Promise<Db> {
  if (url.startsWith("sqlite:")) {
    const file = url.replace(/^sqlite:\/\/?/, "");
    const resolved = file === ":memory:" ? file : path.resolve(process.cwd(), file);
    const { SqliteDb } = await import("./sqlite.js");
    return new SqliteDb(resolved);
  }
  if (url.startsWith("postgres://") || url.startsWith("postgresql://")) {
    const { PostgresDb } = await import("./postgres.js");
    return new PostgresDb(url);
  }
  throw new Error(`Unsupported DATABASE_URL: ${url}`);
}

export async function getDb(): Promise<Db> {
  if (!instance) instance = await createDb();
  return instance;
}

export function setDb(db: Db): void {
  instance = db;
}

export async function closeDb(): Promise<void> {
  if (instance) {
    await instance.close();
    instance = null;
  }
}
