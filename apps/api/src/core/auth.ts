import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.js";
import { forbidden, unauthorized } from "./errors.js";

export const ROLES = ["admin", "manager", "seo", "content", "developer", "designer", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const TEAMS = ["seo", "content", "development", "design", "marketing", "management"] as const;
export type Team = (typeof TEAMS)[number];

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: Role;
  team: string | null;
}

declare module "fastify" {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export const SESSION_COOKIE = "ppf_session";

// ---------------------------------------------------------------- passwords (scrypt, no native deps)
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [algo, nStr, saltB64, hashB64] = stored.split("$");
    if (algo !== "scrypt") return false;
    const salt = Buffer.from(saltB64, "base64");
    const expected = Buffer.from(hashB64, "base64");
    const actual = scryptSync(password, salt, expected.length, { N: parseInt(nStr, 10), r: 8, p: 1 });
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- sessions (JWT HS256)
const secret = new TextEncoder().encode(config.JWT_SECRET);

export async function signSession(user: AuthUser): Promise<string> {
  return new SignJWT({ email: user.email, name: user.name, role: user.role, team: user.team })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(user.id))
    .setIssuedAt()
    .setExpirationTime(`${config.SESSION_HOURS}h`)
    .sign(secret);
}

export async function verifySession(token: string): Promise<AuthUser | null> {
  try {
    const { payload } = await jwtVerify(token, secret);
    if (!payload.sub) return null;
    return {
      id: Number(payload.sub),
      email: String(payload.email ?? ""),
      name: String(payload.name ?? ""),
      role: (payload.role as Role) ?? "viewer",
      team: (payload.team as string | null) ?? null,
    };
  } catch {
    return null;
  }
}

export function extractToken(request: FastifyRequest): string | null {
  const auth = request.headers.authorization;
  if (auth && auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const cookie = (request as FastifyRequest & { cookies?: Record<string, string> }).cookies?.[SESSION_COOKIE];
  return cookie ?? null;
}

export async function attachUser(request: FastifyRequest): Promise<void> {
  const token = extractToken(request);
  if (!token) return;
  const user = await verifySession(token);
  if (user) request.user = user;
}

export async function requireAuth(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (!request.user) await attachUser(request);
  if (!request.user) throw unauthorized();
}

export function requireRole(...roles: Role[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    await requireAuth(request, reply);
    if (!request.user || !roles.includes(request.user.role)) throw forbidden();
  };
}

/** Everyone except viewers can create and edit operational records. */
export async function requireWriter(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(request, reply);
  if (request.user?.role === "viewer") throw forbidden("Viewers have read-only access");
}

export const requireAdmin = requireRole("admin");
export const requireManager = requireRole("admin", "manager");

export function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.COOKIE_SECURE ?? config.NODE_ENV === "production",
    path: "/",
    maxAge: config.SESSION_HOURS * 3600,
  });
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}
