import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { config, SECURITY_WARNINGS } from "./config.js";
import { attachUser } from "./core/auth.js";
import { AppError } from "./core/errors.js";
import type { Db } from "./db/index.js";

export interface AppContext {
  db: Db;
  version: string;
  startedAt: string;
}

export type RouteModule = (app: FastifyInstance, ctx: AppContext) => Promise<void> | void;

/**
 * Every API module lives in src/modules/<name>/routes.ts and default-exports a RouteModule.
 * Modules are resolved at runtime so a module that is still under development does not
 * stop the rest of the API from starting; missing ones are reported in /api/health.
 */
export const MODULE_NAMES = [
  "auth",
  "users",
  "projects",
  "integrations",
  "crawler",
  "tasks",
  "recommendations",
  "overview",
  "settings",
  "automation",
  "gsc",
  "ga4",
  "keywords",
  "ranks",
  "competitors",
  "products",
  "content",
  "calendar",
  "backlinks",
  "performance",
  "ai-visibility",
  "assistant",
  "reports",
] as const;

export const pendingModules: string[] = [];

async function loadModules(log: (msg: string) => void): Promise<Array<{ name: string; mod: RouteModule }>> {
  const out: Array<{ name: string; mod: RouteModule }> = [];
  for (const name of MODULE_NAMES) {
    try {
      const m = (await import(`./modules/${name}/routes.js`)) as { default?: RouteModule };
      if (typeof m.default !== "function") throw new Error("routes.ts has no default export");
      out.push({ name, mod: m.default });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(message)) {
        pendingModules.push(name);
        log(`module "${name}" not present yet - endpoints pending`);
      } else {
        throw new Error(`Failed to load module "${name}": ${message}`);
      }
    }
  }
  return out;
}

export async function buildApp(db: Db, opts: { version?: string; logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger === false ? false : { level: config.LOG_LEVEL },
    trustProxy: true,
    bodyLimit: 8 * 1024 * 1024,
  });
  const ctx: AppContext = { db, version: opts.version ?? "0.1.0", startedAt: new Date().toISOString() };

  await app.register(cors, {
    origin: config.CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean),
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: config.NODE_ENV === "production" ? 300 : 2000,
    timeWindow: "1 minute",
    allowList: (req) => req.url?.startsWith("/api/health") ?? false,
    errorResponseBuilder: (_req, context) => ({
      error: { code: "rate_limited", message: `Too many requests. Try again in ${Math.ceil(context.ttl / 1000)}s.` },
    }),
  });

  app.addHook("onRequest", async (request) => {
    await attachUser(request);
  });

  app.setErrorHandler((rawErr, request, reply) => {
    const err = rawErr as Error & { statusCode?: number; code?: string };
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, details: err.details ?? null } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: "bad_request", message: "Validation failed", details: err.flatten() } });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: { code: (err as { code?: string }).code ?? "request_error", message: err.message } });
    }
    request.log.error({ err }, "Unhandled error");
    return reply.status(500).send({ error: { code: "internal_error", message: config.NODE_ENV === "production" ? "Internal server error" : err.message } });
  });
  app.setNotFoundHandler((request, reply) => {
    reply.status(404).send({ error: { code: "not_found", message: `Route ${request.method} ${request.url} not found` } });
  });

  app.get("/api/health", async () => ({
    ok: true,
    service: "premier-payfast-seo-intelligence-api",
    version: ctx.version,
    env: config.NODE_ENV,
    db: db.dialect,
    startedAt: ctx.startedAt,
    time: new Date().toISOString(),
    securityWarnings: SECURITY_WARNINGS.length,
    pendingModules,
  }));

  const modules = await loadModules((m) => app.log.warn(m));
  await app.register(
    async (api) => {
      for (const { mod } of modules) await mod(api, ctx);
    },
    { prefix: "/api/v1" },
  );

  return app;
}
