/**
 * Entry used on serverless hosting (Vercel). The normal entry, index.ts, starts a long-lived
 * server with in-process cron timers; here each cold start prepares the app once and the
 * platform calls GET /api/cron/run-due on a schedule instead of the timers.
 *
 * Secrets: if JWT_SECRET or CREDENTIALS_MASTER_KEY are not supplied as environment variables,
 * random values are generated on first start and kept in the app_secrets table so every
 * instance uses the same ones. Setting them as environment variables is stronger (the
 * encryption key then lives apart from the data it protects) and always takes precedence.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { config, SECURITY_WARNINGS } from "./config.js";
import { getDb, type Db } from "./db/index.js";

let appPromise: Promise<FastifyInstance> | null = null;

async function loadOrCreateSecret(db: Db, name: string, bytes: number): Promise<string> {
  const fresh = randomBytes(bytes).toString("hex");
  await db.run("INSERT INTO app_secrets (name, value) VALUES (?, ?) ON CONFLICT (name) DO NOTHING", [name, fresh]);
  const row = await db.get<{ value: string }>("SELECT value FROM app_secrets WHERE name = ?", [name]);
  if (!row) throw new Error(`Could not load secret ${name}`);
  return row.value;
}

/**
 * ADMIN_PASSWORD_HASH (a scrypt hash made with `npm run admin:hash-password`) sets the
 * administrator's password without the plain password ever being stored in the hosting
 * dashboard. Each distinct hash is applied once, so a password changed later in the app
 * is not overwritten on the next cold start.
 */
async function applyAdminPasswordHash(db: Db, log: (msg: string) => void): Promise<void> {
  const hash = process.env.ADMIN_PASSWORD_HASH?.trim();
  if (!hash) return;
  if (!/^scrypt\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/.test(hash)) {
    log("ADMIN_PASSWORD_HASH ignored: not a scrypt hash");
    return;
  }
  const applied = await db.get<{ value: string }>("SELECT value FROM app_secrets WHERE name = 'admin_hash_applied'");
  if (applied?.value === hash) return;
  const now = new Date().toISOString();
  await db.run("UPDATE users SET password_hash = ?, is_active = 1, must_change_password = 0, updated_at = ? WHERE email = ?", [hash, now, config.ADMIN_EMAIL.toLowerCase()]);
  await db.run("DELETE FROM app_secrets WHERE name = 'admin_hash_applied'");
  await db.run("INSERT INTO app_secrets (name, value) VALUES ('admin_hash_applied', ?)", [hash]);
  log(`administrator password set from ADMIN_PASSWORD_HASH for ${config.ADMIN_EMAIL}`);
}

function bearerMatches(header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function init(): Promise<FastifyInstance> {
  const log = (msg: string) => console.log(`[api] ${msg}`);
  mkdirSync(config.DATA_DIR, { recursive: true });
  const db = await getDb();

  await db.exec("CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL)");
  if (!process.env.JWT_SECRET) config.JWT_SECRET = await loadOrCreateSecret(db, "jwt_secret", 48);
  if (!process.env.CREDENTIALS_MASTER_KEY) config.CREDENTIALS_MASTER_KEY = await loadOrCreateSecret(db, "credentials_master_key", 32);
  // Never seed the admin account with the published template password on a public deployment.
  if (!process.env.ADMIN_PASSWORD) config.ADMIN_PASSWORD = randomBytes(24).toString("base64url");
  const cronSecret = process.env.CRON_SECRET || (await loadOrCreateSecret(db, "cron_secret", 32));
  for (let i = SECURITY_WARNINGS.length - 1; i >= 0; i--) {
    if (/JWT_SECRET|CREDENTIALS_MASTER_KEY|ADMIN_PASSWORD/.test(SECURITY_WARNINGS[i])) SECURITY_WARNINGS.splice(i, 1);
  }
  if (!process.env.CREDENTIALS_MASTER_KEY) {
    SECURITY_WARNINGS.push("CREDENTIALS_MASTER_KEY is generated and stored in the database. Set it as an environment variable to keep it apart from the data.");
  }

  // Modules that read secrets at load time are imported only after the secrets are in place.
  const { runMigrations } = await import("./db/migrate.js");
  const { seedDatabase } = await import("./seed/index.js");
  const { registerDefaultJobs } = await import("./modules/automation/jobs.js");
  const { runDueJobs } = await import("./modules/automation/scheduler.js");
  const { buildApp } = await import("./app.js");

  const applied = await runMigrations(db, log);
  if (applied.length) log(`applied migrations: ${applied.join(", ")}`);
  registerDefaultJobs();
  await seedDatabase(db, log);
  await applyAdminPasswordHash(db, log);

  const app = await buildApp(db, { version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "serverless" });
  app.get("/api/cron/run-due", async (request, reply) => {
    if (!bearerMatches(request.headers.authorization, cronSecret)) {
      return reply.status(401).send({ error: { code: "unauthorized", message: "Cron secret required" } });
    }
    const results = await runDueJobs(db, 240_000, log);
    return { ok: true, ran: results };
  });
  await app.ready();
  return app;
}

export function getServerlessApp(): Promise<FastifyInstance> {
  if (!appPromise) {
    appPromise = init().catch((err) => {
      appPromise = null;
      throw err;
    });
  }
  return appPromise;
}
