import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "./index.js";
import { nowIso } from "./helpers.js";

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "migrations");

function adaptSql(sql: string, dialect: Db["dialect"]): string {
  const pk = dialect === "postgres" ? "SERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT";
  return sql.replaceAll("{{PK}}", pk);
}

export async function runMigrations(db: Db, log: (msg: string) => void = () => undefined): Promise<string[]> {
  await db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`,
  );
  const applied = new Set((await db.all<{ name: string }>("SELECT name FROM schema_migrations")).map((r) => r.name));
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const done: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = adaptSql(fs.readFileSync(path.join(migrationsDir, file), "utf8"), db.dialect);
    log(`applying migration ${file}`);
    await db.exec(sql);
    await db.run("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)", [file, nowIso()]);
    done.push(file);
  }
  return done;
}
