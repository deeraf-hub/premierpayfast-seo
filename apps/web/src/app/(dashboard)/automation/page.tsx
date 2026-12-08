"use client";

import { Bell, Clock, Pencil, Play, Workflow } from "lucide-react";
import { useState } from "react";
import { EmptyState, ErrorState, JsonBlock, KeyValue, LoadingBlock, PageHeader, Pagination, QueryState, StatCard, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, TH, THead, TR } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Tooltip } from "@/components/ui/tooltip";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import type { Job, JobRun, Page } from "@/lib/types";
import { fmtDateTime, fmtDuration, fmtRelative, qs, titleCase } from "@/lib/utils";

interface JobsResp {
  items: Job[];
  scheduler: { enabled: boolean; timezone: string; timers: number; running: string[] };
}

function EditJobDialog({ job, onClose }: { job: Job | null; onClose: () => void }) {
  const [cron, setCron] = useState(job?.cron ?? "");
  const [tz, setTz] = useState(job?.timezone ?? "Asia/Karachi");
  const save = useProjectMutation<Record<string, unknown>>("patch", `/jobs/${job?.key}`, { success: "Schedule updated", onSuccess: onClose });
  return (
    <Dialog open={!!job} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit schedule — {job?.name}</DialogTitle>
          <DialogDescription>Five-field cron expression (minute hour day-of-month month day-of-week), evaluated in the selected timezone.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Field label="Cron expression" help="Examples: 0 9 * * * (daily 09:00) · 0 10 * * 1 (Mondays 10:00) · 0 9 1 * * (1st of month 09:00)">
            <Input value={cron} onChange={(e) => setCron(e.target.value)} className="font-mono" />
          </Field>
          <Field label="Timezone">
            <Input value={tz} onChange={(e) => setTz(e.target.value)} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate({ cron, timezone: tz })}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RunSheet({ runId, onClose }: { runId: number | null; onClose: () => void }) {
  const q = useProjectQuery<JobRun>(runId ? `/job-runs/${runId}` : null, {
    refetchInterval: (query) => ((query.state.data as JobRun | undefined)?.status === "running" ? 2000 : false),
  });
  const r = q.data;
  return (
    <Sheet open={runId !== null} onOpenChange={(o) => !o && onClose()} title={r ? `Run #${r.id} · ${titleCase(r.job_key)}` : "Job run"} description={r ? `${titleCase(r.trigger)} trigger · attempt ${r.attempt ?? 1}` : undefined}>
      {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorState error={q.error} /> : r ? (
        <div className="space-y-5 text-sm">
          <KeyValue
            items={[
              ["Status", <StatusBadge key="s" status={r.status} />],
              ["Started", fmtDateTime(r.started_at)],
              ["Finished", fmtDateTime(r.finished_at)],
              ["Duration", fmtDuration(r.duration_ms)],
              ["Error", r.error ? <span className="text-destructive">{r.error}</span> : "—"],
            ]}
          />
          <section>
            <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Steps</h4>
            <ol className="space-y-2">
              {(r.steps ?? []).map((s, i) => (
                <li key={i} className="flex items-start gap-2 text-xs">
                  <StatusBadge status={s.status} />
                  <div>
                    <div className="font-medium">{s.name}</div>
                    {s.detail ? <div className="text-muted-foreground">{s.detail}</div> : null}
                  </div>
                </li>
              ))}
              {(r.steps ?? []).length === 0 ? <li className="text-xs text-muted-foreground">No steps recorded.</li> : null}
            </ol>
          </section>
          {Object.keys(r.stats ?? {}).length ? (
            <section>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Stats</h4>
              <JsonBlock value={r.stats} />
            </section>
          ) : null}
          {r.log ? (
            <section>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Log</h4>
              <JsonBlock value={r.log} className="max-h-96" />
            </section>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}

function JobsTable({ jobs, onEdit, onOpenRun }: { jobs: Job[]; onEdit: (j: Job) => void; onOpenRun: (id: number) => void }) {
  const { can } = useSession();
  const toggle = useProjectMutation<{ key: string; isEnabled: boolean }>("patch", (v) => `/jobs/${v.key}`, { success: "Job updated", body: (v) => ({ isEnabled: v.isEnabled }) });
  const run = useProjectMutation<string>("post", (key) => `/jobs/${key}/run`, { success: "Job started — see run history", body: () => ({}) });
  const groups = ["daily", "weekly", "monthly"];
  return (
    <div className="space-y-6">
      {groups.map((g) => {
        const list = jobs.filter((j) => j.group === g);
        if (!list.length) return null;
        return (
          <Card key={g}>
            <CardHeader>
              <CardTitle>{titleCase(g)} jobs</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <THead>
                  <TR>
                    <TH className="w-12">On</TH>
                    <TH>Job</TH>
                    <TH>Schedule</TH>
                    <TH>Needs</TH>
                    <TH>Last run</TH>
                    <TH>Next run</TH>
                    <TH className="text-right">Actions</TH>
                  </TR>
                </THead>
                <TBody>
                  {list.map((j) => (
                    <TR key={j.key}>
                      <TD>
                        <Switch checked={j.isEnabled} disabled={!can("manage")} onCheckedChange={(v) => toggle.mutate({ key: j.key, isEnabled: v })} aria-label={`Enable ${j.name}`} />
                      </TD>
                      <TD className="max-w-[320px]">
                        <div className="font-medium">{j.name}</div>
                        <div className="text-[11px] text-muted-foreground">{j.description}</div>
                      </TD>
                      <TD className="whitespace-nowrap text-xs">
                        <div>{j.humanSchedule}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          {j.cron} · {j.timezone}
                        </div>
                      </TD>
                      <TD>
                        <div className="flex flex-wrap gap-1">
                          {j.providers.length ? j.providers.map((p) => <Badge key={p} variant="outline">{p}</Badge>) : <span className="text-[11px] text-muted-foreground">None</span>}
                        </div>
                      </TD>
                      <TD className="whitespace-nowrap text-xs">
                        {j.isRunning ? (
                          <StatusBadge status="running" />
                        ) : j.lastRun ? (
                          <button className="flex items-center gap-2" onClick={() => onOpenRun(j.lastRun!.id)}>
                            <StatusBadge status={j.lastRun.status} />
                            <span className="text-muted-foreground">{fmtRelative(j.lastRun.started_at)}</span>
                          </button>
                        ) : (
                          <span className="text-muted-foreground">Never</span>
                        )}
                      </TD>
                      <TD className="whitespace-nowrap text-xs" title={fmtDateTime(j.nextRunAt)}>
                        {j.isEnabled ? fmtRelative(j.nextRunAt) : <span className="text-muted-foreground">Disabled</span>}
                      </TD>
                      <TD className="text-right">
                        <div className="flex justify-end gap-1">
                          {can("manage") ? (
                            <Tooltip content="Edit schedule">
                              <Button size="icon-sm" variant="ghost" onClick={() => onEdit(j)} aria-label="Edit schedule">
                                <Pencil />
                              </Button>
                            </Tooltip>
                          ) : null}
                          {can("write") ? (
                            <Button size="sm" variant="outline" disabled={j.isRunning || !j.hasHandler} loading={run.isPending && run.variables === j.key} onClick={() => run.mutate(j.key)}>
                              <Play /> Run now
                            </Button>
                          ) : null}
                        </div>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

function RunsTab({ jobs, onOpenRun }: { jobs: Job[]; onOpenRun: (id: number) => void }) {
  const [key, setKey] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const q = useProjectQuery<Page<JobRun>>(`/job-runs${qs({ key, status, page, pageSize: 50 })}`, { refetchInterval: 10_000 });
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap gap-2">
        <Select className="w-56" value={key} onChange={(e) => { setKey(e.target.value); setPage(1); }} aria-label="Job">
          <option value="">All jobs</option>
          {jobs.map((j) => (
            <option key={j.key} value={j.key}>
              {j.name}
            </option>
          ))}
        </Select>
        <Select className="w-36" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Status">
          <option value="">All statuses</option>
          {["running", "success", "failed", "skipped"].map((s) => (
            <option key={s} value={s}>
              {titleCase(s)}
            </option>
          ))}
        </Select>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            data.items.length === 0 ? (
              <EmptyState icon={Clock} title="No job runs yet" description="Runs appear here when scheduled jobs fire or when you click Run now." />
            ) : (
              <>
                <Table>
                  <THead>
                    <TR>
                      <TH>#</TH>
                      <TH>Job</TH>
                      <TH>Trigger</TH>
                      <TH>Status</TH>
                      <TH>Started</TH>
                      <TH>Duration</TH>
                      <TH>Error / note</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {data.items.map((r) => (
                      <TR key={r.id} className="cursor-pointer" onClick={() => onOpenRun(r.id)}>
                        <TD className="tabular text-xs">{r.id}</TD>
                        <TD className="text-xs font-medium">{jobs.find((j) => j.key === r.job_key)?.name ?? r.job_key}</TD>
                        <TD className="text-xs">{titleCase(r.trigger)}</TD>
                        <TD>
                          <StatusBadge status={r.status} />
                        </TD>
                        <TD className="whitespace-nowrap text-xs">{fmtDateTime(r.started_at)}</TD>
                        <TD className="text-xs tabular">{fmtDuration(r.duration_ms)}</TD>
                        <TD className="max-w-[320px] truncate text-xs text-muted-foreground" title={r.error ?? ""}>
                          {r.error ?? ""}
                        </TD>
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

function NotificationsTab() {
  const [page, setPage] = useState(1);
  const q = useProjectQuery<Page<{ id: number; channel: string; recipient: string | null; subject: string; body: string | null; status: string; error: string | null; created_at: string }>>(`/notifications${qs({ page, pageSize: 25 })}`);
  const read = useProjectMutation<number>("post", (id) => `/notifications/${id}/read`, { body: () => ({}) });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Notifications</CardTitle>
        <CardDescription>Daily digests and failure alerts. Without SMTP configured they are kept here instead of being emailed.</CardDescription>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            data.items.length === 0 ? (
              <EmptyState icon={Bell} title="No notifications" />
            ) : (
              <>
                <div className="divide-y">
                  {data.items.map((n) => (
                    <details key={n.id} className="py-2.5" onToggle={(e) => (e.currentTarget.open && n.status !== "read" ? read.mutate(n.id) : undefined)}>
                      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm">
                        <StatusBadge status={n.status} />
                        <Badge variant="outline">{n.channel}</Badge>
                        <span className="flex-1 truncate font-medium">{n.subject}</span>
                        <span className="text-xs text-muted-foreground">{fmtRelative(n.created_at)}</span>
                      </summary>
                      {n.body ? <JsonBlock value={n.body} className="mt-2" /> : null}
                      {n.error ? <p className="mt-1 text-xs text-destructive">{n.error}</p> : null}
                    </details>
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

export default function AutomationPage() {
  const q = useProjectQuery<JobsResp>("/jobs", { refetchInterval: 15_000 });
  const [editing, setEditing] = useState<Job | null>(null);
  const [runId, setRunId] = useState<number | null>(null);

  if (q.isLoading) return <LoadingBlock rows={8} />;
  if (q.error || !q.data) return <ErrorState error={q.error} />;
  const jobs = q.data.items;
  const sched = q.data.scheduler;
  const failed = jobs.filter((j) => j.lastRun?.status === "failed").length;
  const next = jobs.filter((j) => j.isEnabled && j.nextRunAt).sort((a, b) => String(a.nextRunAt).localeCompare(String(b.nextRunAt)))[0];

  return (
    <div>
      <PageHeader
        icon={Workflow}
        title="Automation Center"
        description="Daily, weekly and monthly SEO jobs in Asia/Karachi time, with retries, run logs, quota and spending limits, and failure notifications. Jobs whose integration is not connected are skipped, not failed."
      />
      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatCard label="Scheduler" value={sched.enabled ? "Running" : "Disabled"} sub={`${sched.timers} timers · ${sched.timezone}`} />
        <StatCard label="Enabled jobs" value={`${jobs.filter((j) => j.isEnabled).length} / ${jobs.length}`} />
        <StatCard label="Next job" value={next ? fmtRelative(next.nextRunAt) : "—"} sub={next?.name} />
        <StatCard label="Failed on last run" value={failed} sub={failed ? "Open the run for details" : "All recent runs healthy"} />
      </div>
      <Tabs defaultValue="jobs">
        <TabsList>
          <TabsTrigger value="jobs">Jobs</TabsTrigger>
          <TabsTrigger value="runs">Run history</TabsTrigger>
          <TabsTrigger value="notifications">Notifications</TabsTrigger>
        </TabsList>
        <TabsContent value="jobs">
          <JobsTable jobs={jobs} onEdit={setEditing} onOpenRun={setRunId} />
        </TabsContent>
        <TabsContent value="runs">
          <RunsTab jobs={jobs} onOpenRun={setRunId} />
        </TabsContent>
        <TabsContent value="notifications">
          <NotificationsTab />
        </TabsContent>
      </Tabs>
      {editing ? <EditJobDialog key={editing.key} job={editing} onClose={() => setEditing(null)} /> : null}
      <RunSheet runId={runId} onClose={() => setRunId(null)} />
    </div>
  );
}
