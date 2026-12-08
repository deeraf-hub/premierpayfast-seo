import { normalizeParams, type Db, type Row, type RunResult } from "./index.js";

type PgPool = import("pg").Pool;
type PgClient = import("pg").PoolClient;

/** Convert `?` placeholders to `$1, $2, ...` (ignores `?` inside string literals). */
export function toPgPlaceholders(sql: string): string {
  let i = 0;
  let out = "";
  let inString = false;
  for (let k = 0; k < sql.length; k++) {
    const ch = sql[k];
    if (ch === "'") inString = !inString;
    if (ch === "?" && !inString) out += `$${++i}`;
    else out += ch;
  }
  return out;
}

const idColumnCache = new Map<string, boolean>();

class PgExecutor implements Db {
  readonly dialect = "postgres" as const;
  constructor(private readonly q: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Row[]; rowCount: number | null }> }) {}

  async all<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.q.query(toPgPlaceholders(sql), normalizeParams(params));
    return res.rows as unknown as T[];
  }

  async get<T = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const rows = await this.all<T>(sql, params);
    return rows[0];
  }

  /** Whether a table has an `id` column (cached). Checked up front because a failed statement aborts a PG transaction. */
  private async hasIdColumn(table: string): Promise<boolean> {
    const key = table.toLowerCase();
    const cached = idColumnCache.get(key);
    if (cached !== undefined) return cached;
    const res = await this.q.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'id'",
      [key],
    );
    const has = res.rows.length > 0;
    idColumnCache.set(key, has);
    return has;
  }

  async run(sql: string, params: unknown[] = []): Promise<RunResult> {
    let text = toPgPlaceholders(sql);
    const insert = /^\s*insert\s+into\s+"?([a-z0-9_]+)"?/i.exec(text);
    const wantId = !!insert && !/\breturning\b/i.test(text) && (await this.hasIdColumn(insert[1]));
    if (wantId) text += " RETURNING id";
    const res = await this.q.query(text, normalizeParams(params));
    const lastId = wantId && res.rows[0] && typeof res.rows[0].id !== "undefined" ? Number(res.rows[0].id) : null;
    return { changes: res.rowCount ?? 0, lastId };
  }

  async exec(sql: string): Promise<void> {
    await this.q.query(sql);
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    // Nested transaction on an executor that is already a client: run inline.
    return fn(this);
  }

  async close(): Promise<void> {
    /* no-op for executor */
  }
}

export class PostgresDb implements Db {
  readonly dialect = "postgres" as const;
  private pool: PgPool | null = null;
  private readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  private async getPool(): Promise<PgPool> {
    if (!this.pool) {
      const pgMod = await import("pg");
      const pg = ((pgMod as unknown as { default?: typeof import("pg") }).default ?? pgMod) as typeof import("pg");
      // COUNT/SUM return int8/numeric, which node-postgres gives back as strings. The app (written for SQLite)
      // expects JS numbers, so parse them. Values stay well within Number.MAX_SAFE_INTEGER here.
      pg.types.setTypeParser(20, (v: string) => Number(v)); // int8 / bigint
      pg.types.setTypeParser(1700, (v: string) => Number(v)); // numeric
      // SSL is required by most managed Postgres services when connecting from outside their network.
      const needsSsl = /sslmode=require/i.test(this.url) || process.env.PGSSL === "true";
      this.pool = new pg.Pool({ connectionString: this.url, max: Number(process.env.PG_POOL_MAX ?? 10), ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}) });
    }
    return this.pool;
  }

  private async executor(): Promise<PgExecutor> {
    const pool = await this.getPool();
    return new PgExecutor(pool as unknown as { query: PgExecutor["q"]["query"] });
  }

  async all<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.executor()).all<T>(sql, params);
  }
  async get<T = Row>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    return (await this.executor()).get<T>(sql, params);
  }
  async run(sql: string, params: unknown[] = []): Promise<RunResult> {
    return (await this.executor()).run(sql, params);
  }
  async exec(sql: string): Promise<void> {
    return (await this.executor()).exec(sql);
  }

  async transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    const pool = await this.getPool();
    const client: PgClient = await pool.connect();
    const tx = new PgExecutor(client as unknown as { query: PgExecutor["q"]["query"] });
    try {
      await client.query("BEGIN");
      const result = await fn(tx);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    if (this.pool) await this.pool.end();
    this.pool = null;
  }
}
