"use client";

import { CheckCircle2, Columns3, ExternalLink, LayoutList, ListChecks, ListPlus, MessageSquare, Plus, Search, Sparkles, ThumbsDown, ThumbsUp, Trash2, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { EmptyState, ErrorState, JsonBlock, KeyValue, LoadingBlock, PageHeader, Pagination, QueryState, SeverityBadge, SourceBadge, StatCard, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardHeader, Field, Input, Select, Table, TBody, TD, Textarea, TH, THead, TR } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { useApiQuery, useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import type { Page, Recommendation, Task, User } from "@/lib/types";
import { cn, fmtDate, fmtDateTime, fmtRelative, qs, shortUrl, titleCase } from "@/lib/utils";

const STATUSES = ["todo", "in_progress", "review", "approved", "done", "rejected"] as const;
const PRIORITIES = ["critical", "high", "medium", "low"] as const;
const TEAMS = ["seo", "content", "development", "design", "marketing", "management"] as const;

type TaskList = Page<Task> & { byStatus: Record<string, number> };

// ====================================================================== create dialog
function CreateTaskDialog({ open, onOpenChange, users }: { open: boolean; onOpenChange: (o: boolean) => void; users: User[] }) {
  const [form, setForm] = useState({ title: "", description: "", priority: "medium", team: "seo", assigneeId: "", dueDate: "", url: "", requireApproval: false });
  const create = useProjectMutation<Record<string, unknown>, Task>("post", "/tasks", {
    success: (t) => `Task #${t.id} created`,
    onSuccess: () => {
      onOpenChange(false);
      setForm({ title: "", description: "", priority: "medium", team: "seo", assigneeId: "", dueDate: "", url: "", requireApproval: false });
    },
  });
  const set = (k: keyof typeof form, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>Assign SEO work to a team member or team.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3 md:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate({
              title: form.title,
              description: form.description || null,
              priority: form.priority,
              team: form.team || null,
              assigneeId: form.assigneeId ? Number(form.assigneeId) : null,
              dueDate: form.dueDate || null,
              url: form.url || null,
              approvalStatus: form.requireApproval ? "pending" : "not_required",
            });
          }}
        >
          <Field label="Title" className="md:col-span-2">
            <Input value={form.title} onChange={(e) => set("title", e.target.value)} required maxLength={300} />
          </Field>
          <Field label="Description" className="md:col-span-2">
            <Textarea value={form.description} onChange={(e) => set("description", e.target.value)} rows={4} />
          </Field>
          <Field label="Priority">
            <Select value={form.priority} onChange={(e) => set("priority", e.target.value)}>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {titleCase(p)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Team">
            <Select value={form.team} onChange={(e) => set("team", e.target.value)}>
              {TEAMS.map((t) => (
                <option key={t} value={t}>
                  {titleCase(t)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Assignee">
            <Select value={form.assigneeId} onChange={(e) => set("assigneeId", e.target.value)}>
              <option value="">Unassigned</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Due date">
            <Input type="date" value={form.dueDate} onChange={(e) => set("dueDate", e.target.value)} />
          </Field>
          <Field label="Related URL" className="md:col-span-2">
            <Input type="url" value={form.url} onChange={(e) => set("url", e.target.value)} placeholder="https://premierpayfast.com/…" />
          </Field>
          <label className="flex items-center gap-2 text-sm md:col-span-2">
            <input type="checkbox" checked={form.requireApproval} onChange={(e) => set("requireApproval", e.target.checked)} />
            Requires manager approval before it can be completed
          </label>
          <DialogFooter className="md:col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending}>
              <Plus /> Create task
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ====================================================================== task detail
interface TaskDetail {
  task: Task;
  comments: Array<{ id: number; body: string; user_name: string | null; created_at: string }>;
  history: Array<{ id: number; field: string; old_value: string | null; new_value: string | null; user_name: string | null; created_at: string }>;
  issue: { id: number; issue_type: string; severity: string; status: string; url: string | null; title: string } | null;
}

function TaskSheet({ taskId, onClose, users }: { taskId: number | null; onClose: () => void; users: User[] }) {
  const { can } = useSession();
  const q = useProjectQuery<TaskDetail>(taskId ? `/tasks/${taskId}` : null);
  const patch = useProjectMutation<Record<string, unknown>>("patch", `/tasks/${taskId}`, { success: "Task updated" });
  const comment = useProjectMutation<{ body: string }>("post", `/tasks/${taskId}/comments`, { success: "Comment added", onSuccess: () => setBody("") });
  const del = useProjectMutation<undefined>("del", `/tasks/${taskId}`, { success: "Task deleted", onSuccess: onClose });
  const [body, setBody] = useState("");
  const d = q.data;
  const t = d?.task;
  const editable = can("write");

  return (
    <Sheet
      open={taskId !== null}
      onOpenChange={(o) => !o && onClose()}
      title={t ? `#${t.id} · ${t.title}` : "Task"}
      description={t ? `Created ${fmtDateTime(t.createdAt)}${t.sourceType ? ` · from ${titleCase(t.sourceType)}` : ""}` : undefined}
      footer={
        t && can("manage") ? (
          <Button variant="ghost" className="mr-auto text-destructive" onClick={() => del.mutate(undefined)} loading={del.isPending}>
            <Trash2 /> Delete
          </Button>
        ) : null
      }
    >
      {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorState error={q.error} /> : t && d ? (
        <div className="space-y-5 text-sm">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Status">
              <Select value={t.status} disabled={!editable} onChange={(e) => patch.mutate({ status: e.target.value })}>
                {STATUSES.map((s) => (
                  <option key={s} value={s} disabled={s === "approved" && !can("manage")}>
                    {titleCase(s)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Priority">
              <Select value={t.priority} disabled={!editable} onChange={(e) => patch.mutate({ priority: e.target.value })}>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {titleCase(p)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Team">
              <Select value={t.team ?? ""} disabled={!editable} onChange={(e) => patch.mutate({ team: e.target.value || null })}>
                <option value="">None</option>
                {TEAMS.map((x) => (
                  <option key={x} value={x}>
                    {titleCase(x)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Assignee">
              <Select value={t.assigneeId ?? ""} disabled={!editable} onChange={(e) => patch.mutate({ assigneeId: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Unassigned</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Due date">
              <Input type="date" disabled={!editable} value={t.dueDate ?? ""} onChange={(e) => patch.mutate({ dueDate: e.target.value || null })} />
            </Field>
            <Field label="Approval">
              <div className="flex h-9 items-center gap-2">
                <StatusBadge status={t.approvalStatus} />
                {t.approvalStatus === "not_required" && editable ? (
                  <Button size="sm" variant="ghost" onClick={() => patch.mutate({ approvalStatus: "pending" })}>
                    Request approval
                  </Button>
                ) : null}
              </div>
            </Field>
          </div>

          {t.approvalStatus === "pending" && can("manage") ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
              <span className="mr-auto text-xs">This task is awaiting your approval.</span>
              <Button size="sm" onClick={() => patch.mutate({ approvalStatus: "approved" })}>
                <ThumbsUp /> Approve
              </Button>
              <Button size="sm" variant="outline" onClick={() => patch.mutate({ approvalStatus: "rejected" })}>
                <ThumbsDown /> Reject
              </Button>
            </div>
          ) : null}

          {t.description ? (
            <section>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Description</h4>
              <p className="whitespace-pre-wrap">{t.description}</p>
            </section>
          ) : null}
          {t.recommendedFix ? (
            <section>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recommended fix</h4>
              <JsonBlock value={t.recommendedFix} />
            </section>
          ) : null}
          <KeyValue
            items={[
              ["URL", t.url ? <a href={t.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 break-all text-primary hover:underline">{t.url} <ExternalLink className="h-3 w-3" /></a> : "—"],
              ["Linked issue", d.issue ? <Link href={`/technical-audit?issue=${d.issue.id}`} className="text-primary hover:underline">#{d.issue.id} · {d.issue.title} ({titleCase(d.issue.status)})</Link> : "—"],
              ["Completed", fmtDateTime(t.completedAt)],
              ["Updated", fmtDateTime(t.updatedAt)],
            ]}
          />
          {Object.keys(t.evidence ?? {}).length ? (
            <section>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Evidence</h4>
              <JsonBlock value={t.evidence} />
            </section>
          ) : null}

          <section>
            <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Comments ({d.comments.length})</h4>
            <div className="space-y-2">
              {d.comments.map((c) => (
                <div key={c.id} className="rounded-md border bg-muted/30 p-2.5">
                  <div className="mb-0.5 text-[11px] text-muted-foreground">
                    <span className="font-medium text-foreground">{c.user_name ?? "System"}</span> · {fmtRelative(c.created_at)}
                  </div>
                  <p className="whitespace-pre-wrap text-sm">{c.body}</p>
                </div>
              ))}
            </div>
            {editable ? (
              <form
                className="mt-2 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (body.trim()) comment.mutate({ body: body.trim() });
                }}
              >
                <Textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add a comment…" />
                <Button type="submit" size="sm" loading={comment.isPending} className="self-end">
                  <MessageSquare /> Post
                </Button>
              </form>
            ) : null}
          </section>

          <section>
            <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">History</h4>
            <ol className="space-y-1.5 border-l pl-3 text-xs">
              {d.history.map((h) => (
                <li key={h.id}>
                  <span className="text-muted-foreground">{fmtDateTime(h.created_at)}</span> · <span className="font-medium">{h.user_name ?? "System"}</span> changed <span className="font-medium">{titleCase(h.field)}</span>
                  {h.old_value !== null ? ` from “${h.old_value}”` : ""} to “{h.new_value ?? "—"}”
                </li>
              ))}
              {d.history.length === 0 ? <li className="text-muted-foreground">No changes yet.</li> : null}
            </ol>
          </section>
        </div>
      ) : null}
    </Sheet>
  );
}

// ====================================================================== board / table
function Board({ items, onOpen }: { items: Task[]; onOpen: (id: number) => void }) {
  const cols = STATUSES.filter((s) => s !== "rejected");
  return (
    <div className="grid gap-3 overflow-x-auto pb-2 md:grid-cols-5" style={{ minWidth: 900 }}>
      {cols.map((s) => {
        const list = items.filter((t) => t.status === s);
        return (
          <div key={s} className="flex flex-col rounded-lg bg-muted/40 p-2">
            <div className="mb-2 flex items-center justify-between px-1 text-xs font-semibold">
              {titleCase(s)}
              <span className="text-muted-foreground tabular">{list.length}</span>
            </div>
            <div className="flex flex-col gap-2">
              {list.map((t) => (
                <button key={t.id} onClick={() => onOpen(t.id)} className="rounded-md border bg-card p-2.5 text-left shadow-sm transition hover:border-primary/40">
                  <div className="mb-1.5 flex items-center gap-1.5">
                    <SeverityBadge severity={t.priority} />
                    {t.approvalStatus === "pending" ? <Badge variant="warning">Approval</Badge> : null}
                  </div>
                  <div className="line-clamp-3 text-xs font-medium leading-snug">{t.title}</div>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>{t.assigneeName ?? (t.team ? titleCase(t.team) : "Unassigned")}</span>
                    <span className="flex items-center gap-2">
                      {t.commentsCount ? (
                        <span className="inline-flex items-center gap-0.5">
                          <MessageSquare className="h-3 w-3" />
                          {t.commentsCount}
                        </span>
                      ) : null}
                      {t.dueDate ? <span className={cn(t.dueDate < new Date().toISOString().slice(0, 10) && t.status !== "done" && "text-red-600 dark:text-red-400")}>{fmtDate(t.dueDate)}</span> : null}
                    </span>
                  </div>
                </button>
              ))}
              {list.length === 0 ? <div className="rounded-md border border-dashed p-3 text-center text-[11px] text-muted-foreground">Empty</div> : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TasksView({ users, onOpen }: { users: User[]; onOpen: (id: number) => void }) {
  const [view, setView] = useState<"board" | "table">("board");
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [team, setTeam] = useState("");
  const [assignee, setAssignee] = useState("");
  const [approval, setApproval] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [status, priority, team, assignee, approval, search]);
  const q = useProjectQuery<TaskList>(`/tasks${qs({ status, priority, team, assigneeId: assignee, approvalStatus: approval, q: search, page: view === "board" ? 1 : page, pageSize: view === "board" ? 200 : 50 })}`);

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search tasks" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select className="w-36" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {titleCase(s)}
            </option>
          ))}
        </Select>
        <Select className="w-32" value={priority} onChange={(e) => setPriority(e.target.value)} aria-label="Priority">
          <option value="">All priorities</option>
          {PRIORITIES.map((s) => (
            <option key={s} value={s}>
              {titleCase(s)}
            </option>
          ))}
        </Select>
        <Select className="w-36" value={team} onChange={(e) => setTeam(e.target.value)} aria-label="Team">
          <option value="">All teams</option>
          {TEAMS.map((s) => (
            <option key={s} value={s}>
              {titleCase(s)}
            </option>
          ))}
        </Select>
        <Select className="w-36" value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Assignee">
          <option value="">Any assignee</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </Select>
        <Select className="w-40" value={approval} onChange={(e) => setApproval(e.target.value)} aria-label="Approval">
          <option value="">Any approval state</option>
          <option value="pending">Awaiting approval</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
        </Select>
        <div className="flex rounded-md border p-0.5">
          <Button size="sm" variant={view === "board" ? "secondary" : "ghost"} onClick={() => setView("board")} aria-label="Board view">
            <Columns3 />
          </Button>
          <Button size="sm" variant={view === "table" ? "secondary" : "ghost"} onClick={() => setView("table")} aria-label="Table view">
            <LayoutList />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            data.items.length === 0 ? (
              <EmptyState icon={ListChecks} title="No tasks match" description="Create a task, or convert audit issues and recommendations into tasks." />
            ) : view === "board" ? (
              <Board items={data.items} onOpen={onOpen} />
            ) : (
              <>
                <Table>
                  <THead>
                    <TR>
                      <TH>#</TH>
                      <TH>Priority</TH>
                      <TH>Title</TH>
                      <TH>Status</TH>
                      <TH>Approval</TH>
                      <TH>Team</TH>
                      <TH>Assignee</TH>
                      <TH>Due</TH>
                      <TH>Source</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {data.items.map((t) => (
                      <TR key={t.id} className="cursor-pointer" onClick={() => onOpen(t.id)}>
                        <TD className="tabular text-xs">{t.id}</TD>
                        <TD>
                          <SeverityBadge severity={t.priority} />
                        </TD>
                        <TD className="max-w-[340px]">
                          <div className="truncate font-medium">{t.title}</div>
                          {t.url ? <div className="truncate text-[11px] text-muted-foreground">{shortUrl(t.url)}</div> : null}
                        </TD>
                        <TD>
                          <StatusBadge status={t.status} />
                        </TD>
                        <TD>
                          <StatusBadge status={t.approvalStatus} />
                        </TD>
                        <TD className="text-xs">{titleCase(t.team)}</TD>
                        <TD className="text-xs">{t.assigneeName ?? "—"}</TD>
                        <TD className="whitespace-nowrap text-xs">{fmtDate(t.dueDate)}</TD>
                        <TD className="text-xs text-muted-foreground">{titleCase(t.sourceType ?? "manual")}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
              </>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== recommendations
function RecommendationsView({ onOpenTask }: { onOpenTask: (id: number) => void }) {
  const { can } = useSession();
  const [status, setStatus] = useState("");
  const [module, setModule] = useState("");
  const [page, setPage] = useState(1);
  const q = useProjectQuery<Page<Recommendation>>(`/recommendations${qs({ status, module, page, pageSize: 25 })}`);
  const patch = useProjectMutation<{ id: number; status: string }>("patch", (v) => `/recommendations/${v.id}`, { success: "Recommendation updated", body: (v) => ({ status: v.status }) });
  const toTask = useProjectMutation<number, { task: Task; created: boolean }>("post", (id) => `/recommendations/${id}/task`, {
    success: (r) => (r.created ? `Task #${r.task.id} created` : `Already linked to task #${r.task.id}`),
    body: () => ({}),
  });

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-2">
        <Select className="w-40" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Status">
          <option value="">Open + in progress</option>
          <option value="resolved">Resolved</option>
          <option value="ignored">Ignored</option>
          <option value="all">All</option>
        </Select>
        <Select className="w-44" value={module} onChange={(e) => { setModule(e.target.value); setPage(1); }} aria-label="Module">
          <option value="">All modules</option>
          {["technical", "gsc", "ga4", "keywords", "ranks", "competitors", "content", "backlinks", "performance", "ai-visibility"].map((m) => (
            <option key={m} value={m}>
              {titleCase(m)}
            </option>
          ))}
        </Select>
        <p className="text-xs text-muted-foreground">Each recommendation lists its evidence. “Verified” means it comes directly from measured data; AI suggestions are labelled as hypotheses.</p>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            data.items.length === 0 ? (
              <EmptyState icon={Sparkles} title="No recommendations" description="Recommendations appear after audits, syncs and scheduled analyses run." />
            ) : (
              <>
                <div className="divide-y">
                  {data.items.map((r) => (
                    <div key={r.id} className="py-3">
                      <div className="flex flex-wrap items-start gap-2">
                        <SeverityBadge severity={r.priority} />
                        <span className="flex-1 text-sm font-medium">{r.title}</span>
                        <StatusBadge status={r.status} />
                      </div>
                      {r.detail ? <p className="mt-1 text-xs text-muted-foreground">{r.detail}</p> : null}
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Badge variant="outline">{titleCase(r.module)}</Badge>
                        <SourceBadge source={r.confidence === "verified" ? "verified" : r.confidence} />
                        {r.expected_impact ? <span className="text-[11px] text-muted-foreground">Expected impact: {r.expected_impact}</span> : null}
                        {Object.keys(r.evidence ?? {}).length ? (
                          <details className="w-full text-xs">
                            <summary className="cursor-pointer text-muted-foreground">Evidence</summary>
                            <JsonBlock value={r.evidence} className="mt-1" />
                          </details>
                        ) : null}
                      </div>
                      {can("write") && (r.status === "open" || r.status === "in_progress") ? (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {r.task_id ? (
                            <Button size="sm" variant="outline" onClick={() => onOpenTask(Number(r.task_id))}>
                              Task #{r.task_id}
                            </Button>
                          ) : (
                            <Button size="sm" variant="outline" onClick={() => toTask.mutate(r.id)} loading={toTask.isPending && toTask.variables === r.id}>
                              <ListPlus /> Create task
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" onClick={() => patch.mutate({ id: r.id, status: "resolved" })}>
                            <CheckCircle2 /> Mark resolved
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => patch.mutate({ id: r.id, status: "ignored" })}>
                            <XCircle /> Dismiss
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
                <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
              </>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== page
function TasksPage() {
  const router = useRouter();
  const params = useSearchParams();
  const { can } = useSession();
  const [tab, setTab] = useState(params.get("tab") === "recommendations" ? "recommendations" : "tasks");
  const [taskId, setTaskId] = useState<number | null>(params.get("task") ? Number(params.get("task")) : null);
  const [creating, setCreating] = useState(false);
  const users = useApiQuery<{ items: User[] }>("/users", { staleTime: 300_000 });
  const counts = useProjectQuery<TaskList>("/tasks?pageSize=1");
  const recs = useProjectQuery<Page<Recommendation>>("/recommendations?pageSize=1");
  const userList = (users.data?.items ?? []).filter((u) => u.isActive !== false);

  const openTask = (id: number | null) => {
    setTaskId(id);
    router.replace(id ? `/tasks?task=${id}` : `/tasks${tab === "recommendations" ? "?tab=recommendations" : ""}`, { scroll: false });
  };
  const bs = counts.data?.byStatus ?? {};

  return (
    <div>
      <PageHeader
        icon={ListChecks}
        title="Tasks & Recommendations"
        description="Assign SEO work to teams, track progress and approvals, and turn audit findings and recommendations into tasks without duplicates."
        actions={
          can("write") ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus /> New task
            </Button>
          ) : null
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-5">
        <StatCard label="To do" value={bs.todo ?? 0} loading={counts.isLoading} />
        <StatCard label="In progress" value={bs.in_progress ?? 0} loading={counts.isLoading} />
        <StatCard label="In review" value={bs.review ?? 0} loading={counts.isLoading} />
        <StatCard label="Done" value={bs.done ?? 0} loading={counts.isLoading} />
        <StatCard label="Open recommendations" value={recs.data?.total ?? 0} loading={recs.isLoading} />
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="tasks">
            <ListChecks /> Tasks
          </TabsTrigger>
          <TabsTrigger value="recommendations">
            <Sparkles /> Recommendations
          </TabsTrigger>
        </TabsList>
        <TabsContent value="tasks">
          <TasksView users={userList} onOpen={openTask} />
        </TabsContent>
        <TabsContent value="recommendations">
          <RecommendationsView onOpenTask={openTask} />
        </TabsContent>
      </Tabs>
      <CreateTaskDialog open={creating} onOpenChange={setCreating} users={userList} />
      <TaskSheet taskId={taskId} onClose={() => openTask(null)} users={userList} />
    </div>
  );
}

export default function Page_() {
  return (
    <Suspense fallback={<LoadingBlock rows={8} />}>
      <TasksPage />
    </Suspense>
  );
}
