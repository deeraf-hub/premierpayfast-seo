import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp, pendingModules } from "./app.js";
import { config, SECURITY_WARNINGS } from "./config.js";
import { closeDb, getDb } from "./db/index.js";
import { runMigrations } from "./db/migrate.js";
import { registerDefaultJobs } from "./modules/automation/jobs.js";
import { startScheduler, stopScheduler } from "./modules/automation/scheduler.js";
import { seedDatabase } from "./seed/index.js";

function readVersion(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(readFileSync(path.resolve(here, "../package.json"), "utf8")) as { version?: string };
    return pkg.version ?? "0.1.0";
  } catch {
    return "0.1.0";
  }
}

async function main(): Promise<void> {
  const log = (msg: string) => console.log(`[api] ${msg}`);
  mkdirSync(config.DATA_DIR, { recursive: true });
  const db = await getDb();
  const applied = await runMigrations(db, log);
  if (applied.length) log(`applied migrations: ${applied.join(", ")}`);
  registerDefaultJobs();
  await seedDatabase(db, log);

  const app = await buildApp(db, { version: readVersion() });
  await app.listen({ port: config.PORT, host: config.HOST });
  log(`listening on http://${config.HOST === "0.0.0.0" ? "localhost" : config.HOST}:${config.PORT} (${db.dialect}, ${config.NODE_ENV})`);
  if (pendingModules.length) log(`modules pending: ${pendingModules.join(", ")}`);
  for (const w of SECURITY_WARNINGS) log(`SECURITY WARNING: ${w}`);
  await startScheduler(db, log);

  const shutdown = async (signal: string) => {
    log(`${signal} received, shutting down`);
    stopScheduler();
    await app.close();
    await closeDb();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("[api] fatal:", err);
  process.exit(1);
});
