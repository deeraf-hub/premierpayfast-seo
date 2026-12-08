import { badRequest, notFound } from "../../core/errors.js";
import type { Db } from "../../db/index.js";
import { insert, nowIso, parseJson, toJson, update } from "../../db/helpers.js";

export const TASK_STATUSES = ["todo", "in_progress", "review", "approved", "done", "rejected"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ["critical", "high", "medium", "low"] as const;
export const APPROVAL_STATUSES = ["not_required", "pending", "approved", "rejected"] as const;

export interface TaskRow {
  id: number;
  project_id: number;
  title: string;
  description: string | null;
  priority: string;
  due_date: string | null;
  assignee_id: number | null;
  team: string | null;
  status: string;
  approval_status: string;
  source_type: string;
  source_id: string | null;
  evidence: string;
  recommended_fix: string | null;
  url: string | null;
  created_by: number | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export function taskToDto(row: TaskRow & { assignee_name?: string | null; comments_count?: number }) {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    priority: row.priority,
    dueDate: row.due_date,
    assigneeId: row.assignee_id,
    assigneeName: row.assignee_name ?? null,
    team: row.team,
    status: row.status,
    approvalStatus: row.approval_status,
    sourceType: row.source_type,
    sourceId: row.source_id,
    evidence: parseJson<Record<string, unknown>>(row.evidence, {}),
    recommendedFix: row.recommended_fix,
    url: row.url,
    createdBy: row.created_by,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    commentsCount: row.comments_count ?? 0,
  };
}

/** Which team normally owns a technical issue category. */
export function teamForCategory(category: string): string {
  switch (category) {
    case "on_page":
    case "content":
      return "content";
    case "indexability":
    case "technical":
    case "links":
    case "structured_mobile":
      return "development";
    default:
      return "seo";
  }
}

export interface CreateTaskInput {
  title: string;
  description?: string | null;
  priority?: string;
  dueDate?: string | null;
  assigneeId?: number | null;
  team?: string | null;
  status?: TaskStatus;
  approvalStatus?: string;
  sourceType?: string;
  sourceId?: string | null;
  evidence?: Record<string, unknown>;
  recommendedFix?: string | null;
  url?: string | null;
}

export async function createTask(db: Db, projectId: number, input: CreateTaskInput, userId: number | null): Promise<TaskRow> {
  const now = nowIso();
  const id = await insert(db, "tasks", {
    project_id: projectId,
    title: input.title,
    description: input.description ?? null,
    priority: input.priority ?? "medium",
    due_date: input.dueDate ?? null,
    assignee_id: input.assigneeId ?? null,
    team: input.team ?? null,
    status: input.status ?? "todo",
    approval_status: input.approvalStatus ?? "not_required",
    source_type: input.sourceType ?? "manual",
    source_id: input.sourceId ?? null,
    evidence: toJson(input.evidence ?? {}),
    recommended_fix: input.recommendedFix ?? null,
    url: input.url ?? null,
    created_by: userId,
    created_at: now,
    updated_at: now,
  });
  await insert(db, "task_history", { task_id: id, user_id: userId, field: "created", old_value: null, new_value: input.status ?? "todo", created_at: now });
  return (await db.get<TaskRow>("SELECT * FROM tasks WHERE id = ?", [id])) as TaskRow;
}

const TRACKED_FIELDS = ["title", "description", "priority", "due_date", "assignee_id", "team", "status", "approval_status", "recommended_fix"] as const;

export async function updateTask(db: Db, taskId: number, patch: Partial<Record<(typeof TRACKED_FIELDS)[number], unknown>>, userId: number | null): Promise<TaskRow> {
  const row = await db.get<TaskRow>("SELECT * FROM tasks WHERE id = ?", [taskId]);
  if (!row) throw notFound("Task");
  const now = nowIso();
  const data: Record<string, unknown> = {};
  for (const f of TRACKED_FIELDS) {
    if (!(f in patch) || patch[f] === undefined) continue;
    const next = patch[f] as unknown;
    const prev = (row as unknown as Record<string, unknown>)[f];
    if (String(prev ?? "") === String(next ?? "")) continue;
    data[f] = next;
    await insert(db, "task_history", { task_id: taskId, user_id: userId, field: f, old_value: prev === null || prev === undefined ? null : String(prev), new_value: next === null || next === undefined ? null : String(next), created_at: now });
  }
  if (data.status === "done" && row.status !== "done") data.completed_at = now;
  if (data.status && data.status !== "done") data.completed_at = null;
  if (Object.keys(data).length) {
    data.updated_at = now;
    await update(db, "tasks", data, "id = ?", [taskId]);
    // Keep the originating issue in step with the task.
    if (row.source_type === "issue" && row.source_id && data.status) {
      const issueStatus = data.status === "done" ? "resolved" : data.status === "rejected" ? "ignored" : data.status === "todo" ? "open" : "in_progress";
      await db.run("UPDATE issues SET status = ?, resolved_at = ?, updated_at = ? WHERE id = ? AND status <> 'resolved'", [issueStatus, issueStatus === "resolved" ? now : null, now, Number(row.source_id)]);
    }
  }
  return (await db.get<TaskRow>("SELECT * FROM tasks WHERE id = ?", [taskId])) as TaskRow;
}

export async function addComment(db: Db, taskId: number, userId: number | null, body: string) {
  const task = await db.get<TaskRow>("SELECT id FROM tasks WHERE id = ?", [taskId]);
  if (!task) throw notFound("Task");
  if (!body.trim()) throw badRequest("Comment cannot be empty");
  const now = nowIso();
  const id = await insert(db, "task_comments", { task_id: taskId, user_id: userId, body: body.trim(), created_at: now });
  await update(db, "tasks", { updated_at: now }, "id = ?", [taskId]);
  return db.get("SELECT c.*, u.name AS user_name FROM task_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?", [id]);
}

interface IssueRow {
  id: number;
  project_id: number;
  issue_type: string;
  category: string;
  severity: string;
  url: string | null;
  title: string;
  description: string;
  evidence: string;
  impact: string | null;
  recommendation: string | null;
  effort: string | null;
  suggested_fix: string | null;
  status: string;
  task_id: number | null;
}

/** Finds the live task already tracking an issue, if any (prevents duplicate assignments). */
export async function findTaskForIssue(db: Db, issueId: number): Promise<TaskRow | null> {
  const row = await db.get<TaskRow>("SELECT * FROM tasks WHERE source_type = 'issue' AND source_id = ? AND status NOT IN ('done', 'rejected') ORDER BY created_at DESC LIMIT 1", [String(issueId)]);
  return row ?? null;
}

export async function createTaskFromIssue(
  db: Db,
  projectId: number,
  issueId: number,
  userId: number | null,
  overrides: Partial<CreateTaskInput> = {},
): Promise<{ task: TaskRow; created: boolean }> {
  const issue = await db.get<IssueRow>("SELECT * FROM issues WHERE id = ? AND project_id = ?", [issueId, projectId]);
  if (!issue) throw notFound("Issue");
  const existing = await findTaskForIssue(db, issueId);
  if (existing) {
    if (issue.task_id !== existing.id) await update(db, "issues", { task_id: existing.id, updated_at: nowIso() }, "id = ?", [issueId]);
    return { task: existing, created: false };
  }
  const task = await createTask(
    db,
    projectId,
    {
      title: issue.url ? `${issue.title} — ${shortUrl(issue.url)}` : issue.title,
      description: `${issue.description}\n\nImpact: ${issue.impact ?? "n/a"}\n\nRecommendation: ${issue.recommendation ?? "n/a"}`,
      priority: issue.severity,
      team: teamForCategory(issue.category),
      sourceType: "issue",
      sourceId: String(issueId),
      evidence: { issueType: issue.issue_type, category: issue.category, severity: issue.severity, effort: issue.effort, ...parseJson<Record<string, unknown>>(issue.evidence, {}) },
      recommendedFix: issue.suggested_fix ?? issue.recommendation,
      url: issue.url,
      ...overrides,
    },
    userId,
  );
  await update(db, "issues", { task_id: task.id, status: issue.status === "open" ? "in_progress" : issue.status, updated_at: nowIso() }, "id = ?", [issueId]);
  return { task, created: true };
}

export async function createTaskFromRecommendation(db: Db, projectId: number, recId: number, userId: number | null): Promise<{ task: TaskRow; created: boolean }> {
  const rec = await db.get<{ id: number; title: string; detail: string | null; priority: string; expected_impact: string | null; evidence: string; module: string; task_id: number | null }>(
    "SELECT * FROM recommendations WHERE id = ? AND project_id = ?",
    [recId, projectId],
  );
  if (!rec) throw notFound("Recommendation");
  const existing = await db.get<TaskRow>("SELECT * FROM tasks WHERE source_type = 'recommendation' AND source_id = ? AND status NOT IN ('done', 'rejected') LIMIT 1", [String(recId)]);
  if (existing) return { task: existing, created: false };
  const task = await createTask(
    db,
    projectId,
    {
      title: rec.title,
      description: `${rec.detail ?? ""}\n\nExpected impact: ${rec.expected_impact ?? "n/a"}`,
      priority: rec.priority,
      team: rec.module === "technical_seo" ? "development" : rec.module === "content" ? "content" : "seo",
      sourceType: "recommendation",
      sourceId: String(recId),
      evidence: parseJson<Record<string, unknown>>(rec.evidence, {}),
      recommendedFix: rec.detail,
    },
    userId,
  );
  await update(db, "recommendations", { task_id: task.id, status: "in_progress", updated_at: nowIso() }, "id = ?", [recId]);
  return { task, created: true };
}

const SEV_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** Converts open issues at or above a severity into tasks, skipping issues already tracked. */
export async function syncIssuesToTasks(db: Db, projectId: number, opts: { minSeverity?: string; createdBy: number | null; issueIds?: number[] }): Promise<{ created: number; skipped: number; taskIds: number[] }> {
  const maxRank = SEV_RANK[opts.minSeverity ?? "high"] ?? 1;
  let rows: IssueRow[];
  if (opts.issueIds?.length) {
    rows = [];
    for (const id of opts.issueIds) {
      const r = await db.get<IssueRow>("SELECT * FROM issues WHERE id = ? AND project_id = ?", [id, projectId]);
      if (r) rows.push(r);
    }
  } else {
    rows = await db.all<IssueRow>("SELECT * FROM issues WHERE project_id = ? AND status IN ('open', 'in_progress')", [projectId]);
    rows = rows.filter((r) => (SEV_RANK[r.severity] ?? 9) <= maxRank);
  }
  let created = 0;
  let skipped = 0;
  const taskIds: number[] = [];
  for (const issue of rows) {
    const res = await createTaskFromIssue(db, projectId, issue.id, opts.createdBy);
    taskIds.push(res.task.id);
    if (res.created) created++;
    else skipped++;
  }
  return { created, skipped, taskIds };
}

function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    return x.pathname === "/" ? x.hostname : x.pathname.replace(/\/$/, "");
  } catch {
    return u;
  }
}
