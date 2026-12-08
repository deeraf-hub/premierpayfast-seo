import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { normalizeParams, type Db, type Row, type RunResult } from "./index.js";

/**
 * SQLite adapter built on Node's built-in `node:sqlite` module (no native
 * dependencies). Suitable for single-instance deployments and local use.
 */
export class SqliteDb implements Db {
  readonly dialect = "sqlite" as const;
  private db: DatabaseSync;
  private txQueue: Promise<unknown> = Promise.resolve();

  constructor(file: string) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
  }

  async all<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(...(normalizeParams(params) as never[])) as unknown as T[];
  }

  async get<T = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const stmt = this.db.prepare(sql);
    return stmt.get(...(normalizeParams(params) as never[])) as unknown as T | undefined;
  }

  async run(sql: string, params: unknown[] = []): Promise<RunResult> {
    const stmt = this.db.prepare(sql);
    const r = stmt.run(...(normalizeParams(params) as never[]));
    const lastId = r.lastInsertRowid === undefined || r.lastInsertRowid === null ? null : Number(r.lastInsertRowid);
    return { changes: Number(r.changes), lastId };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  /** Transactions are serialised to avoid interleaving on the single connection. */
  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      this.db.exec("BEGIN");
      try {
        const result = await fn(this);
        this.db.exec("COMMIT");
        return result;
      } catch (err) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          /* ignore */
        }
        throw err;
      }
    };
    const next = this.txQueue.then(run, run);
    this.txQueue = next.catch(() => undefined);
    return next;
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
