"use client";

import { AlertTriangle, Bot, ClipboardPen, Pencil, PlayCircle, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { BarList, BarsChart, TimeSeriesChart } from "@/components/charts";
import { CheckRow, EmptyState, Freshness, JsonBlock, NotConnected, PageHeader, Pagination, QueryState, SourceBadge, StatCard } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, Textarea, TH, THead, TR } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { ApiError } from "@/lib/api";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import type { Page } from "@/lib/types";
import { fmtDateTime, fmtNum, fmtRelative, qs, titleCase } from "@/lib/utils";

// ---------------------------------------------------------------- types
interface Engine {
  key: string;
  name: string;
  method: string;
  api: boolean;
  status: "connected" | "not_configured" | "not_connected";
  manualEntry: boolean;
  reason: string | null;
}
interface Group {
  key: string;
  checks: number;
  mentioned: number;
  cited: number;
  mentionRate: number | null;
  citationRate: number | null;
}
interface Summary {
  disclaimer: string;
  available: boolean;
  reason: string | null;
  totals: { checks: number; mentioned: number; cited: number; mentionRate: number | null; citationRate: number | null; sampled: number; manual: number };
  lastCheckedAt: string | null;
  byCategory: Group[];
  byProduct: Group[];
  byEngine: Group[];
  trend: Array<{ date: string; checks: number; mentioned: number; cited: number; mentionRate: number | null; citationRate: number | null }>;
  competitorMentions: Array<{ name: string; count: number; shareOfChecks: number | null }>;
  engines: Engine[];
}
interface Question {
  id: number;
  question: string;
  category: string | null;
  product: string | null;
  isActive: boolean;
  checks: number;
  mentioned: number;
  cited: number;
  lastCheckedAt: string | null;
}
interface Check {
  id: number;
  questionId: number;
  question: string | null;
  category: string | null;
  product: string | null;
  engine: string;
  checkedAt: string;
  brandMentioned: boolean;
  brandCited: boolean;
  citedUrls: string[];
  competitorsMentioned: string[];
  responseExcerpt: string | null;
  method: string;
  notes: string | null;
  label: string;
}
interface EntityCheck {
  key: string;
  label: string;
  status: string;
  detail: string | null;
  evidence: unknown;
  checkedAt: string | null;
}

