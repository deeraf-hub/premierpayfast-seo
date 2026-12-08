import { z } from "zod";
import type { RouteModule } from "../../app.js";
import { auditFromRequest } from "../../core/audit.js";
import { requireAuth } from "../../core/auth.js";
import { notFound } from "../../core/errors.js";
import { idParam, loadProject, parseWith } from "../../core/request.js";
import { isAiAvailable } from "../../integrations/ai.js";
import { SUGGESTED_QUESTIONS } from "./answers.js";
import { buildAssistantContext, chat, messageToDto } from "./service.js";

const chatSchema = z.object({
  conversationId: z.string().uuid().nullable().optional(),
  message: z.string().min(2).max(2000),
  mode: z.enum(["auto", "ai", "rule_based"]).default("auto"),
});

const routes: RouteModule = async (app, { db }) => {
  app.get("/projects/:id/assistant/suggestions", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const ai = await isAiAvailable(db, projectId);
    return {
      questions: SUGGESTED_QUESTIONS,
      aiAvailable: ai,
      mode: ai ? "ai_grounded" : "rule_based",
      note: ai
        ? "Answers use your AI provider with the dashboard data as the only context. Findings are labelled verified (from data) or hypothesis (reasoning)."
        : "No AI provider configured: answers are produced by rule-based analysis of the dashboard data. Add a Gemini key for conversational answers.",
    };
  });

  /** The grounded context the assistant sees (for transparency). */
  app.get("/projects/:id/assistant/context", { preHandler: requireAuth }, async (request) => {
    const project = await loadProject(db, idParam(request));
    return buildAssistantContext(db, project);
  });

  app.post("/projects/:id/assistant/chat", { preHandler: requireAuth }, async (request) => {
    const project = await loadProject(db, idParam(request));
    const body = parseWith(chatSchema, request.body);
    if (body.conversationId) {
      const owner = await db.get<{ user_id: number | null }>("SELECT user_id FROM assistant_messages WHERE project_id = ? AND conversation_id = ? ORDER BY id LIMIT 1", [project.id, body.conversationId]);
      if (owner && owner.user_id !== (request.user?.id ?? null)) throw notFound("Conversation");
    }
    const res = await chat(db, project, request.user?.id ?? null, body);
    await auditFromRequest(db, request, { action: "assistant.chat", entity: "assistant_conversation", entityId: res.conversationId, projectId: project.id, details: { intent: res.intent, mode: res.mode } });
    return res;
  });

  app.get("/projects/:id/assistant/conversations", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    await loadProject(db, projectId);
    const rows = await db.all<{ conversation_id: string; messages: number; started_at: string; last_at: string }>(
      "SELECT conversation_id, COUNT(*) AS messages, MIN(created_at) AS started_at, MAX(created_at) AS last_at FROM assistant_messages WHERE project_id = ? AND user_id = ? GROUP BY conversation_id ORDER BY MAX(created_at) DESC LIMIT 100",
      [projectId, request.user?.id ?? null],
    );
    const items = [];
    for (const r of rows) {
      const first = await db.get<{ content: string }>("SELECT content FROM assistant_messages WHERE project_id = ? AND conversation_id = ? AND role = 'user' ORDER BY id LIMIT 1", [projectId, r.conversation_id]);
      items.push({ conversationId: r.conversation_id, title: (first?.content ?? "Conversation").slice(0, 120), messages: Number(r.messages), startedAt: r.started_at, lastAt: r.last_at });
    }
    return { items };
  });

  app.get("/projects/:id/assistant/conversations/:conversationId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const conversationId = (request.params as { conversationId: string }).conversationId;
    const rows = await db.all<Record<string, unknown>>("SELECT * FROM assistant_messages WHERE project_id = ? AND conversation_id = ? AND user_id = ? ORDER BY id", [projectId, conversationId, request.user?.id ?? null]);
    if (!rows.length) throw notFound("Conversation");
    return { conversationId, messages: rows.map(messageToDto) };
  });

  app.delete("/projects/:id/assistant/conversations/:conversationId", { preHandler: requireAuth }, async (request) => {
    const projectId = idParam(request);
    const conversationId = (request.params as { conversationId: string }).conversationId;
    const r = await db.run("DELETE FROM assistant_messages WHERE project_id = ? AND conversation_id = ? AND user_id = ?", [projectId, conversationId, request.user?.id ?? null]);
    if (!r.changes) throw notFound("Conversation");
    await auditFromRequest(db, request, { action: "assistant.conversation_deleted", entity: "assistant_conversation", entityId: conversationId, projectId });
    return { ok: true };
  });
};

export default routes;
