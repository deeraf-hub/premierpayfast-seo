"use client";

import { CheckCircle2, Download, Link2, Plus, RefreshCw, ShieldAlert, Sparkles, Undo2, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { BarList, TimeSeriesChart, SERIES } from "@/components/charts";
import { EmptyState, Freshness, KeyValue, NotConnected, PageHeader, Pagination, QueryState, SourceBadge, StatCard, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, TH, THead, TR, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { downloadUrl } from "@/lib/api";
import { useApiQuery, useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { fmtDate, fmtDateTime, fmtNum, qs, shortUrl, titleCase } from "@/lib/utils";

// ====================================================================== types
interface Snapshot {
  id: number;
  checkedAt: string;
  checkDate: string;
  totalBacklinks: number | null;
  referringDomains: number | null;
  newBacklinks: number | null;
  lostBacklinks: number | null;
  brokenBacklinks: number | null;
  dofollow: number | null;
  domainRank: number | null;
  source: string;
}
interface Growth {
  delta: number | null;
  pct: number | null;
}
interface SummaryResp {
  available: boolean;
  configured: boolean;
  message: string | null;
  latest: Snapshot | null;
  previous: Snapshot | null;
  growth: { backlinks: Growth; referringDomains: Growth };
  stored: Record<string, number>;
  pipeline: Record<string, number>;
  dataSource: { lastSyncAt: string | null; lastError: string | null };
  note: string;
}
interface Backlink {
  id: number;
  sourceUrl: string;
  sourceDomain: string;
  targetUrl: string;
  anchor: string | null;
  domainRank: number | null;
  dofollow: boolean;
  firstSeen: string | null;
  lastSeen: string | null;
  status: string;
}
interface PageResp<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
interface Opportunity {
  id: number;
  domain: string;
  name: string | null;
  url: string | null;
  type: string;
  typeLabel: string;
  rationale: string | null;
  contactHint: string | null;
  targetPage: string | null;
  status: string;
  outreachSubject: string | null;
  outreachDraft: string | null;
  draftProvider: string | null;
  approverName: string | null;
  approvedAt: string | null;
  contactedAt: string | null;
  closedAt: string | null;
  notes: string | null;
  metrics: Record<string, unknown>;
  source: string;
  createdAt: string;
  updatedAt: string;
}
interface Policy {
  summary: string;
  allowed: Array<{ type: string; label: string }>;
  prohibited: string[];
  rules: string[];
  statuses: string[];
  transitions: Record<string, string[]>;
}

const STATUS_FLOW = ["identified", "drafted", "approved", "contacted", "won", "lost"];

// ====================================================================== policy panel
function PolicyPanel({ policy }: { policy: Policy | undefined }) {
  return (
    <Card className="border-amber-500/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" /> Link-building policy
        </CardTitle>
        <CardDescription>{policy?.summary ?? "Only legitimate, relevant link building. Outreach is never sent automatically."}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm md:grid-cols-2">
        <div>
          <p className="mb-1 text-xs font-semibold uppercase text-muted-foreground">Not permitted</p>
          <ul className="list-disc space-y-1 pl-5 text-xs">
            {(policy?.prohibited ?? []).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
        <div>
          <p className="mb-1 text-xs font-semibold uppercase text-muted-foreground">Rules</p>
          <ul className="list-disc space-y-1 pl-5 text-xs">
            <li className="font-medium">Outreach is never sent by this platform. A team member sends approved drafts manually from their own mailbox.</li>
            {(policy?.rules ?? []).map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
}

// ====================================================================== backlinks list
function BacklinksTab() {
  const { p } = useSession();
  const [f, setF] = useState({ status: "active", dofollow: "", q: "", domain: "", sort: "-domain_rank" });
  const [page, setPage] = useState(1);
  const params = { ...f, page, pageSize: 50 };
  const q = useProjectQuery<PageResp<Backlink>>(`/backlinks${qs(params)}`);
  const set = (k: keyof typeof f, v: string) => {
    setF((s) => ({ ...s, [k]: v }));
    setPage(1);
  };
  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="flex flex-wrap gap-2">
          <Input placeholder="Search URL or anchor" value={f.q} onChange={(e) => set("q", e.target.value)} className="w-56" />
          <Input placeholder="Referring domain" value={f.domain} onChange={(e) => set("domain", e.target.value)} className="w-44" />
          <Select value={f.status} onChange={(e) => set("status", e.target.value)} className="w-32">
            <option value="active">Active</option>
            <option value="lost">Lost</option>
            <option value="broken">Broken</option>
            <option value="all">All</option>
          </Select>
          <Select value={f.dofollow} onChange={(e) => set("dofollow", e.target.value)} className="w-36">
            <option value="">Follow + nofollow</option>
            <option value="true">Dofollow</option>
            <option value="false">Nofollow</option>
          </Select>
          <Select value={f.sort} onChange={(e) => set("sort", e.target.value)} className="w-40">
            <option value="-domain_rank">Highest rank</option>
            <option value="-first_seen">Newest</option>
            <option value="-last_seen">Last seen</option>
            <option value="source_domain">Domain A-Z</option>
          </Select>
        </div>
        <Button asChild size="sm" variant="outline">
          <a href={downloadUrl(`${p}/backlinks/export.csv${qs({ status: f.status, dofollow: f.dofollow, q: f.q, domain: f.domain })}`)} download>
            <Download /> CSV
          </a>
        </Button>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(d) => (
            <>
              <Table>
                <THead>
                  <TR>
                    <TH>Source</TH>
                    <TH>Target</TH>
                    <TH>Anchor</TH>
                    <TH>Rank</TH>
                    <TH>Type</TH>
                    <TH>First seen</TH>
                    <TH>Status</TH>
                  </TR>
                </THead>
                <TBody>
                  {d.items.map((b) => (
                    <TR key={b.id}>
                      <TD className="max-w-[260px]">
                        <a href={b.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="block truncate font-medium hover:underline" title={b.sourceUrl}>
                          {shortUrl(b.sourceUrl)}
                        </a>
                      </TD>
                      <TD className="max-w-[180px] truncate text-xs" title={b.targetUrl}>
                        {shortUrl(b.targetUrl)}
                      </TD>
                      <TD className="max-w-[180px] truncate text-xs">{b.anchor || <span className="text-muted-foreground">(empty)</span>}</TD>
                      <TD className="tabular">{b.domainRank ?? "—"}</TD>
                      <TD>{b.dofollow ? <Badge variant="info">Dofollow</Badge> : <Badge variant="muted">Nofollow</Badge>}</TD>
                      <TD className="text-xs">{fmtDate(b.firstSeen)}</TD>
                      <TD>
                        <StatusBadge status={b.status} />
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              {!d.items.length ? <EmptyState title="No backlinks match" description="Backlinks appear after a DataForSEO sync." className="mt-4" /> : null}
              <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
            </>
          )}
        </QueryState>
      </CardContent>
    </Card>
  );
}

function DomainsTab() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("active");
  const q = useProjectQuery<PageResp<{ domain: string; links: number; dofollowLinks: number; domainRank: number | null; firstSeen: string | null; lastSeen: string | null }>>(`/backlinks/referring-domains${qs({ status, page, pageSize: 50 })}`);
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <CardTitle>Referring domains</CardTitle>
          <CardDescription>Aggregated from stored links. <SourceBadge source="dataforseo" /></CardDescription>
        </div>
        <Select value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} className="w-32">
          <option value="active">Active</option>
          <option value="lost">Lost</option>
          <option value="all">All</option>
        </Select>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(d) => (
            <>
              <Table>
                <THead>
                  <TR>
                    <TH>Domain</TH>
                    <TH>Links</TH>
                    <TH>Dofollow</TH>
                    <TH>Provider rank</TH>
                    <TH>First seen</TH>
                    <TH>Last seen</TH>
                  </TR>
                </THead>
                <TBody>
                  {d.items.map((r) => (
                    <TR key={r.domain}>
                      <TD className="font-medium">{r.domain}</TD>
                      <TD className="tabular">{fmtNum(r.links)}</TD>
                      <TD className="tabular">{fmtNum(r.dofollowLinks)}</TD>
                      <TD className="tabular">{r.domainRank ?? "—"}</TD>
                      <TD className="text-xs">{fmtDate(r.firstSeen)}</TD>
                      <TD className="text-xs">{fmtDate(r.lastSeen)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              {!d.items.length ? <EmptyState title="No referring domains stored" className="mt-4" /> : null}
              <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
            </>
          )}
        </QueryState>
      </CardContent>
    </Card>
  );
}

const ANCHOR_CLASS_LABEL: Record<string, string> = { branded: "Branded", url: "Naked URL", generic: "Generic", keyword: "Keyword match", empty: "Empty / image", other: "Other" };
const ANCHOR_CLASS_ORDER = ["branded", "url", "generic", "keyword", "other", "empty"];

function AnchorsTab() {
  const q = useProjectQuery<{ available: boolean; source: string; items: Array<{ anchor: string; backlinks: number; referringDomains: number | null; class: string }>; distribution: Record<string, { backlinks: number; share: number | null }>; note: string }>("/backlinks/anchors");
  return (
    <QueryState query={q}>
      {(d) =>
        !d.available ? (
          <EmptyState title="No anchor data yet" description="Anchors appear after a DataForSEO sync." />
        ) : (
          <div className="grid gap-4 md:grid-cols-[1fr_1.4fr]">
            <Card>
              <CardHeader>
                <CardTitle>Anchor distribution</CardTitle>
                <CardDescription>
                  {d.note} <SourceBadge source="rule_based" />
                </CardDescription>
              </CardHeader>
              <CardContent>
                <BarList
                  items={ANCHOR_CLASS_ORDER.filter((k) => d.distribution[k]).map((k) => ({
                    key: k,
                    label: ANCHOR_CLASS_LABEL[k],
                    value: d.distribution[k].backlinks,
                    hint: d.distribution[k].share !== null ? `${d.distribution[k].share}%` : undefined,
                    color: SERIES[ANCHOR_CLASS_ORDER.indexOf(k)],
                  }))}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Top anchors</CardTitle>
                <CardDescription>From {d.source === "snapshot" ? "the latest provider snapshot" : "stored links"}.</CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <THead>
                    <TR>
                      <TH>Anchor</TH>
                      <TH>Class</TH>
                      <TH>Backlinks</TH>
                      <TH>Domains</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {d.items.slice(0, 50).map((a, i) => (
                      <TR key={i}>
                        <TD className="max-w-[260px] truncate">{a.anchor || <span className="text-muted-foreground">(empty)</span>}</TD>
                        <TD>
                          <Badge variant="secondary">{ANCHOR_CLASS_LABEL[a.class] ?? a.class}</Badge>
                        </TD>
                        <TD className="tabular">{fmtNum(a.backlinks)}</TD>
                        <TD className="tabular">{a.referringDomains === null ? "—" : fmtNum(a.referringDomains)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </CardContent>
            </Card>
          </div>
        )
      }
    </QueryState>
  );
}

function SignalsTab() {
  const q = useProjectQuery<{ available: boolean; linksReviewed: number; note: string; signals: Array<{ rule: string; label: string; description: string; count: number; examples: Array<{ sourceUrl: string; sourceDomain: string; anchor: string | null; domainRank: number | null }> }> }>("/backlinks/signals");
  return (
    <QueryState query={q}>
      {(d) =>
        !d.available ? (
          <EmptyState title="No links to review" description="Review signals are computed from stored backlinks after a sync." />
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
              <SourceBadge source="rule_based" /> {d.note} {d.linksReviewed} link(s) reviewed.
            </div>
            {d.signals.map((s) => (
              <Card key={s.rule}>
                <CardHeader className="flex flex-row items-start justify-between gap-4">
                  <div>
                    <CardTitle>{s.label}</CardTitle>
                    <CardDescription>{s.description}</CardDescription>
                  </div>
                  <Badge variant={s.count ? "warning" : "muted"}>{s.count ? `${s.count} flagged` : "None flagged"}</Badge>
                </CardHeader>
                {s.examples.length ? (
                  <CardContent>
                    <Table>
                      <TBody>
                        {s.examples.map((e, i) => (
                          <TR key={i}>
                            <TD className="max-w-[300px] truncate">{shortUrl(e.sourceUrl)}</TD>
                            <TD className="text-xs">{e.anchor ?? ""}</TD>
                            <TD className="tabular text-xs">{e.domainRank ?? "—"}</TD>
                          </TR>
                        ))}
                      </TBody>
                    </Table>
                  </CardContent>
                ) : null}
              </Card>
            ))}
          </div>
        )
      }
    </QueryState>
  );
}

// ====================================================================== opportunities
interface OppForm {
  domain: string;
  name: string;
  url: string;
  type: string;
  rationale: string;
  contactHint: string;
  targetPage: string;
  notes: string;
}
const emptyForm: OppForm = { domain: "", name: "", url: "", type: "industry_association", rationale: "", contactHint: "", targetPage: "", notes: "" };
const clean = (f: OppForm) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim() === "" ? null : v.trim()])) as Record<string, string | null>;

function OppDialog({ open, onOpenChange, policy, editing }: { open: boolean; onOpenChange: (o: boolean) => void; policy?: Policy; editing: Opportunity | null }) {
  const [form, setForm] = useState<OppForm>(emptyForm);
  useEffect(() => {
    if (open)
      setForm(
        editing
          ? { domain: editing.domain, name: editing.name ?? "", url: editing.url ?? "", type: editing.type, rationale: editing.rationale ?? "", contactHint: editing.contactHint ?? "", targetPage: editing.targetPage ?? "", notes: editing.notes ?? "" }
          : emptyForm,
      );
  }, [open, editing]);
  const create = useProjectMutation<Record<string, unknown>>("post", "/backlinks/opportunities", { success: "Opportunity added", onSuccess: () => onOpenChange(false) });
  const save = useProjectMutation<Record<string, unknown>>("patch", () => `/backlinks/opportunities/${editing?.id}`, { success: "Opportunity updated", onSuccess: () => onOpenChange(false) });
  const set = (k: keyof OppForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setForm((s) => ({ ...s, [k]: e.target.value }));
  const submit = () => {
    const body = clean(form);
    body.domain = form.domain.trim();
    body.type = form.type;
    if (editing) save.mutate(body);
    else create.mutate(body);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>{editing ? "Edit opportunity" : "Add link opportunity"}</DialogTitle>
          <DialogDescription>Legitimate, relevant opportunities only. Link schemes, PBNs, paid followed links and comment spam are refused.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Domain">
            <Input value={form.domain} onChange={set("domain")} placeholder="example.org" />
          </Field>
          <Field label="Site or organisation name">
            <Input value={form.name} onChange={set("name")} />
          </Field>
          <Field label="Type">
            <Select value={form.type} onChange={set("type")}>
              {(policy?.allowed ?? []).map((a) => (
                <option key={a.type} value={a.type}>
                  {a.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Page on their site (optional)">
            <Input value={form.url} onChange={set("url")} placeholder="https://" />
          </Field>
          <Field label="Our page to suggest (optional)">
            <Input value={form.targetPage} onChange={set("targetPage")} placeholder="https://premierpayfast.com/..." />
          </Field>
          <Field label="Contact hint (optional)" help="Public contact route, e.g. 'membership form'. No personal data scraping.">
            <Input value={form.contactHint} onChange={set("contactHint")} />
          </Field>
          <Field label="Why it is relevant" className="md:col-span-2">
            <Textarea rows={3} value={form.rationale} onChange={set("rationale")} />
          </Field>
          <Field label="Notes" className="md:col-span-2">
            <Textarea rows={2} value={form.notes} onChange={set("notes")} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} loading={create.isPending || save.isPending} disabled={form.domain.trim().length < 3}>
            {editing ? "Save" : "Add opportunity"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function OppSheet({ id, onClose, onEdit, policy }: { id: number | null; onClose: () => void; onEdit: (o: Opportunity) => void; policy?: Policy }) {
  const { can } = useSession();
  const q = useProjectQuery<Opportunity>(id ? `/backlinks/opportunities/${id}` : null);
  const [subject, setSubject] = useState("");
  const [draft, setDraft] = useState("");
  const [instructions, setInstructions] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    setSubject(q.data?.outreachSubject ?? "");
    setDraft(q.data?.outreachDraft ?? "");
  }, [q.data?.outreachSubject, q.data?.outreachDraft]);
  const gen = useProjectMutation<{ useAi: boolean; instructions?: string }, Opportunity>("post", () => `/backlinks/opportunities/${id}/draft`, { success: (r) => (r.draftProvider === "template" ? "Template draft created (no AI provider configured)" : "AI draft created for review") });
  const patch = useProjectMutation<Record<string, unknown>>("patch", () => `/backlinks/opportunities/${id}`, { success: "Saved" });
  const approve = useProjectMutation<Record<string, never>>("post", () => `/backlinks/opportunities/${id}/approve`, { success: "Draft approved. Send it manually from your own mailbox." });
  const reject = useProjectMutation<{ reason?: string }>("post", () => `/backlinks/opportunities/${id}/reject`, { success: "Draft returned", onSuccess: () => setReason("") });
  const del = useProjectMutation<undefined>("del", () => `/backlinks/opportunities/${id}`, { success: "Deleted", onSuccess: onClose });
  const o = q.data;
  const next = o ? (policy?.transitions[o.status] ?? []).filter((s) => s !== "approved") : [];
  const draftChanged = !!o && (draft !== (o.outreachDraft ?? "") || subject !== (o.outreachSubject ?? ""));
  const locked = !!o && ["contacted", "won"].includes(o.status);
  return (
    <Sheet
      open={id !== null}
      onOpenChange={(v) => !v && onClose()}
      title={o ? o.name || o.domain : "Opportunity"}
      description={o ? `${o.typeLabel} · ${o.domain}` : undefined}
      footer={
        o && can("write") ? (
          <>
            {can("manage") ? (
              <Button variant="ghost" size="sm" onClick={() => confirm("Delete this opportunity?") && del.mutate(undefined)}>
                Delete
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => onEdit(o)}>
              Edit details
            </Button>
          </>
        ) : undefined
      }
    >
      <QueryState query={q}>
        {(o) => (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-1.5">
              {STATUS_FLOW.map((s, i) => (
                <span key={s} className="inline-flex items-center gap-1.5">
                  <Badge variant={s === o.status ? (s === "lost" ? "danger" : s === "won" ? "success" : "default") : "muted"}>{titleCase(s)}</Badge>
                  {i < STATUS_FLOW.length - 1 ? <span className="text-muted-foreground">›</span> : null}
                </span>
              ))}
            </div>
            <KeyValue
              items={[
                ["Rationale", o.rationale],
                ["Their page", o.url ? <a href={o.url} target="_blank" rel="noopener noreferrer nofollow" className="hover:underline">{o.url}</a> : null],
                ["Our page", o.targetPage],
                ["Contact hint", o.contactHint],
                ["Source", o.source === "dataforseo_intersection" ? "Competitor link intersection (DataForSEO)" : titleCase(o.source)],
                ["Approved", o.approvedAt ? `${fmtDateTime(o.approvedAt)} by ${o.approverName ?? "manager"}` : null],
                ["Contacted", o.contactedAt ? fmtDateTime(o.contactedAt) : null],
                ["Notes", o.notes ? <span className="whitespace-pre-wrap">{o.notes}</span> : null],
              ]}
            />
            {Object.keys(o.metrics).length ? (
              <div className="flex flex-wrap gap-2 text-xs">
                {Object.entries(o.metrics).map(([k, v]) => (
                  <Badge key={k} variant="outline">
                    {titleCase(k)}: {String(v ?? "—")}
                  </Badge>
                ))}
                <SourceBadge source="dataforseo" />
              </div>
            ) : null}

            {can("write") && next.length ? (
              <div>
                <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">Move to</p>
                <div className="flex flex-wrap gap-2">
                  {next.map((s) => (
                    <Button key={s} size="sm" variant={s === "lost" ? "outline" : "secondary"} onClick={() => patch.mutate({ status: s })} loading={patch.isPending} disabled={s === "drafted" && !o.outreachDraft}>
                      {s === "contacted" ? "Mark as contacted (sent manually)" : titleCase(s)}
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="space-y-3 rounded-lg border p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">Outreach draft</span>
                <div className="flex items-center gap-2">
                  {o.draftProvider ? <SourceBadge source={o.draftProvider === "template" || o.draftProvider === "edited" ? "rule_based" : "ai"} /> : null}
                  <StatusBadge status={o.status === "approved" ? "approved" : o.outreachDraft ? "pending" : "not_required"} label={o.status === "approved" ? "Approved" : o.outreachDraft ? "Awaiting approval" : "No draft"} />
                </div>
              </div>
              <p className="text-xs text-muted-foreground">Drafts need manager or admin approval. The platform never sends outreach; copy the approved text into your own mailbox.</p>
              {o.outreachDraft || draftChanged ? (
                <>
                  <Input value={subject} onChange={(e) => setSubject(e.target.value)} disabled={locked || !can("write")} placeholder="Subject" />
                  <Textarea rows={12} value={draft} onChange={(e) => setDraft(e.target.value)} disabled={locked || !can("write")} className="font-mono text-xs" />
                </>
              ) : null}
              {can("write") && !locked ? (
                <div className="space-y-2">
                  <Input value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Optional instructions for the AI draft (tone, angle)" />
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => gen.mutate({ useAi: true, instructions: instructions || undefined })} loading={gen.isPending}>
                      <Sparkles /> {o.outreachDraft ? "Regenerate with AI" : "Draft with AI"}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => gen.mutate({ useAi: false })} loading={gen.isPending}>
                      Use template
                    </Button>
                    {draftChanged ? (
                      <Button size="sm" onClick={() => patch.mutate({ outreachSubject: subject, outreachDraft: draft })} loading={patch.isPending}>
                        Save draft edits
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-muted-foreground">AI drafting uses the configured AI provider; without one, a reviewed template is used. Editing an approved draft sends it back for approval.</p>
                </div>
              ) : null}
              {can("manage") && ["drafted", "approved"].includes(o.status) ? (
                <div className="space-y-2 border-t pt-3">
                  <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for returning (optional)" />
                  <div className="flex gap-2">
                    {o.status === "drafted" ? (
                      <Button size="sm" onClick={() => approve.mutate({})} loading={approve.isPending} disabled={draftChanged}>
                        <CheckCircle2 /> Approve draft
                      </Button>
                    ) : null}
                    <Button size="sm" variant="outline" onClick={() => reject.mutate({ reason: reason || undefined })} loading={reject.isPending}>
                      <Undo2 /> Return to identified
                    </Button>
                  </div>
                  {draftChanged ? <p className="text-[11px] text-muted-foreground">Save your edits before approving.</p> : null}
                </div>
              ) : null}
            </div>
          </div>
        )}
      </QueryState>
    </Sheet>
  );
}

function OpportunitiesTab({ policy, configured }: { policy?: Policy; configured: boolean }) {
  const { p, can } = useSession();
  const [status, setStatus] = useState("");
  const [type, setType] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [dialog, setDialog] = useState(false);
  const [editing, setEditing] = useState<Opportunity | null>(null);
  const [detail, setDetail] = useState<number | null>(null);
  const q = useProjectQuery<PageResp<Opportunity>>(`/backlinks/opportunities${qs({ status, type, q: search, page, pageSize: 25 })}`);
  const suggest = useProjectMutation<{ limit: number }, { candidates: number; created: number; skippedFlagged: number }>("post", "/backlinks/opportunities/suggest", {
    success: (r) => `${r.created} new suggestion(s) from ${r.candidates} candidate domain(s). Review relevance before outreach.`,
  });
  const summary = useProjectQuery<SummaryResp>("/backlinks/summary");
  const pipeline = summary.data?.pipeline ?? {};
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-3 gap-2 md:grid-cols-6">
        {STATUS_FLOW.map((s) => (
          <button key={s} onClick={() => (setStatus(status === s ? "" : s), setPage(1))} className={`rounded-lg border p-3 text-left transition-colors ${status === s ? "border-primary bg-primary/5" : "bg-card hover:border-primary/40"}`}>
            <div className="text-xs text-muted-foreground">{titleCase(s)}</div>
            <div className="text-xl font-semibold tabular">{pipeline[s] ?? 0}</div>
          </button>
        ))}
      </div>
      <Card>
        <CardHeader className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div className="flex flex-wrap gap-2">
            <Input placeholder="Search domain or name" value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} className="w-52" />
            <Select value={type} onChange={(e) => (setType(e.target.value), setPage(1))} className="w-56">
              <option value="">All types</option>
              {(policy?.allowed ?? []).map((a) => (
                <option key={a.type} value={a.type}>
                  {a.label}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" variant="outline">
              <a href={downloadUrl(`${p}/backlinks/opportunities.csv`)} download>
                <Download /> CSV
              </a>
            </Button>
            {can("write") ? (
              <>
                <Button size="sm" variant="outline" onClick={() => suggest.mutate({ limit: 30 })} loading={suggest.isPending} disabled={!configured} title={configured ? undefined : "Requires DataForSEO"}>
                  <Users /> Competitor-intersection suggestions
                </Button>
                <Button size="sm" onClick={() => (setEditing(null), setDialog(true))}>
                  <Plus /> Add opportunity
                </Button>
              </>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          {!configured ? <p className="mb-3 text-xs text-muted-foreground">Competitor-intersection suggestions need DataForSEO. Manual opportunities work without it.</p> : null}
          <QueryState query={q}>
            {(d) => (
              <>
                <Table>
                  <THead>
                    <TR>
                      <TH>Domain</TH>
                      <TH>Type</TH>
                      <TH>Status</TH>
                      <TH>Draft</TH>
                      <TH>Source</TH>
                      <TH>Updated</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {d.items.map((o) => (
                      <TR key={o.id} className="cursor-pointer" onClick={() => setDetail(o.id)}>
                        <TD>
                          <div className="font-medium">{o.name || o.domain}</div>
                          {o.name ? <div className="text-xs text-muted-foreground">{o.domain}</div> : null}
                        </TD>
                        <TD className="text-xs">{o.typeLabel}</TD>
                        <TD>
                          <StatusBadge status={o.status} />
                        </TD>
                        <TD className="text-xs">{o.outreachDraft ? (o.status === "approved" || o.approvedAt ? "Approved" : "Awaiting approval") : "—"}</TD>
                        <TD className="text-xs">{o.source === "dataforseo_intersection" ? "Intersection" : titleCase(o.source)}</TD>
                        <TD className="text-xs">{fmtDate(o.updatedAt)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                {!d.items.length ? <EmptyState icon={Link2} title="No opportunities" description="Add legitimate opportunities such as industry associations, chambers of commerce, integration directories, PR and unlinked mentions." className="mt-4" /> : null}
                <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
              </>
            )}
          </QueryState>
        </CardContent>
      </Card>
      <OppDialog open={dialog} onOpenChange={setDialog} policy={policy} editing={editing} />
      <OppSheet id={detail} onClose={() => setDetail(null)} policy={policy} onEdit={(o) => (setEditing(o), setDialog(true))} />
    </div>
  );
}

// ====================================================================== page
export default function BacklinksPage() {
  const { can } = useSession();
  const summary = useProjectQuery<SummaryResp>("/backlinks/summary");
  const history = useProjectQuery<{ points: Snapshot[] }>("/backlinks/history?days=365");
  const policy = useApiQuery<Policy>("/backlinks/policy");
  const sync = useProjectMutation<Record<string, never>, { retrieved: number; baseline: boolean; newLinks: number | null; lostLinks: number | null }>("post", "/backlinks/sync", {
    success: (r) => (r.baseline ? `Baseline stored: ${r.retrieved} links retrieved` : `${r.retrieved} links retrieved: ${r.newLinks ?? 0} new, ${r.lostLinks ?? 0} lost`),
  });
  const s = summary.data;
  const l = s?.latest;
  const unavailable = s && !s.available ? (s.configured ? "No sync yet" : "Connection pending") : null;
  const chart = (history.data?.points ?? []).map((p) => ({ date: p.checkDate, referringDomains: p.referringDomains, totalBacklinks: p.totalBacklinks }));
  const [metric, setMetric] = useState<"referringDomains" | "totalBacklinks">("referringDomains");

  return (
    <div>
      <PageHeader
        title="Backlink Monitor"
        icon={Link2}
        description="Backlinks and referring domains from the DataForSEO index, plus a human-approved pipeline for legitimate link opportunities."
        actions={
          <>
            {s?.dataSource?.lastSyncAt ? <Freshness at={s.dataSource.lastSyncAt} label="Synced" /> : null}
            {can("write") ? (
              <Button size="sm" onClick={() => sync.mutate({})} loading={sync.isPending} disabled={!s?.configured} title={s?.configured ? undefined : "Connect DataForSEO first"}>
                <RefreshCw /> Sync now
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Total backlinks" value={fmtNum(l?.totalBacklinks)} delta={s?.growth.backlinks.pct} unavailable={unavailable ?? (l?.totalBacklinks == null ? "Not reported" : null)} source={l ? "estimated" : null} loading={summary.isLoading} sub={s?.previous ? `vs ${fmtDate(s.previous.checkDate)}` : undefined} />
        <StatCard label="Referring domains" value={fmtNum(l?.referringDomains)} delta={s?.growth.referringDomains.pct} unavailable={unavailable ?? (l?.referringDomains == null ? "Not reported" : null)} source={l ? "estimated" : null} loading={summary.isLoading} sub={s?.growth.referringDomains.delta != null ? `${s.growth.referringDomains.delta > 0 ? "+" : ""}${s.growth.referringDomains.delta} domains` : undefined} />
        <StatCard label="New links" value={fmtNum(l?.newBacklinks)} unavailable={unavailable ?? (l && l.newBacklinks === null ? "Baseline sync: growth starts next check" : null)} source={l ? "estimated" : null} loading={summary.isLoading} sub="Since previous check" />
        <StatCard label="Lost links" value={fmtNum(l?.lostBacklinks)} unavailable={unavailable ?? (l && l.lostBacklinks === null ? "Baseline sync: losses tracked from next check" : null)} source={l ? "estimated" : null} loading={summary.isLoading} sub="Since previous check" />
        <StatCard label="Domain rank" value={fmtNum(l?.domainRank)} unavailable={unavailable ?? (l?.domainRank == null ? "Not reported" : null)} source={l ? "dataforseo" : null} loading={summary.isLoading} sub="DataForSEO scale (0-1000)" />
        <StatCard label="Broken backlinks" value={fmtNum(l?.brokenBacklinks)} unavailable={unavailable ?? (l?.brokenBacklinks == null ? "Not reported" : null)} source={l ? "estimated" : null} loading={summary.isLoading} sub="Links to URLs that fail" />
      </div>

      {s && !s.available ? (
        <div className="mt-6">
          {s.configured ? (
            <EmptyState icon={RefreshCw} title="No backlink data yet" description={s.message ?? undefined} action={can("write") ? <Button size="sm" onClick={() => sync.mutate({})} loading={sync.isPending}>Run first sync</Button> : undefined} />
          ) : (
            <NotConnected provider="DataForSEO" reason={s.message ?? undefined} />
          )}
        </div>
      ) : null}

      {s?.available ? (
        <Card className="mt-6">
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <div>
              <CardTitle>Growth history</CardTitle>
              <CardDescription>{s.note}</CardDescription>
            </div>
            <Select value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)} className="w-44">
              <option value="referringDomains">Referring domains</option>
              <option value="totalBacklinks">Total backlinks</option>
            </Select>
          </CardHeader>
          <CardContent>
            {chart.length > 1 ? (
              <TimeSeriesChart data={chart} series={[{ key: metric, label: metric === "referringDomains" ? "Referring domains" : "Total backlinks", slot: 0 }]} />
            ) : (
              <EmptyState title="Trend needs at least two checks" description="Weekly checks run on Mondays at 10:50 (Asia/Karachi)." />
            )}
          </CardContent>
        </Card>
      ) : null}

      <Tabs defaultValue={s && !s.available ? "opportunities" : "links"} key={s?.available ? "a" : "b"} className="mt-6">
        <TabsList>
          <TabsTrigger value="links">Backlinks</TabsTrigger>
          <TabsTrigger value="domains">Referring domains</TabsTrigger>
          <TabsTrigger value="anchors">Anchors</TabsTrigger>
          <TabsTrigger value="signals">Review signals</TabsTrigger>
          <TabsTrigger value="opportunities">Opportunities pipeline</TabsTrigger>
          <TabsTrigger value="policy">Policy</TabsTrigger>
        </TabsList>
        <TabsContent value="links">
          <BacklinksTab />
        </TabsContent>
        <TabsContent value="domains">
          <DomainsTab />
        </TabsContent>
        <TabsContent value="anchors">
          <AnchorsTab />
        </TabsContent>
        <TabsContent value="signals">
          <SignalsTab />
        </TabsContent>
        <TabsContent value="opportunities" className="space-y-4">
          <OpportunitiesTab policy={policy.data} configured={!!s?.configured} />
          <PolicyPanel policy={policy.data} />
        </TabsContent>
        <TabsContent value="policy">
          <PolicyPanel policy={policy.data} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