const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${Math.round(v * 10) / 10}%`);

// ---------------------------------------------------------------- shared pieces
function Disclaimer({ text }: { text?: string }) {
  return (
    <div className="flex gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
      <div>
        <p className="font-semibold">Sampled observations, not rankings.</p>
        <p className="text-muted-foreground">
          {text ?? "AI answers vary by user, location, time and phrasing. These figures describe what was observed in a small sample of questions and must not be read as a ranking, share of voice or guaranteed visibility."}
        </p>
      </div>
    </div>
  );
}

function GroupTable({ rows, label }: { rows: Group[]; label: string }) {
  if (!rows.length) return <p className="py-4 text-center text-xs text-muted-foreground">No observations yet.</p>;
  return (
    <Table>
      <THead>
        <TR>
          <TH>{label}</TH>
          <TH className="text-right">Observations</TH>
          <TH className="text-right">Mention rate</TH>
          <TH className="text-right">Citation rate</TH>
        </TR>
      </THead>
      <TBody>
        {rows.map((r) => (
          <TR key={r.key}>
            <TD>{r.key ? titleCase(r.key) : "—"}</TD>
            <TD className="text-right tabular">{fmtNum(r.checks)}</TD>
            <TD className="text-right tabular">
              {pct(r.mentionRate)} <span className="text-muted-foreground">({r.mentioned})</span>
            </TD>
            <TD className="text-right tabular">
              {pct(r.citationRate)} <span className="text-muted-foreground">({r.cited})</span>
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

// ---------------------------------------------------------------- summary tab
function SummaryTab({ s }: { s: Summary }) {
  if (!s.available) {
    return (
      <EmptyState
        icon={Bot}
        title="No observations recorded yet"
        description={`${s.reason ?? ""} Run a sampled check (needs Gemini) or record a manual observation from ChatGPT search, Perplexity, Copilot or Google AI Overviews.`}
      />
    );
  }
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Observed mention and citation rate over time</CardTitle>
            <CardDescription>Percentage of observations on each day. Small samples swing a lot.</CardDescription>
          </CardHeader>
          <CardContent>
            {s.trend.length > 1 ? (
              <TimeSeriesChart
                data={s.trend}
                area={false}
                format={(v) => `${Math.round(v)}%`}
                series={[
                  { key: "mentionRate", label: "Mention rate", slot: 0 },
                  { key: "citationRate", label: "Citation rate", slot: 1 },
                ]}
              />
            ) : (
              <p className="py-8 text-center text-xs text-muted-foreground">A trend needs observations on at least two days.</p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>By engine</CardTitle>
            <CardDescription>Observations per engine and how many mentioned the brand.</CardDescription>
          </CardHeader>
          <CardContent>
            <BarsChart
              data={s.byEngine.map((e) => ({ engine: titleCase(e.key), checks: e.checks, mentioned: e.mentioned, cited: e.cited }))}
              xKey="engine"
              series={[
                { key: "checks", label: "Observations", slot: 0 },
                { key: "mentioned", label: "Brand mentioned", slot: 1 },
                { key: "cited", label: "Site cited", slot: 2 },
              ]}
            />
          </CardContent>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>By question category</CardTitle>
          </CardHeader>
          <CardContent>
            <GroupTable rows={s.byCategory} label="Category" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>By product</CardTitle>
          </CardHeader>
          <CardContent>
            <GroupTable rows={s.byProduct} label="Product" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Competitors mentioned</CardTitle>
            <CardDescription>Times a tracked competitor appeared in an observed answer.</CardDescription>
          </CardHeader>
          <CardContent>
            {s.competitorMentions.length ? (
              <BarList items={s.competitorMentions.map((c) => ({ key: c.name, label: c.name, value: c.count, hint: c.shareOfChecks !== null ? `${pct(c.shareOfChecks)} of observations` : undefined }))} />
            ) : (
              <p className="py-4 text-center text-xs text-muted-foreground">No competitor mentions observed.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- questions tab
function QuestionDialog({ open, onOpenChange, editing }: { open: boolean; onOpenChange: (o: boolean) => void; editing: Question | null }) {
  const [form, setForm] = useState({ question: "", category: "", product: "", isActive: true });
  const [forId, setForId] = useState<number | null | undefined>(undefined);
  const key = open ? (editing?.id ?? null) : undefined;
  if (key !== forId) {
    setForId(key);
    if (open) setForm({ question: editing?.question ?? "", category: editing?.category ?? "", product: editing?.product ?? "", isActive: editing?.isActive ?? true });
  }
  const save = useProjectMutation<Record<string, unknown>>(editing ? "patch" : "post", editing ? `/ai-visibility/questions/${editing.id}` : "/ai-visibility/questions", {
    success: editing ? "Question updated" : "Question added",
    onSuccess: () => onOpenChange(false),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? "Edit question" : "Add question"}</DialogTitle>
          <DialogDescription>Phrase it the way a merchant or customer would ask an AI assistant.</DialogDescription>
        </DialogHeader>
        <form
          id="q-form"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ question: form.question.trim(), category: form.category || null, product: form.product || null, isActive: form.isActive });
          }}
        >
          <Field label="Question">
            <Textarea rows={3} value={form.question} onChange={(e) => setForm({ ...form, question: e.target.value })} minLength={5} maxLength={500} required placeholder="What is the best payment gateway for an online store in Pakistan?" />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Category">
              <Input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="payment_gateway" maxLength={50} />
            </Field>
            <Field label="Product key">
              <Input value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value })} placeholder="ipg" maxLength={50} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={form.isActive} onCheckedChange={(v) => setForm({ ...form, isActive: v })} /> Include in sampled runs
          </label>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="q-form" loading={save.isPending}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function QuestionsTab({ onManual }: { onManual: (qid: number) => void }) {
  const { can } = useSession();
  const q = useProjectQuery<{ items: Question[] }>("/ai-visibility/questions");
  const [dialog, setDialog] = useState<{ open: boolean; editing: Question | null }>({ open: false, editing: null });
  const toggle = useProjectMutation<{ id: number; isActive: boolean }>("patch", (v) => `/ai-visibility/questions/${v.id}`, { body: (v) => ({ isActive: v.isActive }) });
  const del = useProjectMutation<{ id: number }>("del", (v) => `/ai-visibility/questions/${v.id}`, { success: "Question and its observations deleted" });
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between space-y-0">
        <div>
          <CardTitle>Tracked questions</CardTitle>
          <CardDescription>Questions sampled against AI engines. Counts are observations, not positions.</CardDescription>
        </div>
        {can("write") ? (
          <Button size="sm" onClick={() => setDialog({ open: true, editing: null })}>
            <Plus /> Add question
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            data.items.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH>Question</TH>
                    <TH>Category</TH>
                    <TH>Product</TH>
                    <TH className="text-right">Observations</TH>
                    <TH className="text-right">Mentioned</TH>
                    <TH className="text-right">Cited</TH>
                    <TH>Last observed</TH>
                    <TH>Active</TH>
                    <TH />
                  </TR>
                </THead>
                <TBody>
                  {data.items.map((x) => (
                    <TR key={x.id}>
                      <TD className="max-w-[340px]">{x.question}</TD>
                      <TD>{x.category ? titleCase(x.category) : "—"}</TD>
                      <TD>{x.product ?? "—"}</TD>
                      <TD className="text-right tabular">{x.checks}</TD>
                      <TD className="text-right tabular">{x.checks ? x.mentioned : "—"}</TD>
                      <TD className="text-right tabular">{x.checks ? x.cited : "—"}</TD>
                      <TD className="whitespace-nowrap text-xs text-muted-foreground">{x.lastCheckedAt ? fmtRelative(x.lastCheckedAt) : "Never"}</TD>
                      <TD>
                        <Switch checked={x.isActive} disabled={!can("write")} onCheckedChange={(v) => toggle.mutate({ id: x.id, isActive: v })} aria-label="Active" />
                      </TD>
                      <TD className="whitespace-nowrap text-right">
                        {can("write") ? (
                          <>
                            <Button size="icon-sm" variant="ghost" onClick={() => onManual(x.id)} aria-label="Record manual observation">
                              <ClipboardPen />
                            </Button>
                            <Button size="icon-sm" variant="ghost" onClick={() => setDialog({ open: true, editing: x })} aria-label="Edit question">
                              <Pencil />
                            </Button>
                          </>
                        ) : null}
                        {can("manage") ? (
                          <Button size="icon-sm" variant="ghost" className="text-destructive" onClick={() => del.mutate({ id: x.id })} aria-label="Delete question">
                            <Trash2 />
                          </Button>
                        ) : null}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : (
              <EmptyState title="No questions yet" description="Add the questions your customers ask AI assistants about payments in Pakistan." />
            )
          }
        </QueryState>
      </CardContent>
      <QuestionDialog open={dialog.open} editing={dialog.editing} onOpenChange={(o) => setDialog((d) => ({ ...d, open: o }))} />
    </Card>
  );
}

// ---------------------------------------------------------------- checks tab
function ChecksTab({ engines }: { engines: Engine[] }) {
  const { can } = useSession();
  const [filters, setFilters] = useState({ engine: "", method: "", mentioned: "" });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Check | null>(null);
  const q = useProjectQuery<Page<Check>>(`/ai-visibility/checks${qs({ ...filters, page, pageSize: 25 })}`);
  const del = useProjectMutation<{ id: number }>("del", (v) => `/ai-visibility/checks/${v.id}`, { success: "Observation deleted", onSuccess: () => setOpen(null) });
  const setF = (k: keyof typeof filters, v: string) => {
    setFilters((f) => ({ ...f, [k]: v }));
    setPage(1);
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Observations</CardTitle>
        <CardDescription>Each row is one answer observed at one moment. Sampled rows come from Gemini with Google Search grounding; manual rows were recorded by your team.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-2 sm:grid-cols-3">
          <Select value={filters.engine} onChange={(e) => setF("engine", e.target.value)}>
            <option value="">All engines</option>
            {engines.map((e) => (
              <option key={e.key} value={e.key}>
                {e.name}
              </option>
            ))}
          </Select>
          <Select value={filters.method} onChange={(e) => setF("method", e.target.value)}>
            <option value="">Sampled and manual</option>
            <option value="sampled">Sampled (API)</option>
            <option value="manual">Manual</option>
          </Select>
          <Select value={filters.mentioned} onChange={(e) => setF("mentioned", e.target.value)}>
            <option value="">Any result</option>
            <option value="true">Brand mentioned</option>
            <option value="false">Brand not mentioned</option>
          </Select>
        </div>
        <QueryState query={q}>
          {(data) =>
            data.items.length ? (
              <>
                <Table>
                  <THead>
                    <TR>
                      <TH>Observed</TH>
                      <TH>Question</TH>
                      <TH>Engine</TH>
                      <TH>Method</TH>
                      <TH>Mentioned</TH>
                      <TH>Cited</TH>
                      <TH>Competitors</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {data.items.map((c) => (
                      <TR key={c.id} className="cursor-pointer" onClick={() => setOpen(c)}>
                        <TD className="whitespace-nowrap text-xs">{fmtDateTime(c.checkedAt)}</TD>
                        <TD className="max-w-[300px] truncate">{c.question ?? "—"}</TD>
                        <TD>{engines.find((e) => e.key === c.engine)?.name ?? titleCase(c.engine)}</TD>
                        <TD>
                          <SourceBadge source={c.method === "sampled" ? "sampled" : "verified"} />
                        </TD>
                        <TD>{c.brandMentioned ? <Badge variant="success">Yes</Badge> : <Badge variant="muted">No</Badge>}</TD>
                        <TD>{c.brandCited ? <Badge variant="success">Yes</Badge> : <Badge variant="muted">No</Badge>}</TD>
                        <TD className="max-w-[180px] truncate text-xs">{c.competitorsMentioned.length ? c.competitorsMentioned.join(", ") : "—"}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
              </>
            ) : (
              <EmptyState title="No observations" description="Run a sampled check or record a manual observation." />
            )
          }
        </QueryState>
      </CardContent>
      <Sheet
        open={open !== null}
        onOpenChange={(o) => !o && setOpen(null)}
        title="Observation"
        description={open ? `${open.label} · ${fmtDateTime(open.checkedAt)}` : undefined}
        footer={
          open && can("manage") ? (
            <Button variant="ghost" className="mr-auto text-destructive" onClick={() => del.mutate({ id: open.id })} loading={del.isPending}>
              <Trash2 /> Delete observation
            </Button>
          ) : null
        }
      >
        {open ? (
          <div className="space-y-4 text-sm">
            <Disclaimer />
            <p className="font-medium">{open.question}</p>
            <div className="flex flex-wrap gap-2">
              <SourceBadge source={open.method === "sampled" ? "sampled" : "verified"} />
              <Badge variant={open.brandMentioned ? "success" : "muted"}>Brand {open.brandMentioned ? "mentioned" : "not mentioned"}</Badge>
              <Badge variant={open.brandCited ? "success" : "muted"}>Site {open.brandCited ? "cited" : "not cited"}</Badge>
            </div>
            {open.responseExcerpt ? <blockquote className="whitespace-pre-wrap rounded-md border-l-2 bg-muted/40 p-3 text-xs">{open.responseExcerpt}</blockquote> : null}
            <div>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Cited URLs</p>
              {open.citedUrls.length ? (
                <ul className="space-y-0.5 text-xs">
                  {open.citedUrls.map((u) => (
                    <li key={u} className="truncate">
                      <a href={u} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                        {u}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">—</p>
              )}
            </div>
            <p className="text-xs">Competitors: {open.competitorsMentioned.length ? open.competitorsMentioned.join(", ") : "—"}</p>
            {open.notes ? <p className="text-xs text-muted-foreground">Notes: {open.notes}</p> : null}
          </div>
        ) : null}
      </Sheet>
    </Card>
  );
}

// ---------------------------------------------------------------- manual observation
function ManualDialog({ open, onOpenChange, questionId, engines }: { open: boolean; onOpenChange: (o: boolean) => void; questionId: number | null; engines: Engine[] }) {
  const questions = useProjectQuery<{ items: Question[] }>(open ? "/ai-visibility/questions" : null);
  const manualEngines = engines.filter((e) => e.key !== "gemini_grounded");
  const blank = { questionId: "", engine: manualEngines[0]?.key ?? "chatgpt_search", observedAt: "", responseText: "", autodetect: true, brandMentioned: false, brandCited: false, citedUrls: "", competitors: "", notes: "" };
  const [form, setForm] = useState(blank);
  const [seen, setSeen] = useState<number | null | undefined>(undefined);
  const key = open ? questionId : undefined;
  if (key !== seen) {
    setSeen(key);
    if (open) setForm({ ...blank, questionId: questionId ? String(questionId) : "" });
  }
  const save = useProjectMutation<Record<string, unknown>, { check: Check; autoDetected: { brandMentioned?: boolean; brandCited?: boolean; competitorsMentioned?: string[] } }>("post", "/ai-visibility/checks/manual", {
    success: (r) => `Observation saved — brand ${r.check.brandMentioned ? "mentioned" : "not mentioned"}, ${r.check.brandCited ? "site cited" : "site not cited"}`,
    onSuccess: () => onOpenChange(false),
  });
  const lines = (s: string) =>
    s
      .split(/[\n,]/)
      .map((x) => x.trim())
      .filter(Boolean);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>Record a manual observation</DialogTitle>
          <DialogDescription>For engines without a permitted API. Ask the question yourself, then paste the answer. The platform never scrapes AI engines.</DialogDescription>
        </DialogHeader>
        <form
          id="manual-form"
          className="grid max-h-[65vh] gap-3 overflow-auto pr-1 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({
              questionId: Number(form.questionId),
              engine: form.engine,
              observedAt: form.observedAt ? new Date(form.observedAt).toISOString() : null,
              responseText: form.responseText || null,
              ...(form.autodetect ? {} : { brandMentioned: form.brandMentioned, brandCited: form.brandCited }),
              citedUrls: lines(form.citedUrls),
              competitorsMentioned: form.autodetect && !form.competitors ? undefined : lines(form.competitors),
              notes: form.notes || null,
            });
          }}
        >
          <Field label="Question" className="sm:col-span-2">
            <Select value={form.questionId} onChange={(e) => setForm({ ...form, questionId: e.target.value })} required>
              <option value="">Choose a question…</option>
              {questions.data?.items.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.question}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Engine">
            <Select value={form.engine} onChange={(e) => setForm({ ...form, engine: e.target.value })}>
              {manualEngines.map((e) => (
                <option key={e.key} value={e.key}>
                  {e.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Observed at" help="Leave empty for now.">
            <Input type="datetime-local" value={form.observedAt} onChange={(e) => setForm({ ...form, observedAt: e.target.value })} />
          </Field>
          <Field label="Answer text" className="sm:col-span-2" help="Pasted text is used to detect brand mentions, citations and competitors.">
            <Textarea rows={7} value={form.responseText} onChange={(e) => setForm({ ...form, responseText: e.target.value })} maxLength={20000} />
          </Field>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <Switch checked={form.autodetect} onCheckedChange={(v) => setForm({ ...form, autodetect: v })} /> Detect mention and citation from the answer text
          </label>
          {!form.autodetect ? (
            <div className="flex gap-6 text-sm sm:col-span-2">
              <label className="flex items-center gap-2">
                <Switch checked={form.brandMentioned} onCheckedChange={(v) => setForm({ ...form, brandMentioned: v })} /> Brand mentioned
              </label>
              <label className="flex items-center gap-2">
                <Switch checked={form.brandCited} onCheckedChange={(v) => setForm({ ...form, brandCited: v })} /> Our site cited
              </label>
            </div>
          ) : null}
          <Field label="Cited URLs (one per line)">
            <Textarea rows={3} value={form.citedUrls} onChange={(e) => setForm({ ...form, citedUrls: e.target.value })} />
          </Field>
          <Field label="Competitors mentioned (comma separated)" help={form.autodetect ? "Leave empty to detect from the text." : undefined}>
            <Textarea rows={3} value={form.competitors} onChange={(e) => setForm({ ...form, competitors: e.target.value })} />
          </Field>
          <Field label="Notes" className="sm:col-span-2">
            <Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} maxLength={2000} />
          </Field>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="manual-form" loading={save.isPending} disabled={!form.questionId}>
            Save observation
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- engines + entity readiness
function EnginesTab({ engines, onManual }: { engines: Engine[]; onManual: () => void }) {
  const { can } = useSession();
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {engines.map((e) => (
        <Card key={e.key}>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between gap-2 text-sm">
              {e.name}
              <Badge variant={e.status === "connected" ? "success" : e.status === "not_configured" ? "warning" : "muted"}>{titleCase(e.status)}</Badge>
            </CardTitle>
            <CardDescription>{e.method === "sampled" ? "Sampled through an official API" : "Manual observations only"}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {e.reason ? <p className="text-muted-foreground">{e.reason}</p> : <p className="text-muted-foreground">Ready for sampled checks.</p>}
            {e.key !== "gemini_grounded" && can("write") ? (
              <Button size="sm" variant="outline" onClick={onManual}>
                <ClipboardPen /> Record observation
              </Button>
            ) : null}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function EntityTab() {
  const { can } = useSession();
  const q = useProjectQuery<{ items: EntityCheck[]; note: string }>("/ai-visibility/entity-checks");
  const run = useProjectMutation<undefined, { summary: { pass: number; fail: number; unverified: number } }>("post", "/ai-visibility/entity-checks/run", {
    success: (r) => `Readiness checks: ${r.summary.pass} pass, ${r.summary.fail} fail, ${r.summary.unverified} unverified`,
  });
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4" /> Entity and AI-readiness checks
          </CardTitle>
          <CardDescription>{q.data?.note ?? "Can AI engines understand who Premier PayFast is and what it offers? Derived from crawl and audit data."}</CardDescription>
        </div>
        {can("write") ? (
          <Button size="sm" onClick={() => run.mutate(undefined)} loading={run.isPending}>
            <PlayCircle /> Run checks
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            data.items.length ? (
              <div className="divide-y">
                {data.items.map((c) => (
                  <div key={c.key} className="py-1">
                    <button type="button" className="w-full text-left" onClick={() => setOpen(open === c.key ? null : c.key)}>
                      <CheckRow status={c.status} label={c.label} detail={c.detail ?? undefined} />
                    </button>
                    {open === c.key ? (
                      <div className="pb-2 pl-7">
                        <Freshness at={c.checkedAt} label="Checked" />
                        <JsonBlock value={c.evidence} className="mt-1" />
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState icon={ShieldCheck} title="Readiness checks have not run yet" description="Run them to check entity signals: organisation schema, product pages, crawl access for AI agents and more." />
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- page
export default function AiVisibilityPage() {
  const { can } = useSession();
  const summary = useProjectQuery<Summary>("/ai-visibility/summary");
  const [manual, setManual] = useState<{ open: boolean; qid: number | null }>({ open: false, qid: null });
  const [runResult, setRunResult] = useState<{ checked: number; errors: unknown[] } | null>(null);
  const [notConfigured, setNotConfigured] = useState<string | null>(null);
  const run = useProjectMutation<Record<string, unknown>, { checked: number; errors: unknown[] }>("post", "/ai-visibility/checks/run", {
    silent: true,
    success: (r) => `${r.checked} sampled observations recorded`,
    onSuccess: (r) => setRunResult(r),
  });
  const engines = summary.data?.engines ?? [];
  const gemini = engines.find((e) => e.key === "gemini_grounded");
  const t = summary.data?.totals;

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Search Visibility"
        icon={Bot}
        description="How often Premier PayFast appears in AI-generated answers to tracked questions."
        actions={
          can("write") ? (
            <>
              <Button variant="outline" onClick={() => setManual({ open: true, qid: null })}>
                <ClipboardPen /> Manual observation
              </Button>
              <Button
                disabled={gemini?.status !== "connected"}
                loading={run.isPending}
                onClick={() => {
                  setNotConfigured(null);
                  run.mutate(
                    {},
                    {
                      onError: (err) => {
                        if (err instanceof ApiError && err.notConfigured) setNotConfigured(err.message);
                        else setNotConfigured(null);
                      },
                    },
                  );
                }}
              >
                <PlayCircle /> Run sampled check
              </Button>
            </>
          ) : null
        }
      />

      <Disclaimer text={summary.data?.disclaimer} />

      {gemini && gemini.status !== "connected" ? <NotConnected provider="Gemini (Google Search grounding)" reason={gemini.reason ?? "Sampled checks are not configured. Manual observations still work."} /> : null}
      {notConfigured ? <NotConnected provider="Gemini" reason={notConfigured} /> : null}
      {run.error && !notConfigured ? <p className="text-xs text-destructive">{run.error.message}</p> : null}
      {runResult ? (
        <p className="text-xs text-muted-foreground">
          Last run: {runResult.checked} questions sampled{runResult.errors.length ? `, ${runResult.errors.length} errors` : ""}.
        </p>
      ) : null}

      <div className="grid gap-4 md:grid-cols-4">
        <StatCard label="Observed mention rate" value={t ? pct(t.mentionRate) : null} sub={t ? `${t.mentioned} of ${t.checks} observations` : undefined} source="sampled" loading={summary.isLoading} unavailable={summary.data && !summary.data.available ? (summary.data.reason ?? "No observations yet") : null} />
        <StatCard label="Observed citation rate" value={t ? pct(t.citationRate) : null} sub={t ? `${t.cited} of ${t.checks} observations` : undefined} source="sampled" loading={summary.isLoading} unavailable={summary.data && !summary.data.available ? (summary.data.reason ?? "No observations yet") : null} />
        <StatCard label="Observations" value={t?.checks ?? null} sub={t ? `${t.sampled} sampled · ${t.manual} manual` : undefined} source="sampled" loading={summary.isLoading} />
        <StatCard label="Last observation" value={summary.data?.lastCheckedAt ? fmtRelative(summary.data.lastCheckedAt) : "—"} source="sampled" loading={summary.isLoading} />
      </div>

      <Tabs defaultValue="summary">
        <TabsList>
          <TabsTrigger value="summary">Summary</TabsTrigger>
          <TabsTrigger value="questions">Questions</TabsTrigger>
          <TabsTrigger value="checks">Observations</TabsTrigger>
          <TabsTrigger value="engines">Engines</TabsTrigger>
          <TabsTrigger value="entity">Entity readiness</TabsTrigger>
        </TabsList>
        <TabsContent value="summary" className="pt-3">
          <QueryState query={summary}>{(s) => <SummaryTab s={s} />}</QueryState>
        </TabsContent>
        <TabsContent value="questions" className="pt-3">
          <QuestionsTab onManual={(qid) => setManual({ open: true, qid })} />
        </TabsContent>
        <TabsContent value="checks" className="pt-3">
          <ChecksTab engines={engines} />
        </TabsContent>
        <TabsContent value="engines" className="pt-3">
          <EnginesTab engines={engines} onManual={() => setManual({ open: true, qid: null })} />
        </TabsContent>
        <TabsContent value="entity" className="pt-3">
          <EntityTab />
        </TabsContent>
      </Tabs>

      <ManualDialog open={manual.open} questionId={manual.qid} engines={engines} onOpenChange={(o) => setManual((m) => ({ ...m, open: o }))} />
    </div>
  );
}
