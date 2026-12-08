import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { clearSessionCookie, hashPassword, requireAuth, setSessionCookie, signSession, verifyPassword, type AuthUser, type Role } from "../../core/auth.js";
import { badRequest, unauthorized } from "../../core/errors.js";
import { parseWith } from "../../core/request.js";
import { nowIso } from "../../db/helpers.js";

interface UserRow {
  id: number;
  email: string;
  name: string;
  password_hash: string;
  role: Role;
  team: string | null;
  is_active: number;
  must_change_password: number;
  last_login_at: string | null;
}

const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });
const changePasswordSchema = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(10).max(200) });

const routes: RouteModule = async (app, { db }) => {
  app.post("/auth/login", { config: { rateLimit: { max: 20, timeWindow: "15 minutes" } } }, async (request, reply) => {
    const body = parseWith(loginSchema, request.body);
    const user = await db.get<UserRow>("SELECT * FROM users WHERE email = ?", [body.email.toLowerCase().trim()]);
    if (!user || user.is_active !== 1 || !verifyPassword(body.password, user.password_hash)) {
      await auditFromRequest(db, request, { action: "auth.login_failed", entity: "user", details: { email: body.email } });
      throw unauthorized("Invalid email or password");
    }
    const authUser: AuthUser = { id: user.id, email: user.email, name: user.name, role: user.role, team: user.team };
    const token = await signSession(authUser);
    setSessionCookie(reply, token);
    await db.run("UPDATE users SET last_login_at = ? WHERE id = ?", [nowIso(), user.id]);
    request.user = authUser;
    await auditFromRequest(db, request, { action: "auth.login", entity: "user", entityId: user.id });
    return { user: { ...authUser, mustChangePassword: user.must_change_password === 1 }, token };
  });

  app.post("/auth/logout", async (request, reply) => {
    if (request.user) await auditFromRequest(db, request, { action: "auth.logout", entity: "user", entityId: request.user.id });
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.get("/auth/me", { preHandler: requireAuth }, async (request) => {
    const user = request.user as AuthUser;
    const row = await db.get<UserRow>("SELECT * FROM users WHERE id = ?", [user.id]);
    if (!row || row.is_active !== 1) throw unauthorized("Session is no longer valid");
    return {
      user: { id: row.id, email: row.email, name: row.name, role: row.role, team: row.team, mustChangePassword: row.must_change_password === 1, lastLoginAt: row.last_login_at },
    };
  });

  app.post("/auth/change-password", { preHandler: requireAuth }, async (request) => {
    const body = parseWith(changePasswordSchema, request.body);
    const user = request.user as AuthUser;
    const row = await db.get<UserRow>("SELECT * FROM users WHERE id = ?", [user.id]);
    if (!row || !verifyPassword(body.currentPassword, row.password_hash)) throw badRequest("Current password is incorrect");
    await db.run("UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?", [hashPassword(body.newPassword), nowIso(), user.id]);
    await auditFromRequest(db, request, { action: "auth.password_changed", entity: "user", entityId: user.id });
    return { ok: true };
  });
};

export default routes;
