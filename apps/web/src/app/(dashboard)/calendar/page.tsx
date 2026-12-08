"use client";

import { CalendarDays, ChevronLeft, ChevronRight, Download, FilePlus2, Plus, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { EmptyState, PageHeader, QueryState, SourceBadge, StatCard, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, Textarea, TH, THead, TR } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Sheet, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { downloadUrl } from "@/lib/api";
import { useApiQuery, useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import type { User } from "@/lib/types";
import { cn, fmtDate, qs, titleCase } from "@/lib/utils";

// ---------------------------------------------------------------- types
interface CalItem {
  id: number;
  publishDate: string;
  title: string;
  targetKeyword: string | null;
  intent: string | null;
  product: string | null;
  format: string;
  outline: string[];
  priority: string;
  assigneeId: number | null;
  assigneeName: string | null;
  assigneeTeam: string | null;
  reviewStatus: string;
  publishStatus: string;
  contentItemId: number | null;
  contentStatus: string | null;
  notes: string | null;
  generatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}
interface CalMeta {
  formats: string[];
  reviewStatuses: string[];
  publishStatuses: string[];
  priorities: string[];
  teams: string[];
  policy: string;
}
interface CalList {
  items: CalItem[];
  total: number;
  byDate: Record<string, CalItem[]>;
  kanban: { review: Array<{ status: string; items: CalItem[] }>; publish: Array<{ status: string; items: CalItem[] }> };
  counts: { reviewStatus: Record<string, number>; publishStatus: Record<string, number>; product: Record<string, number>; format: Record<string, number> };
}
interface Product {
  key: string;
  name: string;
}
const INTENTS = ["informational", "commercial", "transactional", "navigational"];

// ---------------------------------------------------------------- date helpers (local, no timezone shifts)
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
function shiftMonth(key: string, delta: number) {
  const [y, m] = key.split("-").map(Number);
  return monthKey(new Date(y, m - 1 + delta, 1));
}
function monthGrid(key: string): Array<{ date: string; inMonth: boolean }> {
  const [y, m] = key.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const offset = (first.getDay() + 6) % 7; // Monday first
  const start = new Date(y, m - 1, 1 - offset);
  const cells: Array<{ date: string; inMonth: boolean }> = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    cells.push({ date: ymd(d), inMonth: d.getMonth() === m - 1 });
  }
  // drop a trailing week that is entirely outside the month
  return cells.slice(35).every((c) => !c.inMonth) ? cells.slice(0, 35) : cells;
}

const PRIORITY_VARIANT: Record<string, "danger" | "warning" | "secondary" | "muted"> = { critical: "danger", high: "warning", medium: "secondary", low: "muted" };

// ---------------------------------------------------------------- generate plan
function GeneratePlanDialog({ open, onOpenChange, products }: { open: boolean; onOpenChange: (o: boolean) => void; products: Product[] }) {
  const [form, setForm] = useState({ startDate: ymd(new Date()), days: "90", perWeek: "2", replaceExisting: false, useAi: false, products: [] as string[] });
  const [warnings, setWarnings] = useState<string[]>([]);
  const gen = useProjectMutation<Record<string, unknown>, { created: number; removed: number; range: { from: string; to: string }; generatedBy: string; warnings: string[] }>("post", "/calendar/generate", {
    success: (r) => `${r.created} calendar items planned (${r.range.from} → ${r.range.to})${r.removed ? `, ${r.removed} replaced` : ""}`,
    onSuccess: (r) => {
      setWarnings(r.warnings ?? []);
      if (!r.warnings?.length) onOpenChange(false);
    },
  });
  const toggleProduct = (k: string) => setForm((f) => ({ ...f, products: f.products.includes(k) ? f.products.filter((x) => x !== k) : [...f.products, k] }));

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setWarnings([]);
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Generate content plan</DialogTitle>
          <DialogDescription>Builds a schedule from keyword clusters, content gaps and product pages. Items start as "not started" and need review; nothing is published.</DialogDescription>
        </DialogHeader>
        <form
          id="gen-plan"
          className="grid gap-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            gen.mutate({
              startDate: form.startDate,
              days: Number(form.days),
              perWeek: Number(form.perWeek),
              products: form.products.length ? form.products : undefined,
              replaceExisting: form.replaceExisting,
              useAi: form.useAi,
            });
          }}
        >
          <Field label="Start date">
            <Input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} required />
          </Field>
          <Field label="Days">
            <Input type="number" min={7} max={180} value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} />
          </Field>
          <Field label="Posts per week">
            <Input type="number" min={1} max={5} value={form.perWeek} onChange={(e) => setForm({ ...form, perWeek: e.target.value })} />
          </Field>
          <div className="sm:col-span-3">
            <p className="mb-1.5 text-xs font-medium">Products (none selected = all)</p>
            <div className="flex flex-wrap gap-1.5">
              {products.map((p) => (
                <button
                  type="button"
                  key={p.key}
                  onClick={() => toggleProduct(p.key)}
                  className={cn("rounded-full border px-2.5 py-0.5 text-xs", form.products.includes(p.key) ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm sm:col-span-3">
            <Switch checked={form.replaceExisting} onCheckedChange={(v) => setForm({ ...form, replaceExisting: v })} />
            Replace existing not-started items in this date range
          </label>
          <label className="flex items-center gap-2 text-sm sm:col-span-3">
            <Switch checked={form.useAi} onCheckedChange={(v) => setForm({ ...form, useAi: v })} />
            Use AI to refine titles (falls back to rule-based if no AI provider is configured)
          </label>
        </form>
        {warnings.length ? (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
            {warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {warnings.length ? "Close" : "Cancel"}
          </Button>
          <Button type="submit" form="gen-plan" loading={gen.isPending}>
            <Sparkles /> Generate plan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------- item form (create + edit)
type FormState = {
  publishDate: string;
  title: string;
  targetKeyword: string;
  intent: string;
  product: string;
  format: string;
  outline: string;
  priority: string;
  assigneeId: string;
  assigneeTeam: string;
  reviewStatus: string;
  publishStatus: string;
  notes: string;
};
function toForm(i?: Partial<CalItem>, date?: string): FormState {
  return {
    publishDate: i?.publishDate ?? date ?? ymd(new Date()),
    title: i?.title ?? "",
    targetKeyword: i?.targetKeyword ?? "",
    intent: i?.intent ?? "",
    product: i?.product ?? "",
    format: i?.format ?? "blog",
    outline: (i?.outline ?? []).join("\n"),
    priority: i?.priority ?? "medium",
    assigneeId: i?.assigneeId ? String(i.assigneeId) : "",
    assigneeTeam: i?.assigneeTeam ?? "",
    reviewStatus: i?.reviewStatus ?? "not_started",
    publishStatus: i?.publishStatus ?? "planned",
    notes: i?.notes ?? "",
  };
}
function fromForm(f: FormState) {
  return {
    publishDate: f.publishDate,
    title: f.title.trim(),
    targetKeyword: f.targetKeyword || null,
    intent: f.intent || null,
    product: f.product || null,
    format: f.format,
    outline: f.outline
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean),
    priority: f.priority,
    assigneeId: f.assigneeId ? Number(f.assigneeId) : null,
    assigneeTeam: f.assigneeTeam || null,
    reviewStatus: f.reviewStatus,
    publishStatus: f.publishStatus,
    notes: f.notes || null,
  };
}

function ItemFields({ form, setForm, meta, products, users, disabled }: { form: FormState; setForm: (f: FormState) => void; meta: CalMeta; products: Product[]; users: User[]; disabled?: boolean }) {
  const { can } = useSession();
  const set = (k: keyof FormState, v: string) => setForm({ ...form, [k]: v });
  return (
    <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
      <Field label="Title" className="sm:col-span-2">
        <Input value={form.title} onChange={(e) => set("title", e.target.value)} maxLength={300} required />
      </Field>
      <Field label="Publish date">
        <Input type="date" value={form.publishDate} onChange={(e) => set("publishDate", e.target.value)} required />
      </Field>
      <Field label="Target keyword">
        <Input value={form.targetKeyword} onChange={(e) => set("targetKeyword", e.target.value)} maxLength={200} />
      </Field>
      <Field label="Format">
        <Select value={form.format} onChange={(e) => set("format", e.target.value)}>
          {meta.formats.map((f) => (
            <option key={f} value={f}>
              {titleCase(f)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Search intent">
        <Select value={form.intent} onChange={(e) => set("intent", e.target.value)}>
          <option value="">—</option>
          {INTENTS.map((i) => (
            <option key={i} value={i}>
              {titleCase(i)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Product">
        <Select value={form.product} onChange={(e) => set("product", e.target.value)}>
          <option value="">— none —</option>
          {products.map((p) => (
            <option key={p.key} value={p.key}>
              {p.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Priority">
        <Select value={form.priority} onChange={(e) => set("priority", e.target.value)}>
          {meta.priorities.map((p) => (
            <option key={p} value={p}>
              {titleCase(p)}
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
      <Field label="Team">
        <Select value={form.assigneeTeam} onChange={(e) => set("assigneeTeam", e.target.value)}>
          <option value="">—</option>
          {meta.teams.map((t) => (
            <option key={t} value={t}>
              {titleCase(t)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Review status" help={can("manage") ? undefined : "Only managers can set Approved."}>
        <Select value={form.reviewStatus} onChange={(e) => set("reviewStatus", e.target.value)}>
          {meta.reviewStatuses.map((s) => (
            <option key={s} value={s} disabled={s === "approved" && !can("manage") && form.reviewStatus !== "approved"}>
              {titleCase(s)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Publish status" help="Recorded manually — nothing is pushed to the live site.">
        <Select value={form.publishStatus} onChange={(e) => set("publishStatus", e.target.value)}>
          {meta.publishStatuses.map((s) => (
            <option key={s} value={s}>
              {titleCase(s)}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Outline (one heading per line)" className="sm:col-span-2">
        <Textarea rows={6} value={form.outline} onChange={(e) => set("outline", e.target.value)} />
      </Field>
      <Field label="Notes" className="sm:col-span-2">
        <Textarea rows={3} value={form.notes} onChange={(e) => set("notes", e.target.value)} maxLength={5000} />
      </Field>
    </fieldset>
  );
}

function CreateItemDialog({ open, date, onOpenChange, meta, products, users }: { open: boolean; date?: string; onOpenChange: (o: boolean) => void; meta: CalMeta; products: Product[]; users: User[] }) {
  const [form, setForm] = useState<FormState>(() => toForm(undefined, date));
  const [lastDate, setLastDate] = useState(date);
  if (date !== lastDate) {
    setLastDate(date);
    setForm(toForm(undefined, date));
  }
  const create = useProjectMutation<Record<string, unknown>, CalItem>("post", "/calendar", {
    success: "Calendar item created",
    onSuccess: () => {
      setForm(toForm(undefined, date));
      onOpenChange(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>New calendar item</DialogTitle>
        </DialogHeader>
        <form
          id="cal-create"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate(fromForm(form));
          }}
          className="max-h-[65vh] overflow-auto pr-1"
        >
          <ItemFields form={form} setForm={setForm} meta={meta} products={products} users={users} />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="cal-create" loading={create.isPending}>
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ItemSheet({ item, onClose, meta, products, users }: { item: CalItem | null; onClose: () => void; meta: CalMeta; products: Product[]; users: User[] }) {
  const { can } = useSession();
  const [form, setForm] = useState<FormState>(() => toForm(item ?? undefined));
  const [forId, setForId] = useState<number | null>(item?.id ?? null);
  const [briefType, setBriefType] = useState("content_brief");
  if ((item?.id ?? null) !== forId) {
    setForId(item?.id ?? null);
    setForm(toForm(item ?? undefined));
  }
  const save = useProjectMutation<Record<string, unknown>, CalItem>("patch", `/calendar/${item?.id}`, { success: "Calendar item saved" });
  const del = useProjectMutation<undefined>("del", `/calendar/${item?.id}`, { success: "Calendar item deleted", onSuccess: onClose });
  const brief = useProjectMutation<Record<string, unknown>, { item: { id: number; title: string }; warnings: string[] }>("post", `/calendar/${item?.id}/brief`, {
    success: (r) => `Draft #${r.item.id} created in Content — review it there`,
  });

  return (
    <Sheet
      open={item !== null}
      onOpenChange={(o) => !o && onClose()}
      title={item?.title ?? "Calendar item"}
      description={item ? `${fmtDate(item.publishDate)} · ${titleCase(item.format)}${item.generatedBy ? ` · planned by ${titleCase(item.generatedBy)}` : ""}` : undefined}
      footer={
        item ? (
          <>
            {can("manage") ? (
              <Button variant="ghost" className="mr-auto text-destructive" onClick={() => del.mutate(undefined)} loading={del.isPending}>
                <Trash2 /> Delete
              </Button>
            ) : null}
            {can("write") ? (
              <Button type="submit" form="cal-edit" loading={save.isPending}>
                Save changes
              </Button>
            ) : null}
          </>
        ) : null
      }
    >
      {item ? (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={item.reviewStatus} />
            <StatusBadge status={item.publishStatus} />
            <Badge variant={PRIORITY_VARIANT[item.priority] ?? "secondary"}>{titleCase(item.priority)}</Badge>
            {item.generatedBy ? <SourceBadge source={item.generatedBy === "ai" ? "ai" : "rule_based"} /> : null}
          </div>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Content draft</CardTitle>
              <CardDescription>Create a brief, outline or article draft from this item. It is saved in Content Intelligence as a draft for review.</CardDescription>
            </CardHeader>
            <CardContent>
              {item.contentItemId ? (
                <p className="text-sm">
                  Linked draft #{item.contentItemId} <StatusBadge status={item.contentStatus} />{" "}
                  <Link href="/content" className="text-primary underline-offset-2 hover:underline">
                    Open Content
                  </Link>
                </p>
              ) : null}
              {can("write") ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Select value={briefType} onChange={(e) => setBriefType(e.target.value)} className="w-48">
                    <option value="content_brief">Content brief (rule-based)</option>
                    <option value="outline">Outline (rule-based)</option>
                    <option value="article_draft">Article draft (AI only)</option>
                  </Select>
                  <Button size="sm" variant="outline" loading={brief.isPending} onClick={() => brief.mutate({ type: briefType, mode: briefType === "article_draft" ? "ai" : "rule_based" })}>
                    <FilePlus2 /> Create {item.contentItemId ? "another" : "draft"}
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>

          <form
            id="cal-edit"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(fromForm(form));
            }}
          >
            <ItemFields form={form} setForm={setForm} meta={meta} products={products} users={users} disabled={!can("write")} />
          </form>
        </div>
      ) : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------- views
function ItemChip({ item, onOpen }: { item: CalItem; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        "block w-full truncate rounded border-l-2 bg-muted/60 px-1.5 py-0.5 text-left text-[11px] hover:bg-muted",
        item.reviewStatus === "approved" ? "border-l-emerald-500" : item.reviewStatus === "changes_requested" ? "border-l-red-500" : item.reviewStatus === "in_review" ? "border-l-amber-500" : "border-l-slate-400",
        item.publishStatus === "cancelled" && "line-through opacity-60",
      )}
      title={`${item.title} · ${titleCase(item.reviewStatus)} · ${titleCase(item.publishStatus)}`}
    >
      {item.title}
    </button>
  );
}

function MonthView({ month, setMonth, filterQs, onOpen, onCreate }: { month: string; setMonth: (m: string) => void; filterQs: Record<string, string>; onOpen: (i: CalItem) => void; onCreate: (date: string) => void }) {
  const { can } = useSession();
  const q = useProjectQuery<CalList>(`/calendar${qs({ ...filterQs, month })}`);
  const cells = useMemo(() => monthGrid(month), [month]);
  const today = ymd(new Date());
  const [y, m] = month.split("-").map(Number);
  const label = new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle>{label}</CardTitle>
        <div className="flex items-center gap-1">
          <Button size="icon-sm" variant="outline" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">
            <ChevronLeft />
          </Button>
          <Button size="sm" variant="outline" onClick={() => setMonth(monthKey(new Date()))}>
            Today
          </Button>
          <Button size="icon-sm" variant="outline" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month">
            <ChevronRight />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) => (
            <div className="grid grid-cols-7 overflow-hidden rounded-md border text-xs">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                <div key={d} className="border-b bg-muted/40 px-2 py-1 font-medium text-muted-foreground">
                  {d}
                </div>
              ))}
              {cells.map((c) => {
                const items = data.byDate[c.date] ?? [];
                return (
                  <div key={c.date} className={cn("group min-h-24 space-y-1 border-b border-r p-1", !c.inMonth && "bg-muted/20 text-muted-foreground")}>
                    <div className="flex items-center justify-between">
                      <span className={cn("tabular", c.date === today && "rounded bg-primary px-1 text-primary-foreground")}>{Number(c.date.slice(8))}</span>
                      {can("write") && c.inMonth ? (
                        <button type="button" onClick={() => onCreate(c.date)} className="invisible text-muted-foreground hover:text-foreground group-hover:visible" aria-label={`Add item on ${c.date}`}>
                          <Plus className="size-3.5" />
                        </button>
                      ) : null}
                    </div>
                    {items.slice(0, 4).map((i) => (
                      <ItemChip key={i.id} item={i} onOpen={() => onOpen(i)} />
                    ))}
                    {items.length > 4 ? <span className="text-[10px] text-muted-foreground">+{items.length - 4} more</span> : null}
                  </div>
                );
              })}
            </div>
          )}
        </QueryState>
        <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1"><span className="h-2.5 w-0.5 bg-slate-400" /> Not started / drafting</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-0.5 bg-amber-500" /> In review</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-0.5 bg-red-500" /> Changes requested</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-0.5 bg-emerald-500" /> Approved</span>
        </div>
      </CardContent>
    </Card>
  );
}

function BulkBar({ ids, meta, onDone }: { ids: number[]; meta: CalMeta; onDone: () => void }) {
  const { can } = useSession();
  const bulk = useProjectMutation<Record<string, unknown>, { updated?: number; deleted?: number }>("post", "/calendar/bulk", {
    success: (r) => (r.deleted ? `${r.deleted} items deleted` : `${r.updated ?? ids.length} items updated`),
    onSuccess: onDone,
  });
  const [shift, setShift] = useState("7");
  if (!ids.length) return null;
  const run = (patch: Record<string, unknown>) => bulk.mutate({ ids, ...patch });
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2 text-xs">
      <span className="font-medium">{ids.length} selected</span>
      <Select className="h-8 w-40" value="" onChange={(e) => e.target.value && run({ reviewStatus: e.target.value })}>
        <option value="">Set review status…</option>
        {meta.reviewStatuses
          .filter((s) => s !== "approved" || can("manage"))
          .map((s) => (
            <option key={s} value={s}>
              {titleCase(s)}
            </option>
          ))}
      </Select>
      <Select className="h-8 w-40" value="" onChange={(e) => e.target.value && run({ publishStatus: e.target.value })}>
        <option value="">Set publish status…</option>
        {meta.publishStatuses.map((s) => (
          <option key={s} value={s}>
            {titleCase(s)}
          </option>
        ))}
      </Select>
      <Select className="h-8 w-32" value="" onChange={(e) => e.target.value && run({ priority: e.target.value })}>
        <option value="">Set priority…</option>
        {meta.priorities.map((s) => (
          <option key={s} value={s}>
            {titleCase(s)}
          </option>
        ))}
      </Select>
      <Select className="h-8 w-32" value="" onChange={(e) => e.target.value && run({ assigneeTeam: e.target.value })}>
        <option value="">Set team…</option>
        {meta.teams.map((s) => (
          <option key={s} value={s}>
            {titleCase(s)}
          </option>
        ))}
      </Select>
      <span className="flex items-center gap-1">
        <Input className="h-8 w-16" type="number" min={-90} max={90} value={shift} onChange={(e) => setShift(e.target.value)} />
        <Button size="sm" variant="outline" onClick={() => run({ shiftDays: Number(shift) || 0 })} loading={bulk.isPending}>
          Shift days
        </Button>
      </span>
      {can("manage") ? (
        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => run({ delete: true })} loading={bulk.isPending}>
          <Trash2 /> Delete
        </Button>
      ) : null}
    </div>
  );
}

function TableView({ data, meta, onOpen }: { data: CalList; meta: CalMeta; onOpen: (i: CalItem) => void }) {
  const { can } = useSession();
  const [selected, setSelected] = useState<number[]>([]);
  const all = data.items.length > 0 && selected.length === data.items.length;
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  if (!data.items.length) return <EmptyState icon={CalendarDays} title="No calendar items" description="Generate a 90-day plan or add items manually." />;
  return (
    <div className="space-y-3">
      {can("write") ? <BulkBar ids={selected} meta={meta} onDone={() => setSelected([])} /> : null}
      <Table>
        <THead>
          <TR>
            {can("write") ? (
              <TH className="w-8">
                <input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSelected(all ? [] : data.items.map((i) => i.id))} />
              </TH>
            ) : null}
            <TH>Date</TH>
            <TH>Title</TH>
            <TH>Keyword</TH>
            <TH>Format</TH>
            <TH>Product</TH>
            <TH>Priority</TH>
            <TH>Owner</TH>
            <TH>Review</TH>
            <TH>Publish</TH>
          </TR>
        </THead>
        <TBody>
          {data.items.map((i) => (
            <TR key={i.id}>
              {can("write") ? (
                <TD>
                  <input type="checkbox" aria-label={`Select ${i.title}`} checked={selected.includes(i.id)} onChange={() => toggle(i.id)} />
                </TD>
              ) : null}
              <TD className="whitespace-nowrap tabular">{i.publishDate}</TD>
              <TD className="max-w-[280px]">
                <button type="button" className="truncate text-left font-medium hover:underline" onClick={() => onOpen(i)}>
                  {i.title}
                </button>
              </TD>
              <TD>{i.targetKeyword ?? "—"}</TD>
              <TD>{titleCase(i.format)}</TD>
              <TD>{i.product ?? "—"}</TD>
              <TD>
                <Badge variant={PRIORITY_VARIANT[i.priority] ?? "secondary"}>{titleCase(i.priority)}</Badge>
              </TD>
              <TD>{i.assigneeName ?? (i.assigneeTeam ? titleCase(i.assigneeTeam) : "—")}</TD>
              <TD>
                <StatusBadge status={i.reviewStatus} />
              </TD>
              <TD>
                <StatusBadge status={i.publishStatus} />
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <p className="text-xs text-muted-foreground">{data.total} items</p>
    </div>
  );
}

function KanbanView({ data, meta, onOpen }: { data: CalList; meta: CalMeta; onOpen: (i: CalItem) => void }) {
  const { can } = useSession();
  const [by, setBy] = useState<"review" | "publish">("review");
  const move = useProjectMutation<{ id: number; patch: Record<string, unknown> }, CalItem>("patch", (v) => `/calendar/${v.id}`, { body: (v) => v.patch, success: "Moved" });
  const columns = by === "review" ? data.kanban.review : data.kanban.publish;
  const options = by === "review" ? meta.reviewStatuses.filter((s) => s !== "approved" || can("manage")) : meta.publishStatuses;
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sm">
        <span className={cn(by === "review" ? "font-medium" : "text-muted-foreground")}>Review status</span>
        <Switch checked={by === "publish"} onCheckedChange={(v) => setBy(v ? "publish" : "review")} aria-label="Group by publish status" />
        <span className={cn(by === "publish" ? "font-medium" : "text-muted-foreground")}>Publish status</span>
      </div>
      <div className="grid gap-3 overflow-x-auto md:grid-cols-5">
        {columns.map((col) => (
          <div key={col.status} className="min-w-[200px] rounded-lg border bg-muted/30 p-2">
            <div className="mb-2 flex items-center justify-between">
              <StatusBadge status={col.status} />
              <span className="text-xs text-muted-foreground tabular">{col.items.length}</span>
            </div>
            <div className="max-h-[60vh] space-y-2 overflow-auto">
              {col.items.map((i) => (
                <div key={i.id} className="rounded-md border bg-card p-2 text-xs shadow-sm">
                  <button type="button" onClick={() => onOpen(i)} className="block text-left font-medium hover:underline">
                    {i.title}
                  </button>
                  <div className="mt-1 flex flex-wrap items-center gap-1 text-muted-foreground">
                    <span className="tabular">{i.publishDate}</span>·<span>{titleCase(i.format)}</span>
                    <Badge variant={PRIORITY_VARIANT[i.priority] ?? "secondary"} className="ml-auto">
                      {titleCase(i.priority)}
                    </Badge>
                  </div>
                  {can("write") ? (
                    <Select
                      className="mt-2 h-7 text-xs"
                      value={by === "review" ? i.reviewStatus : i.publishStatus}
                      onChange={(e) => move.mutate({ id: i.id, patch: by === "review" ? { reviewStatus: e.target.value } : { publishStatus: e.target.value } })}
                      aria-label="Move to"
                    >
                      {options.map((s) => (
                        <option key={s} value={s}>
                          {titleCase(s)}
                        </option>
                      ))}
                      {by === "review" && i.reviewStatus === "approved" && !can("manage") ? <option value="approved">Approved</option> : null}
                    </Select>
                  ) : null}
                </div>
              ))}
              {!col.items.length ? <p className="py-4 text-center text-[11px] text-muted-foreground">Empty</p> : null}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- page
export default function CalendarPage() {
  const { p, can } = useSession();
  const meta = useProjectQuery<CalMeta>("/calendar/meta");
  const types = useProjectQuery<{ products: Product[] }>("/content/types");
  const usersQ = useApiQuery<{ items: User[] }>("/users", { staleTime: 300_000 });
  const products = types.data?.products ?? [];
  const users = usersQ.data?.items ?? [];

  const [month, setMonth] = useState(() => monthKey(new Date()));
  const [filters, setFilters] = useState({ product: "", format: "", reviewStatus: "", publishStatus: "", team: "", q: "" });
  const [range, setRange] = useState(() => ({ from: ymd(new Date()), to: ymd(new Date(Date.now() + 90 * 86_400_000)) }));
  const [genOpen, setGenOpen] = useState(false);
  const [createDate, setCreateDate] = useState<string | undefined>(undefined);
  const [createOpen, setCreateOpen] = useState(false);
  const [openItem, setOpenItem] = useState<CalItem | null>(null);

  const listQs = { ...filters, from: range.from, to: range.to };
  const list = useProjectQuery<CalList>(`/calendar${qs(listQs)}`);
  const exportQs = qs(listQs);
  const rc = list.data?.counts.reviewStatus ?? {};
  const pc = list.data?.counts.publishStatus ?? {};

  // keep the open sheet in sync with fresh data after edits
  const current = openItem ? (list.data?.items.find((i) => i.id === openItem.id) ?? openItem) : null;

  const setF = (k: keyof typeof filters, v: string) => setFilters((f) => ({ ...f, [k]: v }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="90-Day Content Calendar"
        icon={CalendarDays}
        description="Plan, assign and track content. Review and publish statuses are recorded by your team — the platform never publishes to the live website."
        actions={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  <Download /> Export
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {(["csv", "xlsx", "pdf"] as const).map((f) => (
                  <DropdownMenuItem key={f} asChild>
                    <a href={downloadUrl(`${p}/calendar/export.${f}${exportQs}`)} download>
                      {f.toUpperCase()}
                    </a>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {can("write") ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => {
                    setCreateDate(undefined);
                    setCreateOpen(true);
                  }}
                >
                  <Plus /> New item
                </Button>
                <Button onClick={() => setGenOpen(true)}>
                  <Sparkles /> Generate plan
                </Button>
              </>
            ) : null}
          </>
        }
      />

      <div className="grid gap-4 md:grid-cols-4">
        <StatCard label="Planned items (range)" value={list.data?.total ?? null} loading={list.isLoading} source="verified" />
        <StatCard label="In review" value={list.data ? (rc.in_review ?? 0) + (rc.changes_requested ?? 0) : null} loading={list.isLoading} source="verified" />
        <StatCard label="Approved" value={list.data ? (rc.approved ?? 0) : null} loading={list.isLoading} source="verified" />
        <StatCard label="Recorded as published" value={list.data ? (pc.published ?? 0) : null} sub="Manual publish only" loading={list.isLoading} source="verified" />
      </div>

      <Card>
        <CardContent className="grid gap-2 pt-6 md:grid-cols-6">
          <Input placeholder="Search title or keyword" value={filters.q} onChange={(e) => setF("q", e.target.value)} className="md:col-span-2" />
          <Select value={filters.product} onChange={(e) => setF("product", e.target.value)}>
            <option value="">All products</option>
            {products.map((x) => (
              <option key={x.key} value={x.key}>
                {x.name}
              </option>
            ))}
          </Select>
          <Select value={filters.format} onChange={(e) => setF("format", e.target.value)}>
            <option value="">All formats</option>
            {meta.data?.formats.map((x) => (
              <option key={x} value={x}>
                {titleCase(x)}
              </option>
            ))}
          </Select>
          <Select value={filters.reviewStatus} onChange={(e) => setF("reviewStatus", e.target.value)}>
            <option value="">All review statuses</option>
            {meta.data?.reviewStatuses.map((x) => (
              <option key={x} value={x}>
                {titleCase(x)}
              </option>
            ))}
          </Select>
          <Select value={filters.team} onChange={(e) => setF("team", e.target.value)}>
            <option value="">All teams</option>
            {meta.data?.teams.map((x) => (
              <option key={x} value={x}>
                {titleCase(x)}
              </option>
            ))}
          </Select>
        </CardContent>
      </Card>

      <QueryState query={meta}>
        {(m) => (
          <Tabs defaultValue="month">
            <TabsList>
              <TabsTrigger value="month">Month</TabsTrigger>
              <TabsTrigger value="table">Table</TabsTrigger>
              <TabsTrigger value="kanban">Kanban</TabsTrigger>
            </TabsList>
            <TabsContent value="month" className="pt-3">
              <MonthView
                month={month}
                setMonth={setMonth}
                filterQs={filters}
                onOpen={setOpenItem}
                onCreate={(d) => {
                  setCreateDate(d);
                  setCreateOpen(true);
                }}
              />
            </TabsContent>
            {(["table", "kanban"] as const).map((view) => (
              <TabsContent key={view} value={view} className="space-y-3 pt-3">
                <div className="flex flex-wrap items-end gap-2 text-xs">
                  <Field label="From">
                    <Input type="date" className="h-8" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
                  </Field>
                  <Field label="To">
                    <Input type="date" className="h-8" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
                  </Field>
                  <span className="pb-2 text-muted-foreground">Exports use this date range and the filters above.</span>
                </div>
                <Card>
                  <CardContent className="pt-6">
                    <QueryState query={list}>{(data) => (view === "table" ? <TableView data={data} meta={m} onOpen={setOpenItem} /> : <KanbanView data={data} meta={m} onOpen={setOpenItem} />)}</QueryState>
                  </CardContent>
                </Card>
              </TabsContent>
            ))}

            <GeneratePlanDialog open={genOpen} onOpenChange={setGenOpen} products={products} />
            <CreateItemDialog open={createOpen} date={createDate} onOpenChange={setCreateOpen} meta={m} products={products} users={users} />
            <ItemSheet item={current} onClose={() => setOpenItem(null)} meta={m} products={products} users={users} />
          </Tabs>
        )}
      </QueryState>
      <p className="text-xs text-muted-foreground">{meta.data?.policy}</p>
    </div>
  );
}
