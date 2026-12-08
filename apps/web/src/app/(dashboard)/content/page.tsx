"use client";

import { Archive, Check, Download, FileText, History, Pencil, RotateCcw, Send, Sparkles, ThumbsDown, ThumbsUp, Upload, Wand2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, ErrorState, JsonBlock, KeyValue, LoadingBlock, PageHeader, Pagination, QueryState, SourceBadge, StatCard, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, Textarea, TH, THead, TR } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { downloadUrl, errorMessage, ApiError } from "@/lib/api";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import type { Page } from "@/lib/types";
import { fmtDateTime, fmtRelative, qs, titleCase } from "@/lib/utils";

// ---------------------------------------------------------------- types
interface TypeDef {
  key: string;
  label: string;
  description: string;
  ruleBased: boolean;
}
interface TypesResponse {
  types: TypeDef[];
  statuses: string[];
  intents: string[];
  products: Array<{ key: string; name: string; path: string }>;
  aiAvailable: boolean;
  policy: string;
}
interface ContentItem {
  id: number;
  type: string;
  typeLabel: string;
  title: string;
  targetKeyword: string | null;
  intent: string | null;
  audience: string | null;
  product: string | null;
  status: string;
  body?: string | null;
  excerpt?: string;
  meta: Record<string, unknown>;
  generatedBy: string;
  provider: string | null;
  verifyPlaceholders: number;
  createdByName: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  label: string;
}
interface ItemDetail {
  item: ContentItem;
  versions: Array<{ id: number; version: number; action: string; status: string; title: string; note: string | null; user_name: string | null; created_at: string }>;
  calendar: Array<{ id: number; publish_date: string; title: string; review_status: string; publish_status: string }>;
  allowedActions: string[];
}
type ListResponse = Page<ContentItem> & { byStatus: Record<string, number> };

const STATUSES = ["draft", "in_review", "approved", "rejected", "published", "archived"];
const MANAGER_ACTIONS = new Set(["approve", "reject", "publish", "archive"]);

function genSource(g: string): string {
  return g === "ai" ? "ai" : g === "rule_based" ? "rule_based" : "verified";
}

