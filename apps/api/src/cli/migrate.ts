import { mkdirSync } from "node:fs";
import { config } from "../config.js";
import { closeDb, getDb } from "../db/index.js";
import { runMigrations } from "../db/migrate.js";

async function main() {
  mkdirSync(config.DATA_DIR, { recursive: true });
  const db = await getDb();
  const applied = await runMigrations(db, (m) => console.log(m));
  console.log(applied.length ? `Applied ${applied.length} migration(s): ${applied.join(", ")}` : "Database is up to date.");
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
