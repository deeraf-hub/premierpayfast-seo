import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { hashPassword, requireAdmin, requireAuth, ROLES, TEAMS } from "../../core/auth.js";
import { badRequest, conflict, notFound } from "../../core/errors.js";
import { idParam, parseWith } from "../../core/request.js";
import { insert, nowIso, update } from "../../db/helpers.js";

interface UserRow {
  id: number;
  email: string;
  name: string;
  role: string;
  team: string | null;
  is_active: number;
  must_change_password: number;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

const createSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(120),
  password: z.string().min(10).max(200),
  role: z.enum(ROLES).default("viewer"),
  team: z.enum(TEAMS).nullable().optional(),
  mustChangePassword: z.boolean().default(true),
});
const patchSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  role: z.enum(ROLES).optional(),
  team: z.enum(TEAMS).nullable().optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(10).max(200).optional(),
});

const toDto = (u: UserRow) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  role: u.role,
  team: u.team,
  isActive: u.is_active === 1,
  mustChangePassword: u.must_change_password === 1,
  createdAt: u.created_at,
  updatedAt: u.updated_at,
  lastLoginAt: u.last_login_at,
});

const routes: RouteModule = async (app, { db }) => {
  app.get("/users", { preHandler: requireAuth }, async () => {
    const rows = await db.all<UserRow>("SELECT * FROM users ORDER BY name");
    return { items: rows.map(toDto), roles: ROLES, teams: TEAMS };
  });

  app.post("/users", { preHandler: requireAdmin }, async (request, reply) => {
    const body = parseWith(createSchema, request.body);
    const email = body.email.toLowerCase().trim();
    const exists = await db.get("SELECT id FROM users WHERE email = ?", [email]);
    if (exists) throw conflict("A user with this email already exists");
    const now = nowIso();
    const id = await insert(db, "users", {
      email,
      name: body.name,
      password_hash: hashPassword(body.password),
      role: body.role,
      team: body.team ?? null,
      is_active: 1,
      must_change_password: body.mustChangePassword ? 1 : 0,
      created_at: now,
      updated_at: now,
    });
    await auditFromRequest(db, request, { action: "user.created", entity: "user", entityId: id, details: { email, role: body.role } });
    const row = await db.get<UserRow>("SELECT * FROM users WHERE id = ?", [id]);
    return reply.status(201).send(toDto(row as UserRow));
  });

  app.patch("/users/:id", { preHandler: requireAdmin }, async (request) => {
    const id = idParam(request);
    const body = parseWith(patchSchema, request.body);
    const row = await db.get<UserRow>("SELECT * FROM users WHERE id = ?", [id]);
    if (!row) throw notFound("User");
    const data: Record<string, unknown> = { updated_at: nowIso() };
    if (body.name !== undefined) data.name = body.name;
    if (body.role !== undefined) data.role = body.role;
    if (body.team !== undefined) data.team = body.team;
    if (body.isActive !== undefined) {
      if (!body.isActive && row.id === request.user?.id) throw badRequest("You cannot deactivate your own account");
      data.is_active = body.isActive ? 1 : 0;
    }
    if (body.password) {
      data.password_hash = hashPassword(body.password);
      data.must_change_password = 1;
    }
    if (row.role === "admin" && body.role && body.role !== "admin") {
      const admins = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND is_active = 1");
      if (Number(admins?.c ?? 0) <= 1) throw badRequest("At least one active administrator is required");
    }
    await update(db, "users", data, "id = ?", [id]);
    await auditFromRequest(db, request, { action: "user.updated", entity: "user", entityId: id, details: { ...body, password: body.password ? "(changed)" : undefined } });
    return toDto((await db.get<UserRow>("SELECT * FROM users WHERE id = ?", [id])) as UserRow);
  });

  app.delete("/users/:id", { preHandler: requireAdmin }, async (request) => {
    const id = idParam(request);
    if (id === request.user?.id) throw badRequest("You cannot delete your own account");
    const row = await db.get<UserRow>("SELECT * FROM users WHERE id = ?", [id]);
    if (!row) throw notFound("User");
    await update(db, "users", { is_active: 0, updated_at: nowIso() }, "id = ?", [id]);
    await auditFromRequest(db, request, { action: "user.deactivated", entity: "user", entityId: id });
    return { ok: true };
  });
};

export default routes;