/** Renders text with every [VERIFY: …] placeholder highlighted. */
function HighlightVerify({ text, className }: { text: string; className?: string }) {
  const parts = text.split(/(\[VERIFY[^\]]*\])/g);
  return (
    <div className={className}>
      {parts.map((p, i) =>
        /^\[VERIFY/.test(p) ? (
          <mark key={i} className="rounded bg-amber-400/25 px-0.5 font-medium text-foreground ring-1 ring-amber-500/40">
            {p}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </div>
  );
}

// ---------------------------------------------------------------- generator
function GeneratorCard({ types }: { types: TypesResponse }) {
  const [form, setForm] = useState({ type: "content_brief", targetKeyword: "", product: "", url: "", topic: "", intent: "", audience: "", count: "10", mode: "auto" });
  const [result, setResult] = useState<{ item: ContentItem; warnings: string[] } | null>(null);
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const def = types.types.find((t) => t.key === form.type);
  const needsAi = def ? !def.ruleBased : false;
  const blocked = needsAi && !types.aiAvailable;
  const gen = useProjectMutation<Record<string, unknown>, { item: ContentItem; warnings: string[] }>("post", "/content/generate", {
    success: (r) => `Draft #${r.item.id} created (${r.item.generatedBy === "ai" ? "AI" : "rule-based"})`,
    onSuccess: (r) => setResult(r),
  });
  const effectiveMode = form.mode === "auto" ? (types.aiAvailable ? "AI (grounded in platform data)" : "Rule-based") : form.mode === "ai" ? "AI" : "Rule-based";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Wand2 className="size-4" /> Generate content
        </CardTitle>
        <CardDescription>
          Every output is saved as a draft for human review. AI provider: {types.aiAvailable ? <Badge variant="success">configured</Badge> : <Badge variant="muted">not configured — rule-based generation only</Badge>}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid gap-3 md:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            setResult(null);
            gen.mutate({
              type: form.type,
              targetKeyword: form.targetKeyword || null,
              product: form.product || null,
              url: form.url || null,
              topic: form.topic || null,
              intent: form.intent || null,
              audience: form.audience || null,
              count: Number(form.count) || 10,
              mode: form.mode,
            });
          }}
        >
          <Field label="Generator" className="md:col-span-1">
            <Select value={form.type} onChange={(e) => set("type", e.target.value)}>
              {types.types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                  {t.ruleBased ? "" : " (AI only)"}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Target keyword">
            <Input value={form.targetKeyword} onChange={(e) => set("targetKeyword", e.target.value)} placeholder="payment gateway Pakistan" maxLength={200} />
          </Field>
          <Field label="Product">
            <Select value={form.product} onChange={(e) => set("product", e.target.value)}>
              <option value="">— none / brand —</option>
              {types.products.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Search intent">
            <Select value={form.intent} onChange={(e) => set("intent", e.target.value)}>
              <option value="">Infer from keyword</option>
              {types.intents.map((i) => (
                <option key={i} value={i}>
                  {titleCase(i)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Target audience" className="md:col-span-2">
            <Input value={form.audience} onChange={(e) => set("audience", e.target.value)} placeholder="Default: derived from product and intent" maxLength={500} />
          </Field>
          <Field label="Page URL (optional)" help="For refresh, alt text, schema and product page recommendations.">
            <Input value={form.url} onChange={(e) => set("url", e.target.value)} placeholder="https://premierpayfast.com/1bill/" />
          </Field>
          <Field label="Topic (optional)">
            <Input value={form.topic} onChange={(e) => set("topic", e.target.value)} maxLength={500} />
          </Field>
          <Field label="Mode" help={`Will use: ${effectiveMode}`}>
            <Select value={form.mode} onChange={(e) => set("mode", e.target.value)}>
              <option value="auto">Auto (AI if configured, else rule-based)</option>
              <option value="rule_based">Rule-based only (platform data)</option>
              <option value="ai" disabled={!types.aiAvailable}>
                AI {types.aiAvailable ? "" : "(not configured)"}
              </option>
            </Select>
          </Field>
          {form.type === "blog_ideas" || form.type === "faq" ? (
            <Field label="How many">
              <Input type="number" min={1} max={30} value={form.count} onChange={(e) => set("count", e.target.value)} />
            </Field>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 md:col-span-3">
            {def ? <span className="mr-auto text-xs text-muted-foreground">{def.description}</span> : null}
            {blocked ? (
              <Badge variant="warning">Article drafts need an AI provider. Add a Gemini key on the Integrations page.</Badge>
            ) : (
              <SourceBadge source={form.mode === "rule_based" || (form.mode === "auto" && !types.aiAvailable) ? "rule_based" : "ai"} />
            )}
            <Button type="submit" loading={gen.isPending} disabled={blocked || (needsAi && form.mode === "rule_based")}>
              <Sparkles /> Generate draft
            </Button>
          </div>
        </form>
        {result ? (
          <div className="mt-4 rounded-md border bg-muted/30 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Check className="size-4 text-emerald-600" />
              <span className="font-medium">
                #{result.item.id} {result.item.title}
              </span>
              <SourceBadge source={genSource(result.item.generatedBy)} />
              {result.item.verifyPlaceholders ? <Badge variant="warning">{result.item.verifyPlaceholders} [VERIFY] placeholders</Badge> : null}
            </div>
            {result.warnings.map((w) => (
              <p key={w} className="mt-1 text-xs text-muted-foreground">
                {w}
              </p>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- detail sheet
function MetaView({ meta }: { meta: Record<string, unknown> }) {
  const list = (v: unknown) => (Array.isArray(v) && v.length ? (v as unknown[]).map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" · ") : "—");
  const links = Array.isArray(meta.internalLinks) ? (meta.internalLinks as Array<{ url: string; anchor: string; reason: string }>) : [];
  const schema = meta.schemaSuggestion as { types?: string[]; jsonLd?: unknown } | undefined;
  return (
    <div className="space-y-3">
      <KeyValue
        items={[
          ["Target keyword", String(meta.targetKeyword ?? "—")],
          ["Search intent", meta.searchIntent ? titleCase(String(meta.searchIntent)) : "—"],
          ["Target audience", String(meta.targetAudience ?? "—")],
          ["Supporting keywords", list(meta.supportingKeywords)],
          ["CTA", String(meta.cta ?? "—")],
          ["Meta title", meta.metaTitle ? `${meta.metaTitle} (${String(meta.metaTitle).length} chars)` : "—"],
          ["Meta description", meta.metaDescription ? `${meta.metaDescription} (${String(meta.metaDescription).length} chars)` : "—"],
          ["Schema", schema?.types?.join(", ") ?? "—"],
          ["Generated by", `${titleCase(String(meta.generatedBy ?? "manual"))}${meta.model ? ` · ${meta.model}` : ""}`],
        ]}
      />
      {Array.isArray(meta.pageStructure) && meta.pageStructure.length ? (
        <section>
          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recommended page structure</h4>
          <ul className="list-inside list-disc space-y-0.5 text-sm">
            {(meta.pageStructure as string[]).map((h) => (
              <li key={h}>
                <HighlightVerify text={h} className="inline" />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {links.length ? (
        <section>
          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Internal link suggestions</h4>
          <ul className="space-y-1 text-sm">
            {links.map((l) => (
              <li key={l.url}>
                <a className="text-primary underline-offset-2 hover:underline" href={l.url} target="_blank" rel="noreferrer">
                  {l.anchor || l.url}
                </a>{" "}
                <span className="text-xs text-muted-foreground">— {l.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {Array.isArray(meta.dataNotes) && meta.dataNotes.length ? (
        <section className="rounded-md border border-dashed p-2 text-xs text-muted-foreground">
          {(meta.dataNotes as string[]).map((n) => (
            <p key={n}>{n}</p>
          ))}
        </section>
      ) : null}
      {schema?.jsonLd ? (
        <details>
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-muted-foreground">Schema JSON-LD</summary>
          <JsonBlock value={schema.jsonLd} className="mt-2" />
        </details>
      ) : null}
    </div>
  );
}

function ItemSheet({ itemId, onClose }: { itemId: number | null; onClose: () => void }) {
  const { can } = useSession();
  const q = useProjectQuery<ItemDetail>(itemId ? `/content/${itemId}` : null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: "", body: "", note: "" });
  const [reason, setReason] = useState("");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishedUrl, setPublishedUrl] = useState("");
  const [placeholderPrompt, setPlaceholderPrompt] = useState<string | null>(null);

  const patch = useProjectMutation<Record<string, unknown>, { item: ContentItem; statusReset: boolean }>("patch", `/content/${itemId}`, {
    success: (r) => (r.statusReset ? "Saved — returned to draft for re-review" : "Saved"),
    onSuccess: () => setEditing(false),
  });
  const act = useProjectMutation<{ action: string; body: Record<string, unknown> }, unknown>("post", (v) => `/content/${itemId}/${v.action}`, {
    body: (v) => v.body,
    success: "Status updated",
    silent: true,
    onSuccess: () => {
      setRejectOpen(false);
      setPublishOpen(false);
      setReason("");
      setPlaceholderPrompt(null);
    },
  });
  const del = useProjectMutation<undefined>("del", `/content/${itemId}`, { success: "Content item deleted", onSuccess: onClose });

  const run = (action: string, body: Record<string, unknown> = {}) =>
    act.mutate(
      { action, body },
      {
        onError: (err) => {
          if (err instanceof ApiError && err.status === 409 && /placeholder/i.test(err.message)) setPlaceholderPrompt(err.message);
          else toast.error(errorMessage(err));
        },
      },
    );

  const d = q.data;
  const item = d?.item;
  const allowed = new Set(d?.allowedActions ?? []);
  const show = (a: string) => allowed.has(a) && (MANAGER_ACTIONS.has(a) ? can("manage") : can("write"));

  return (
    <Sheet
      open={itemId !== null}
      onOpenChange={(o) => {
        if (!o) {
          setEditing(false);
          onClose();
        }
      }}
      width="max-w-3xl"
      title={item ? `#${item.id} · ${item.title}` : "Content item"}
      description={item ? `${item.typeLabel} · created ${fmtDateTime(item.createdAt)}${item.createdByName ? ` by ${item.createdByName}` : ""}` : undefined}
      footer={
        item && can("manage") ? (
          <Button variant="ghost" className="mr-auto text-destructive" onClick={() => del.mutate(undefined)} loading={del.isPending}>
            Delete
          </Button>
        ) : null
      }
    >
      {q.isLoading ? (
        <LoadingBlock />
      ) : q.error ? (
        <ErrorState error={q.error} />
      ) : item && d ? (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={item.status} />
            <SourceBadge source={genSource(item.generatedBy)} />
            <span className="text-xs text-muted-foreground">{item.label}</span>
            {item.verifyPlaceholders ? <Badge variant="warning">{item.verifyPlaceholders} [VERIFY] placeholders to resolve</Badge> : <Badge variant="success">No placeholders</Badge>}
          </div>

          <div className="rounded-md border border-sky-500/40 bg-sky-500/10 p-2 text-xs">
            <Upload className="mr-1 inline size-3.5" /> Manual publish only — nothing is pushed to the live site. "Mark as published" only records that a person published it.
          </div>

          <div className="flex flex-wrap gap-2">
            {show("submit") ? (
              <Button size="sm" onClick={() => run("submit")} loading={act.isPending}>
                <Send /> Submit for review
              </Button>
            ) : null}
            {show("approve") ? (
              <Button size="sm" onClick={() => run("approve")} loading={act.isPending}>
                <ThumbsUp /> Approve
              </Button>
            ) : null}
            {show("reject") ? (
              <Button size="sm" variant="outline" onClick={() => setRejectOpen(true)}>
                <ThumbsDown /> Reject
              </Button>
            ) : null}
            {show("publish") ? (
              <Button size="sm" variant="secondary" onClick={() => setPublishOpen(true)}>
                <Upload /> Mark as published
              </Button>
            ) : null}
            {show("reopen") ? (
              <Button size="sm" variant="outline" onClick={() => run("reopen")} loading={act.isPending}>
                <RotateCcw /> Reopen as draft
              </Button>
            ) : null}
            {show("archive") ? (
              <Button size="sm" variant="ghost" onClick={() => run("archive")} loading={act.isPending}>
                <Archive /> Archive
              </Button>
            ) : null}
            {can("write") && !editing ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setDraft({ title: item.title, body: item.body ?? "", note: "" });
                  setEditing(true);
                }}
              >
                <Pencil /> Edit
              </Button>
            ) : null}
            {!can("manage") && allowed.has("approve") ? <span className="self-center text-xs text-muted-foreground">Awaiting manager approval.</span> : null}
          </div>

          {placeholderPrompt ? (
            <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
              <p>{placeholderPrompt}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setPlaceholderPrompt(null)}>
                  Cancel
                </Button>
                <Button size="sm" onClick={() => run("approve", { acknowledgePlaceholders: true })} loading={act.isPending}>
                  Approve anyway (placeholders acknowledged)
                </Button>
              </div>
            </div>
          ) : null}

          {typeof item.meta.rejectionReason === "string" ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs">Rejected: {item.meta.rejectionReason}</div>
          ) : null}
          {typeof item.meta.publishedAt === "string" ? (
            <div className="rounded-md border p-2 text-xs">
              Recorded as published {fmtDateTime(item.meta.publishedAt)}
              {item.meta.publishedUrl ? ` at ${String(item.meta.publishedUrl)}` : ""}.
            </div>
          ) : null}

          <Tabs defaultValue="body">
            <TabsList>
              <TabsTrigger value="body">Content</TabsTrigger>
              <TabsTrigger value="meta">Meta & SEO fields</TabsTrigger>
              <TabsTrigger value="history">History ({d.versions.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="body" className="pt-3">
              {editing ? (
                <form
                  className="space-y-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    patch.mutate({ title: draft.title, body: draft.body, note: draft.note || undefined });
                  }}
                >
                  <Field label="Title">
                    <Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} maxLength={300} required />
                  </Field>
                  <Field label="Body (markdown)">
                    <Textarea value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} rows={18} className="font-mono text-xs" />
                  </Field>
                  <Field label="Change note">
                    <Input value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} maxLength={1000} />
                  </Field>
                  {["approved", "published", "in_review"].includes(item.status) ? <p className="text-xs text-amber-600">Saving changes returns this item to draft for re-review.</p> : null}
                  <div className="flex gap-2">
                    <Button type="button" variant="outline" onClick={() => setEditing(false)}>
                      <X /> Cancel
                    </Button>
                    <Button type="submit" loading={patch.isPending}>
                      <Check /> Save
                    </Button>
                  </div>
                </form>
              ) : item.body ? (
                <HighlightVerify text={item.body} className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-md border bg-muted/20 p-3 font-mono text-xs leading-relaxed" />
              ) : (
                <EmptyState title="No body" />
              )}
            </TabsContent>
            <TabsContent value="meta" className="pt-3">
              <MetaView meta={item.meta} />
              {d.calendar.length ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  Linked calendar: {d.calendar.map((c) => `${c.publish_date} ${c.title} (${titleCase(c.review_status)})`).join("; ")}
                </p>
              ) : null}
            </TabsContent>
            <TabsContent value="history" className="pt-3">
              <ol className="space-y-2">
                {d.versions.map((v) => (
                  <li key={v.id} className="flex items-start gap-3 rounded-md border p-2">
                    <Badge variant="outline">v{v.version}</Badge>
                    <div className="flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{titleCase(v.action)}</span>
                        <StatusBadge status={v.status} />
                        <span className="text-xs text-muted-foreground">
                          {v.user_name ?? "system"} · {fmtRelative(v.created_at)}
                        </span>
                      </div>
                      {v.note ? <p className="text-xs text-muted-foreground">{v.note}</p> : null}
                    </div>
                  </li>
                ))}
              </ol>
            </TabsContent>
          </Tabs>

          <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Reject content</DialogTitle>
                <DialogDescription>Explain what needs to change. The reason is stored in the review history.</DialogDescription>
              </DialogHeader>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={4} placeholder="e.g. Fee wording must come from the approved pricing sheet." />
              <DialogFooter>
                <Button variant="outline" onClick={() => setRejectOpen(false)}>
                  Cancel
                </Button>
                <Button variant="destructive" disabled={!reason.trim()} loading={act.isPending} onClick={() => run("reject", { note: reason.trim() })}>
                  Reject
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <Dialog open={publishOpen} onOpenChange={setPublishOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Mark as published</DialogTitle>
                <DialogDescription>Manual publish only — nothing is pushed to the live site. Record the URL where your team published it.</DialogDescription>
              </DialogHeader>
              <Field label="Published URL (optional)">
                <Input type="url" value={publishedUrl} onChange={(e) => setPublishedUrl(e.target.value)} placeholder="https://premierpayfast.com/blog/…" />
              </Field>
              <DialogFooter>
                <Button variant="outline" onClick={() => setPublishOpen(false)}>
                  Cancel
                </Button>
                <Button loading={act.isPending} onClick={() => run("mark-published", { publishedUrl: publishedUrl || null })}>
                  Record as published
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      ) : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------- page
export default function ContentPage() {
  const { p } = useSession();
  const types = useProjectQuery<TypesResponse>("/content/types");
  const [filters, setFilters] = useState({ type: "", status: "", product: "", q: "" });
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<number | null>(null);
  const list = useProjectQuery<ListResponse>(`/content${qs({ ...filters, page, pageSize: 25 })}`);
  const by = list.data?.byStatus ?? {};
  const setF = (k: keyof typeof filters, v: string) => {
    setFilters((f) => ({ ...f, [k]: v }));
    setPage(1);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Content Intelligence"
        icon={FileText}
        description="Briefs, outlines, drafts and SEO metadata built from keyword, page and audit data. Every item is a draft until a manager approves it; publishing is manual."
        actions={
          <Button asChild variant="outline">
            <a href={downloadUrl(`${p}/content/export.csv`)} download>
              <Download /> Export CSV
            </a>
          </Button>
        }
      />

      <div className="grid gap-4 md:grid-cols-4">
        <StatCard label="Drafts" value={by.draft ?? 0} source="verified" />
        <StatCard label="In review" value={by.in_review ?? 0} source="verified" />
        <StatCard label="Approved" value={by.approved ?? 0} source="verified" />
        <StatCard label="Recorded as published" value={by.published ?? 0} sub="Manual publish only" source="verified" />
      </div>

      <QueryState query={types}>{(t) => <GeneratorCard types={t} />}</QueryState>

      <Card>
        <CardHeader>
          <CardTitle>Content items</CardTitle>
          <CardDescription>Click an item to review its fields, edit it or move it through the approval workflow.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-2 md:grid-cols-4">
            <Input placeholder="Search title or keyword" value={filters.q} onChange={(e) => setF("q", e.target.value)} />
            <Select value={filters.type} onChange={(e) => setF("type", e.target.value)}>
              <option value="">All types</option>
              {types.data?.types.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </Select>
            <Select value={filters.status} onChange={(e) => setF("status", e.target.value)}>
              <option value="">All statuses (excl. archived)</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {titleCase(s)} {by[s] !== undefined ? `(${by[s]})` : ""}
                </option>
              ))}
            </Select>
            <Select value={filters.product} onChange={(e) => setF("product", e.target.value)}>
              <option value="">All products</option>
              {types.data?.products.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.name}
                </option>
              ))}
            </Select>
          </div>
          <QueryState query={list}>
            {(data) =>
              data.items.length ? (
                <>
                  <Table>
                    <THead>
                      <TR>
                        <TH>Title</TH>
                        <TH>Type</TH>
                        <TH>Keyword</TH>
                        <TH>Status</TH>
                        <TH>Source</TH>
                        <TH>Placeholders</TH>
                        <TH>Updated</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {data.items.map((it) => (
                        <TR key={it.id} className="cursor-pointer" onClick={() => setOpenId(it.id)}>
                          <TD className="max-w-[320px]">
                            <div className="truncate font-medium">{it.title}</div>
                            <div className="truncate text-xs text-muted-foreground">{it.excerpt?.replace(/[#*_`>]/g, "").slice(0, 120)}</div>
                          </TD>
                          <TD>{it.typeLabel}</TD>
                          <TD>{it.targetKeyword ?? "—"}</TD>
                          <TD>
                            <StatusBadge status={it.status} />
                          </TD>
                          <TD>
                            <SourceBadge source={genSource(it.generatedBy)} />
                          </TD>
                          <TD>{it.verifyPlaceholders ? <Badge variant="warning">{it.verifyPlaceholders}</Badge> : "—"}</TD>
                          <TD className="whitespace-nowrap text-xs text-muted-foreground">{fmtRelative(it.updatedAt)}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                  <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
                </>
              ) : (
                <EmptyState icon={History} title="No content items" description="Generate a brief, outline or meta suggestions above to get started." />
              )
            }
          </QueryState>
        </CardContent>
      </Card>

      <ItemSheet itemId={openId} onClose={() => setOpenId(null)} />
    </div>
  );
}
