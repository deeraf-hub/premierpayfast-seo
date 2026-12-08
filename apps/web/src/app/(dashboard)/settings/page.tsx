"use client";

import { Building2, KeyRound, Plus, Save, ScrollText, Settings, ShieldCheck, UserPlus, Users, Wallet } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { EmptyState, JsonBlock, KeyValue, LoadingBlock, PageHeader, Pagination, QueryState, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Progress, Select, Table, TBody, TD, Textarea, TH, THead, TR } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { useApiMutation, useApiQuery, useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import type { Page, Project, User } from "@/lib/types";
import { fmtDateTime, fmtNum, fmtRelative, qs, titleCase } from "@/lib/utils";

const ROLES = ["admin", "manager", "seo", "content", "developer", "designer", "viewer"] as const;
const TEAMS = ["seo", "content", "development", "design", "marketing", "management"] as const;

const ROLE_HELP: Record<string, string> = {
  admin: "Full access including credentials, users and budgets",
  manager: "Approves content and tasks, edits schedules and projects",
  seo: "Runs audits and syncs, manages keywords and tasks",
  content: "Creates and edits content drafts and calendar items",
  developer: "Works technical tasks",
  designer: "Works design tasks",
  viewer: "Read-only access",
};

// ====================================================================== project
function ProjectTab() {
  const { project, can } = useSession();
  const s = project.settings as Record<string, unknown>;
  const [name, setName] = useState(project.name);
  const [baseUrl, setBaseUrl] = useState(project.baseUrl);
  const [timezone, setTimezone] = useState(project.timezone);
  const [brandTerms, setBrandTerms] = useState(project.brandTerms.join(", "));
  const [keyPages, setKeyPages] = useState(((s.keyPages as string[]) ?? []).join("\n"));
  const [crawler, setCrawler] = useState(JSON.stringify(s.crawler ?? {}, null, 2));
  const [jsonError, setJsonError] = useState<string | null>(null);
  const save = useApiMutation<Record<string, unknown>>("patch", `/projects/${project.id}`, { success: "Project settings saved" });
  const disabled = !can("manage");

  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Project</CardTitle>
          <CardDescription>Website and locale settings used by every module.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <Field label="Name">
            <Input value={name} disabled={disabled} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Base URL" help="The canonical origin crawled and reported on.">
            <Input value={baseUrl} disabled={disabled} onChange={(e) => setBaseUrl(e.target.value)} />
          </Field>
          <Field label="Timezone" help="Used for schedules, reporting periods and dates.">
            <Input value={timezone} disabled={disabled} onChange={(e) => setTimezone(e.target.value)} />
          </Field>
          <Field label="Brand terms" help="Comma-separated. Used to separate branded and non-branded keywords.">
            <Input value={brandTerms} disabled={disabled} onChange={(e) => setBrandTerms(e.target.value)} />
          </Field>
          <Field label="Key pages" help="One path per line. Monitored for performance, URL inspection and reports.">
            <Textarea rows={6} value={keyPages} disabled={disabled} onChange={(e) => setKeyPages(e.target.value)} className="font-mono text-xs" />
          </Field>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Crawler settings</CardTitle>
          <CardDescription>JSON overrides: maxPages, concurrency, delayMs, timeoutMs, excludePatterns, stagingHosts, checkExternalLinks, checkImages, spellCheck.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <Textarea rows={16} value={crawler} disabled={disabled} onChange={(e) => setCrawler(e.target.value)} className="font-mono text-xs" spellCheck={false} />
          {jsonError ? <p className="text-xs text-destructive">{jsonError}</p> : null}
          <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            Read-only mode is enforced: the platform never writes to the live website or its CMS.
          </div>
        </CardContent>
      </Card>
      {!disabled ? (
        <div className="xl:col-span-2">
          <Button
            loading={save.isPending}
            onClick={() => {
              let crawlerObj: unknown;
              try {
                crawlerObj = JSON.parse(crawler || "{}");
                setJsonError(null);
              } catch {
                setJsonError("Crawler settings must be valid JSON");
                return;
              }
              save.mutate({
                name,
                baseUrl,
                timezone,
                brandTerms: brandTerms.split(",").map((x) => x.trim()).filter(Boolean),
                settings: { keyPages: keyPages.split("\n").map((x) => x.trim()).filter(Boolean), crawler: crawlerObj },
              });
            }}
          >
            <Save /> Save project settings
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// ====================================================================== projects (multi-client)
function ProjectsTab() {
  const { projects, can, setProjectId, projectId } = useSession();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", baseUrl: "", timezone: "Asia/Karachi" });
  const create = useApiMutation<Record<string, unknown>, Project>("post", "/projects", {
    success: (p) => `Project ${p.name} created`,
    onSuccess: () => {
      setOpen(false);
      setForm({ name: "", baseUrl: "", timezone: "Asia/Karachi" });
    },
  });
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <div>
          <CardTitle>Projects</CardTitle>
          <CardDescription>Each project is an isolated website or client with its own data, credentials, jobs and tasks.</CardDescription>
        </div>
        {can("manage") ? (
          <Button size="sm" onClick={() => setOpen(true)}>
            <Plus /> New project
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        <Table>
          <THead>
            <TR>
              <TH>Name</TH>
              <TH>Domain</TH>
              <TH>Timezone</TH>
              <TH>Created</TH>
              <TH />
            </TR>
          </THead>
          <TBody>
            {projects.map((p) => (
              <TR key={p.id}>
                <TD className="font-medium">{p.name}</TD>
                <TD className="text-xs">{p.domain}</TD>
                <TD className="text-xs">{p.timezone}</TD>
                <TD className="text-xs">{fmtDateTime(p.createdAt)}</TD>
                <TD className="text-right">
                  {p.id === projectId ? (
                    <Badge>Current</Badge>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => setProjectId(p.id)}>
                      Switch
                    </Button>
                  )}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>Creates an empty workspace with the default automation schedule. Connect its integrations afterwards.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <Field label="Name">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field label="Base URL">
              <Input value={form.baseUrl} placeholder="https://example.com" onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />
            </Field>
            <Field label="Timezone">
              <Input value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })} />
            </Field>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button loading={create.isPending} onClick={() => create.mutate(form)}>
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ====================================================================== users
function UsersTab() {
  const { can, user: me } = useSession();
  const q = useApiQuery<{ items: User[] }>("/users");
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", role: "seo", team: "seo", password: "" });
  const create = useApiMutation<Record<string, unknown>>("post", "/users", {
    success: "User created — they must change the password at first sign-in",
    onSuccess: () => {
      setOpen(false);
      setForm({ name: "", email: "", role: "seo", team: "seo", password: "" });
    },
  });
  const patch = useApiMutation<{ id: number; data: Record<string, unknown> }>("patch", (v) => `/users/${v.id}`, { success: "User updated", body: (v) => v.data });
  const admin = can("admin");

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <div>
          <CardTitle>Users & roles</CardTitle>
          <CardDescription>Role-based access control. Teams are used for task assignment.</CardDescription>
        </div>
        {admin ? (
          <Button size="sm" onClick={() => setOpen(true)}>
            <UserPlus /> Add user
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) => (
            <Table>
              <THead>
                <TR>
                  <TH>Name</TH>
                  <TH>Email</TH>
                  <TH>Role</TH>
                  <TH>Team</TH>
                  <TH>Last sign-in</TH>
                  <TH>Status</TH>
                </TR>
              </THead>
              <TBody>
                {data.items.map((u) => (
                  <TR key={u.id}>
                    <TD className="font-medium">{u.name}</TD>
                    <TD className="text-xs">{u.email}</TD>
                    <TD>
                      {admin && u.id !== me.id ? (
                        <Select className="h-8 w-32 text-xs" value={u.role} onChange={(e) => patch.mutate({ id: u.id, data: { role: e.target.value } })} title={ROLE_HELP[u.role]}>
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {titleCase(r)}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <Badge variant="secondary">{titleCase(u.role)}</Badge>
                      )}
                    </TD>
                    <TD>
                      {admin ? (
                        <Select className="h-8 w-32 text-xs" value={u.team ?? ""} onChange={(e) => patch.mutate({ id: u.id, data: { team: e.target.value || null } })}>
                          <option value="">None</option>
                          {TEAMS.map((t) => (
                            <option key={t} value={t}>
                              {titleCase(t)}
                            </option>
                          ))}
                        </Select>
                      ) : (
                        <span className="text-xs">{titleCase(u.team)}</span>
                      )}
                    </TD>
                    <TD className="text-xs text-muted-foreground">{fmtRelative(u.lastLoginAt ?? null)}</TD>
                    <TD>
                      {admin && u.id !== me.id ? (
                        <Button size="sm" variant="ghost" onClick={() => patch.mutate({ id: u.id, data: { isActive: !u.isActive } })}>
                          <StatusBadge status={u.isActive ? "success" : "cancelled"} label={u.isActive ? "Active" : "Deactivated"} />
                        </Button>
                      ) : (
                        <StatusBadge status={u.isActive ? "success" : "cancelled"} label={u.isActive ? "Active" : "Deactivated"} />
                      )}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </QueryState>
        <div className="mt-4 grid gap-1 text-[11px] text-muted-foreground md:grid-cols-2">
          {ROLES.map((r) => (
            <div key={r}>
              <span className="font-medium text-foreground">{titleCase(r)}</span> — {ROLE_HELP[r]}
            </div>
          ))}
        </div>
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add user</DialogTitle>
            <DialogDescription>Share the temporary password through a secure channel. The user must change it at first sign-in.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field label="Email">
              <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </Field>
            <Field label="Role">
              <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {titleCase(r)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Team">
              <Select value={form.team} onChange={(e) => setForm({ ...form, team: e.target.value })}>
                {TEAMS.map((t) => (
                  <option key={t} value={t}>
                    {titleCase(t)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Temporary password" help="At least 10 characters." className="sm:col-span-2">
              <Input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </Field>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button loading={create.isPending} onClick={() => create.mutate({ ...form, email: form.email.trim().toLowerCase() })}>
              Create user
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ====================================================================== account
function AccountTab() {
  const { user } = useSession();
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const change = useApiMutation<Record<string, unknown>>("post", "/auth/change-password", {
    success: "Password changed",
    onSuccess: () => {
      setCur("");
      setNext("");
      setConfirm("");
    },
  });
  const mismatch = confirm.length > 0 && next !== confirm;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Your account</CardTitle>
        </CardHeader>
        <CardContent>
          <KeyValue
            items={[
              ["Name", user.name],
              ["Email", user.email],
              ["Role", titleCase(user.role)],
              ["Team", titleCase(user.team)],
              ["Last sign-in", fmtDateTime(user.lastLoginAt ?? null)],
            ]}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Change password</CardTitle>
          {user.mustChangePassword ? <CardDescription className="text-amber-600 dark:text-amber-400">You are using an initial password. Please change it now.</CardDescription> : null}
        </CardHeader>
        <CardContent>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!mismatch) change.mutate({ currentPassword: cur, newPassword: next });
            }}
          >
            <Field label="Current password">
              <Input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} required />
            </Field>
            <Field label="New password" help="At least 10 characters.">
              <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} minLength={10} required />
            </Field>
            <Field label="Confirm new password">
              <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
            </Field>
            {mismatch ? <p className="text-xs text-destructive">Passwords do not match.</p> : null}
            <Button type="submit" loading={change.isPending} disabled={mismatch}>
              <KeyRound /> Update password
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

// ====================================================================== usage & budgets
interface Usage {
  month: string;
  budgets: Record<string, number>;
  providers: Array<{ provider: string; calls: number; units: number; costUsd: number; budgetUsd: number | null; pctUsed: number | null }>;
}
function UsageTab() {
  const { can } = useSession();
  const q = useProjectQuery<Usage>("/usage");
  const [budgets, setBudgets] = useState<Record<string, string>>({});
  useEffect(() => {
    if (q.data) setBudgets(Object.fromEntries(Object.entries(q.data.budgets).map(([k, v]) => [k, String(v)])));
  }, [q.data]);
  const save = useProjectMutation<Record<string, unknown>>("patch", "/budgets", { success: "Budgets saved" });
  return (
    <QueryState query={q}>
      {(d) => (
        <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
          <Card>
            <CardHeader>
              <CardTitle>API usage — {d.month}</CardTitle>
              <CardDescription>Paid jobs stop making calls once a provider&apos;s monthly budget is reached.</CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <THead>
                  <TR>
                    <TH>Provider</TH>
                    <TH className="text-right">Calls</TH>
                    <TH className="text-right">Units</TH>
                    <TH className="text-right">Spend (USD)</TH>
                    <TH className="w-48">Budget used</TH>
                  </TR>
                </THead>
                <TBody>
                  {d.providers.map((p) => (
                    <TR key={p.provider}>
                      <TD className="font-medium">{p.provider}</TD>
                      <TD className="text-right tabular">{fmtNum(p.calls)}</TD>
                      <TD className="text-right tabular">{fmtNum(p.units)}</TD>
                      <TD className="text-right tabular">{p.costUsd.toFixed(4)}</TD>
                      <TD>
                        {p.budgetUsd ? (
                          <div className="flex items-center gap-2 text-xs">
                            <Progress value={p.pctUsed ?? 0} barClassName={(p.pctUsed ?? 0) >= 90 ? "bg-destructive" : undefined} />
                            <span className="tabular">{p.pctUsed}%</span>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">No budget (free API)</span>
                        )}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Monthly budgets (USD)</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3">
              {["dataforseo", "gemini", "openai", "anthropic"].map((k) => (
                <Field key={k} label={titleCase(k)}>
                  <Input type="number" min={0} step="0.5" disabled={!can("admin")} value={budgets[k] ?? ""} onChange={(e) => setBudgets((b) => ({ ...b, [k]: e.target.value }))} />
                </Field>
              ))}
              {can("admin") ? (
                <Button
                  loading={save.isPending}
                  onClick={() => save.mutate(Object.fromEntries(Object.entries(budgets).filter(([, v]) => v !== "").map(([k, v]) => [k, Number(v)])))}
                >
                  <Wallet /> Save budgets
                </Button>
              ) : null}
            </CardContent>
          </Card>
        </div>
      )}
    </QueryState>
  );
}

// ====================================================================== audit log
function AuditTab() {
  const { projectId } = useSession();
  const [page, setPage] = useState(1);
  const [action, setAction] = useState("");
  const q = useApiQuery<Page<{ id: number; action: string; entity: string | null; entity_id: string | null; user_name: string | null; ip: string | null; details: unknown; created_at: string }>>(
    `/audit-logs${qs({ projectId, action, page, pageSize: 50 })}`,
  );
  return (
    <Card>
      <CardHeader className="flex-row items-center gap-2">
        <Input className="max-w-xs" placeholder="Filter by action prefix, e.g. integration." value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} />
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            data.items.length === 0 ? (
              <EmptyState icon={ScrollText} title="No audit entries" />
            ) : (
              <>
                <Table>
                  <THead>
                    <TR>
                      <TH>When</TH>
                      <TH>User</TH>
                      <TH>Action</TH>
                      <TH>Entity</TH>
                      <TH>Details</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {data.items.map((a) => (
                      <TR key={a.id}>
                        <TD className="whitespace-nowrap text-xs">{fmtDateTime(a.created_at)}</TD>
                        <TD className="text-xs">{a.user_name ?? "System"}</TD>
                        <TD className="font-mono text-xs">{a.action}</TD>
                        <TD className="text-xs">{a.entity ? `${a.entity}${a.entity_id ? ` #${a.entity_id}` : ""}` : "—"}</TD>
                        <TD className="max-w-[360px] truncate font-mono text-[11px] text-muted-foreground" title={a.details ? JSON.stringify(a.details) : ""}>
                          {a.details ? JSON.stringify(a.details) : ""}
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

// ====================================================================== system
function SystemTab() {
  const q = useApiQuery<Record<string, unknown> & { securityWarnings: string[]; pendingModules: string[] }>("/settings/system");
  return (
    <QueryState query={q}>
      {(d) => (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>System</CardTitle>
            </CardHeader>
            <CardContent>
              <KeyValue
                items={[
                  ["Version", String(d.version)],
                  ["Started", fmtDateTime(String(d.startedAt))],
                  ["Node", String(d.node)],
                  ["Environment", String(d.env)],
                  ["Database", JSON.stringify(d.database)],
                  ["Data directory", String(d.dataDir)],
                  ["Read-only mode", "Enabled"],
                  ["Pending modules", d.pendingModules.length ? d.pendingModules.join(", ") : "None"],
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Security warnings</CardTitle>
            </CardHeader>
            <CardContent>
              {d.securityWarnings.length ? (
                <ul className="list-disc space-y-1 pl-5 text-xs text-amber-700 dark:text-amber-300">
                  {d.securityWarnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">No warnings.</p>
              )}
              <h4 className="mb-1 mt-4 text-xs font-semibold">Crawler</h4>
              <JsonBlock value={d.crawler} />
            </CardContent>
          </Card>
        </div>
      )}
    </QueryState>
  );
}

function SettingsPage() {
  const params = useSearchParams();
  const router = useRouter();
  const { can } = useSession();
  const [tab, setTab] = useState(params.get("tab") ?? "project");
  return (
    <div>
      <PageHeader icon={Settings} title="Settings" description="Project configuration, team access, API budgets and audit trail." />
      <Tabs
        value={tab}
        onValueChange={(v) => {
          setTab(v);
          router.replace(`/settings?tab=${v}`, { scroll: false });
        }}
      >
        <TabsList className="flex-wrap">
          <TabsTrigger value="project">
            <Settings /> Project
          </TabsTrigger>
          <TabsTrigger value="projects">
            <Building2 /> Projects
          </TabsTrigger>
          <TabsTrigger value="users">
            <Users /> Users
          </TabsTrigger>
          <TabsTrigger value="account">
            <KeyRound /> Account
          </TabsTrigger>
          <TabsTrigger value="usage">
            <Wallet /> Usage & budgets
          </TabsTrigger>
          {can("manage") ? (
            <TabsTrigger value="audit">
              <ScrollText /> Audit log
            </TabsTrigger>
          ) : null}
          {can("admin") ? (
            <TabsTrigger value="system">
              <ShieldCheck /> System
            </TabsTrigger>
          ) : null}
        </TabsList>
        <TabsContent value="project">
          <ProjectTab />
        </TabsContent>
        <TabsContent value="projects">
          <ProjectsTab />
        </TabsContent>
        <TabsContent value="users">
          <UsersTab />
        </TabsContent>
        <TabsContent value="account">
          <AccountTab />
        </TabsContent>
        <TabsContent value="usage">
          <UsageTab />
        </TabsContent>
        {can("manage") ? (
          <TabsContent value="audit">
            <AuditTab />
          </TabsContent>
        ) : null}
        {can("admin") ? (
          <TabsContent value="system">
            <SystemTab />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}

export default function Page_() {
  return (
    <Suspense fallback={<LoadingBlock rows={8} />}>
      <SettingsPage />
    </Suspense>
  );
}
