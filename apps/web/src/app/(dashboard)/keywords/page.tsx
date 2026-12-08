"use client";

import { Download, FileSpreadsheet, KeyRound, ListPlus, MoreHorizontal, Plus, Search, Sparkles, Trash2, Wand2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { BarList, TimeSeriesChart } from "@/components/charts";
import { EmptyState, Freshness, KeyValue, PageHeader, Pagination, QueryState, SourceBadge, StatCard } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, TH, THead, TR, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger, Sheet, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Tooltip } from "@/components/ui/tooltip";
import { downloadUrl } from "@/lib/api";
import { useApiQuery, useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { cn, fmtDate, fmtDateTime, fmtNum, fmtPct, qs, shortUrl, titleCase } from "@/lib/utils";
import { INTENTS, PRODUCTS, productName, type ClusterDto, type KeywordDetail, type KeywordDto, type KeywordList, type KeywordSummary, type ScoringDoc } from "./types";

const DASH = <span className="text-muted-foreground">—</span>;

// ====================================================================== small cells
function MetricCell({ value, source, format }: { value: number | null; source: string | null; format?: (v: number) => string }) {
  if (value === null || value === undefined) {
    return (
      <Tooltip content="Unavailable: no data source has provided this value yet.">
        <span className="text-muted-foreground">—</span>
      </Tooltip>
    );
  }
  return (
    <Tooltip content={`Source: ${source === "dataforseo" ? "DataForSEO (Pakistan, en)" : source ?? "unknown"}`}>
      <span className="tabular">{format ? format(value) : fmtNum(value)}</span>
    </Tooltip>
  );
}

const PRIORITY_VARIANT: Record<string, "danger" | "warning" | "secondary"> = { high: "danger", medium: "warning", low: "secondary" };

function ScoreCell({ k }: { k: KeywordDto }) {
  const b = k.scoreBreakdown;
  const content = (
    <div className="max-w-xs space-y-1.5 text-xs">
      <div className="font-medium">Opportunity score breakdown</div>
      {b.components.map((c) => (
        <div key={c.key} className="flex justify-between gap-3">
          <span className={c.available ? "" : "text-muted-foreground line-through"}>
            {c.label} ({c.weight})
          </span>
          <span className="tabular">{c.available && c.value !== null ? `${Math.round(c.value * 100)}%` : "missing"}</span>
        </div>
      ))}
      <div className="border-t pt-1 text-muted-foreground">
        Data coverage {Math.round(b.coverage * 100)}%{b.missing.length ? `. Missing: ${b.missing.join(", ")}` : ""}.
        {b.provisional ? " Provisional: less than half the weight is backed by data, so priority is capped at medium." : ""}
      </div>
    </div>
  );
  return (
    <Tooltip content={content}>
      <span className="inline-flex items-center gap-1.5">
        {k.opportunityScore === null ? DASH : <span className="tabular font-medium">{k.opportunityScore.toFixed(1)}</span>}
        {b.provisional ? (
          <Badge variant="warning" className="px-1 py-0 text-[10px]">
            provisional
          </Badge>
        ) : null}
      </span>
    </Tooltip>
  );
}

function PositionCell({ k }: { k: KeywordDto }) {
  const pos = k.currentPosition ?? k.gsc?.position ?? null;
  if (pos === null) return k.positionSource ? <span className="text-xs text-muted-foreground">not in top 100</span> : DASH;
  const label = k.positionLabel ?? (k.currentPosition === null ? "GSC average position" : "Position");
  return (
    <Tooltip content={`${label}${k.lastRankCheckAt ? `, checked ${fmtDateTime(k.lastRankCheckAt)}` : ""}`}>
      <span className="tabular">
        {pos.toFixed(1)}
        {k.positionChange !== null && k.positionChange !== 0 ? (
          <span className="ml-1 text-[11px]" style={{ color: k.positionChange > 0 ? "var(--delta-up)" : "var(--delta-down)" }}>
            {k.positionChange > 0 ? "▲" : "▼"}
            {Math.abs(k.positionChange)}
          </span>
        ) : null}
      </span>
    </Tooltip>
  );
}

// ====================================================================== KPIs
function Kpis() {
  const q = useProjectQuery<KeywordSummary>("/keywords/summary");
  const s = q.data;
  return (
    <div className="grid gap-4 md:grid-cols-5">
      <StatCard label="Keywords" value={fmtNum(s?.total)} loading={q.isLoading} sub={s ? `${s.tracked} tracked, ${s.unclustered} unclustered` : undefined} icon={KeyRound} />
      <StatCard
        label="With search volume"
        value={s ? `${s.withVolume} / ${s.total}` : "—"}
        loading={q.isLoading}
        sub={s?.withVolume ? "Pakistan monthly volume" : "Connect DataForSEO for volumes"}
        source={s?.withVolume ? "dataforseo" : "unavailable"}
      />
      <StatCard label="Total volume" value={fmtNum(s?.totalVolume)} loading={q.isLoading} unavailable={s && s.totalVolume === null ? "No volume data yet." : null} sub={s?.totalVolumeNote ?? undefined} source={s?.totalVolume !== null && s ? "dataforseo" : null} />
      <StatCard label="Top 10 positions" value={fmtNum(s?.top10)} loading={q.isLoading} sub={s ? `${s.top3} in the top 3` : undefined} />
      <StatCard label="High priority" value={fmtNum(s?.highPriority)} loading={q.isLoading} sub="Opportunity score ≥ 70" source="rule_based" />
    </div>
  );
}

// ====================================================================== dialogs
function AddKeywordDialog({ open, onOpenChange, clusters }: { open: boolean; onOpenChange: (o: boolean) => void; clusters: ClusterDto[] }) {
  const [form, setForm] = useState({ keyword: "", product: "", clusterId: "", intent: "", relevance: "", tracked: true });
  const add = useProjectMutation<Record<string, unknown>>("post", "/keywords", { success: "Keyword added", onSuccess: () => onOpenChange(false) });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add keyword</DialogTitle>
          <DialogDescription>Cluster, product and intent are suggested by rules when left empty. Volume stays unavailable until enrichment.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Field label="Keyword">
            <Input value={form.keyword} onChange={(e) => setForm({ ...form, keyword: e.target.value })} placeholder="e.g. payment gateway for Shopify Pakistan" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Product">
              <Select value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value })}>
                <option value="">Auto (rules)</option>
                {PRODUCTS.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Cluster">
              <Select value={form.clusterId} onChange={(e) => setForm({ ...form, clusterId: e.target.value })}>
                <option value="">Auto (rules)</option>
                {clusters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Intent">
              <Select value={form.intent} onChange={(e) => setForm({ ...form, intent: e.target.value })}>
                <option value="">Auto (heuristic)</option>
                {INTENTS.map((i) => (
                  <option key={i} value={i}>
                    {titleCase(i)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Business relevance (1-5)">
              <Select value={form.relevance} onChange={(e) => setForm({ ...form, relevance: e.target.value })}>
                <option value="">Not set</option>
                {[5, 4, 3, 2, 1].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={form.tracked} onCheckedChange={(v) => setForm({ ...form, tracked: v })} /> Track rankings
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            loading={add.isPending}
            disabled={!form.keyword.trim()}
            onClick={() =>
              add.mutate({
                keyword: form.keyword.trim(),
                product: form.product || null,
                clusterId: form.clusterId ? Number(form.clusterId) : null,
                intent: form.intent || null,
                businessRelevance: form.relevance ? Number(form.relevance) : null,
                isTracked: form.tracked,
              })
            }
          >
            Add keyword
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BulkAddDialog({ open, onOpenChange, clusters }: { open: boolean; onOpenChange: (o: boolean) => void; clusters: ClusterDto[] }) {
  const [text, setText] = useState("");
  const [product, setProduct] = useState("");
  const [clusterId, setClusterId] = useState("");
  const [tracked, setTracked] = useState(false);
  const count = useMemo(() => new Set(text.split(/[\r\n,;\t]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)).size, [text]);
  const add = useProjectMutation<Record<string, unknown>, { created: number; existing: string[] }>("post", "/keywords/bulk", {
    success: (r) => `${r.created} keyword(s) added${r.existing.length ? `, ${r.existing.length} already existed` : ""}`,
    onSuccess: () => {
      setText("");
      onOpenChange(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>Bulk add keywords</DialogTitle>
          <DialogDescription>Paste one keyword per line (commas, semicolons and tabs also work). Duplicates are skipped.</DialogDescription>
        </DialogHeader>
        <Textarea rows={10} value={text} onChange={(e) => setText(e.target.value)} placeholder={"payment gateway Pakistan\nPOS machine price in Pakistan\nwhat is Raast"} />
        <div className="grid grid-cols-3 gap-3">
          <Field label="Product">
            <Select value={product} onChange={(e) => setProduct(e.target.value)}>
              <option value="">Auto (rules)</option>
              {PRODUCTS.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Cluster">
            <Select value={clusterId} onChange={(e) => setClusterId(e.target.value)}>
              <option value="">Auto (rules)</option>
              {clusters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <label className="flex items-end gap-2 pb-2 text-sm">
            <Switch checked={tracked} onCheckedChange={setTracked} /> Track rankings
          </label>
        </div>
        <DialogFooter>
          <span className="mr-auto text-xs text-muted-foreground">{count} unique keyword(s)</span>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={add.isPending} disabled={!count} onClick={() => add.mutate({ text, product: product || null, clusterId: clusterId ? Number(clusterId) : null, isTracked: tracked })}>
            Add {count || ""} keywords
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type ActionKind = "discover" | "enrich" | "import" | null;

function DataActionDialog({ kind, onClose, integrations }: { kind: ActionKind; onClose: () => void; integrations?: KeywordList["integrations"] }) {
  const [seeds, setSeeds] = useState("");
  const [method, setMethod] = useState("ideas");
  const [maxNew, setMaxNew] = useState("100");
  const [minVolume, setMinVolume] = useState("10");
  const [minImpressions, setMinImpressions] = useState("10");
  const [onlyMissing, setOnlyMissing] = useState(true);
  const discover = useProjectMutation<Record<string, unknown>, { added: number; returned: number }>("post", "/keywords/discover", { success: (r) => `${r.added} new keyword ideas added (of ${r.returned} returned)`, onSuccess: onClose });
  const enrich = useProjectMutation<Record<string, unknown>, { updated: number; requested: number }>("post", "/keywords/enrich", { success: (r) => `${r.updated} of ${r.requested} keywords enriched`, onSuccess: onClose });
  const imp = useProjectMutation<Record<string, unknown>, { added: number; refreshed: number }>("post", "/keywords/import-gsc", { success: (r) => `${r.added} GSC queries added, ${r.refreshed} keywords refreshed`, onSuccess: onClose });
  const needsDfs = kind === "discover" || kind === "enrich";
  const ready = needsDfs ? integrations?.dataforseo : integrations?.gscData;
  return (
    <Dialog open={kind !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{kind === "discover" ? "Discover keywords (DataForSEO)" : kind === "enrich" ? "Enrich keywords (DataForSEO)" : "Import Search Console queries"}</DialogTitle>
          <DialogDescription>
            {kind === "discover"
              ? "Expands seed keywords with DataForSEO Labs ideas or suggestions for Pakistan. New keywords are added untracked. Paid call, counted against the monthly budget."
              : kind === "enrich"
                ? "Fetches Google Ads search volume and CPC plus DataForSEO Labs difficulty and intent. Values the provider does not return stay unavailable. Paid call."
                : "Adds queries from synced GSC data (last 28 days) and refreshes clicks, impressions and average position on existing keywords."}
          </DialogDescription>
        </DialogHeader>
        {!ready ? (
          <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
            {needsDfs ? "DataForSEO is not connected. Add credentials on the Integrations page; the request will be refused until then." : "No Search Console query data has been synced yet. Connect GSC and run a sync first."}
          </p>
        ) : null}
        {kind === "discover" ? (
          <div className="grid gap-3">
            <Field label="Seeds" help="Leave empty to use the 18 seed keywords from the brief.">
              <Textarea rows={4} value={seeds} onChange={(e) => setSeeds(e.target.value)} />
            </Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Method">
                <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                  <option value="ideas">Keyword ideas</option>
                  <option value="suggestions">Suggestions (contain seed)</option>
                </Select>
              </Field>
              <Field label="Max new">
                <Input type="number" value={maxNew} onChange={(e) => setMaxNew(e.target.value)} />
              </Field>
              <Field label="Min volume">
                <Input type="number" value={minVolume} onChange={(e) => setMinVolume(e.target.value)} />
              </Field>
            </div>
          </div>
        ) : kind === "enrich" ? (
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={onlyMissing} onCheckedChange={setOnlyMissing} /> Only keywords without data (cheaper)
          </label>
        ) : (
          <Field label="Minimum impressions for new queries">
            <Input type="number" value={minImpressions} onChange={(e) => setMinImpressions(e.target.value)} />
          </Field>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={discover.isPending || enrich.isPending || imp.isPending}
            onClick={() => {
              if (kind === "discover") discover.mutate({ method, seeds: seeds.split(/\r?\n/).map((s) => s.trim()).filter(Boolean), maxNew: Number(maxNew) || 100, minVolume: Number(minVolume) || 0 });
              else if (kind === "enrich") enrich.mutate({ onlyMissing });
              else imp.mutate({ minImpressions: Number(minImpressions) || 0 });
            }}
          >
            Run
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ====================================================================== detail sheet
function KeywordSheet({ id, onClose, clusters }: { id: number | null; onClose: () => void; clusters: ClusterDto[] }) {
  const { can } = useSession();
  const q = useProjectQuery<KeywordDetail>(id ? `/keywords/${id}` : null);
  const [edit, setEdit] = useState<Record<string, string | boolean>>({});
  useEffect(() => setEdit({}), [id]);
  const save = useProjectMutation<Record<string, unknown>>("patch", `/keywords/${id}`, { success: "Keyword updated", onSuccess: () => setEdit({}) });
  const del = useProjectMutation<undefined>("del", `/keywords/${id}`, { success: "Keyword deleted", onSuccess: onClose });
  const k = q.data;
  const val = (key: string, fallback: string | boolean) => (key in edit ? edit[key] : fallback);
  const series = useMemo(() => {
    if (!k) return { source: null as string | null, points: [] as Array<Record<string, unknown>> };
    const src = k.positionSource ?? k.history[0]?.source ?? null;
    const device = src === "gsc" ? "all" : "desktop";
    const pts = k.history
      .filter((h) => h.source === src && h.device === device)
      .map((h) => ({ date: h.check_date, position: h.position }))
      .reverse();
    return { source: src, points: pts };
  }, [k]);
  return (
    <Sheet
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      title={k?.keyword ?? "Keyword"}
      description={k ? `${k.sourceLabel}${k.clusterName ? ` · ${k.clusterName}` : ""}` : undefined}
      footer={
        k && can("write") ? (
          <>
            <Button variant="destructive" size="sm" loading={del.isPending} onClick={() => confirm(`Delete "${k.keyword}" and its rank history?`) && del.mutate(undefined)}>
              <Trash2 /> Delete
            </Button>
            <Button
              size="sm"
              loading={save.isPending}
              disabled={!Object.keys(edit).length}
              onClick={() => {
                const body: Record<string, unknown> = {};
                for (const [key, v] of Object.entries(edit)) {
                  if (key === "businessRelevance" || key === "clusterId") body[key] = v === "" ? null : Number(v);
                  else if (key === "product" || key === "intent" || key === "targetUrl" || key === "notes") body[key] = v === "" ? null : v;
                  else body[key] = v;
                }
                save.mutate(body);
              }}
            >
              Save changes
            </Button>
          </>
        ) : undefined
      }
    >
      <QueryState query={q}>
        {(k) => (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MiniStat label="Volume (PK)" value={<MetricCell value={k.volume} source={k.volumeSource} />} />
              <MiniStat label="Difficulty" value={<MetricCell value={k.difficulty} source={k.volumeSource} />} />
              <MiniStat label="CPC (USD)" value={<MetricCell value={k.cpc} source={k.volumeSource} format={(v) => `$${v.toFixed(2)}`} />} />
              <MiniStat label="Opportunity" value={<ScoreCell k={k} />} />
            </div>
            <div className="flex flex-wrap gap-2">
              <SourceBadge source={k.volumeSource ?? "unavailable"} />
              {k.intentSource ? <Badge variant="outline">Intent: {k.intentSource === "rule" ? "heuristic" : k.intentSource}</Badge> : null}
              {k.isBranded ? <Badge variant="violet">Branded</Badge> : null}
              {k.isSeed ? <Badge variant="info">Seed (brief)</Badge> : null}
              <Freshness at={k.lastEnrichedAt} label="Enriched" />
            </div>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Rank history</CardTitle>
                <CardDescription>{series.source === "gsc" ? "GSC average position (28-day, impression-weighted)." : series.source === "dataforseo" ? "Live SERP rank from DataForSEO (desktop, Pakistan)." : "Not checked yet."} Lower is better.</CardDescription>
              </CardHeader>
              <CardContent>
                {series.points.length ? (
                  <TimeSeriesChart data={series.points} series={[{ key: "position", label: "Position", slot: 0 }]} area={false} reversed format={(v) => v.toFixed(1)} height={180} />
                ) : (
                  <EmptyState title="No rank checks yet" description="Run a rank check in Rank Tracker (GSC or DataForSEO)." />
                )}
                <KeyValue
                  className="mt-3"
                  items={[
                    ["Current position", k.currentPosition !== null ? `${k.currentPosition} (${k.positionLabel})` : k.positionSource ? "Not in top 100" : "—"],
                    ["Ranking URL", k.currentUrl ? shortUrl(k.currentUrl) : "—"],
                    ["GSC (28 days)", k.gsc ? `${fmtNum(k.gsc.clicks)} clicks · ${fmtNum(k.gsc.impressions)} impressions · CTR ${fmtPct(k.gsc.ctr, 2)} · avg pos ${k.gsc.position ?? "—"}` : "—"],
                  ]}
                />
              </CardContent>
            </Card>

            {k.competitorPositions.length ? (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Competitor positions</CardTitle>
                  <CardDescription>From DataForSEO ranked keywords.</CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TBody>
                      {k.competitorPositions.map((c) => (
                        <TR key={c.domain}>
                          <TD className="text-xs">{c.name}</TD>
                          <TD className="text-right tabular text-xs">{c.position ?? "—"}</TD>
                          <TD className="text-xs text-muted-foreground">{fmtDate(c.checked_at)}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </CardContent>
              </Card>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Product">
                <Select disabled={!can("write")} value={String(val("product", k.product ?? ""))} onChange={(e) => setEdit({ ...edit, product: e.target.value })}>
                  <option value="">None</option>
                  {PRODUCTS.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Cluster">
                <Select disabled={!can("write")} value={String(val("clusterId", k.clusterId ? String(k.clusterId) : ""))} onChange={(e) => setEdit({ ...edit, clusterId: e.target.value })}>
                  <option value="">Unclustered</option>
                  {clusters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Intent">
                <Select disabled={!can("write")} value={String(val("intent", k.intent ?? ""))} onChange={(e) => setEdit({ ...edit, intent: e.target.value })}>
                  <option value="">Unknown</option>
                  {INTENTS.map((i) => (
                    <option key={i} value={i}>
                      {titleCase(i)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Business relevance">
                <Select disabled={!can("write")} value={String(val("businessRelevance", k.businessRelevance ? String(k.businessRelevance) : ""))} onChange={(e) => setEdit({ ...edit, businessRelevance: e.target.value })}>
                  <option value="">Not set</option>
                  {[5, 4, 3, 2, 1].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Target page" help={k.recommendedUrl ? `Recommended: ${shortUrl(k.recommendedUrl)}` : undefined}>
                <Input disabled={!can("write")} value={String(val("targetUrl", k.targetUrl ?? ""))} onChange={(e) => setEdit({ ...edit, targetUrl: e.target.value })} placeholder="https://www.premierpayfast.com/..." />
              </Field>
              <div className="flex items-end gap-4 pb-2 text-sm">
                <label className="flex items-center gap-2">
                  <Switch disabled={!can("write")} checked={Boolean(val("isTracked", k.isTracked))} onCheckedChange={(v) => setEdit({ ...edit, isTracked: v })} /> Tracked
                </label>
                <label className="flex items-center gap-2">
                  <Switch disabled={!can("write")} checked={Boolean(val("isBranded", k.isBranded))} onCheckedChange={(v) => setEdit({ ...edit, isBranded: v })} /> Branded
                </label>
              </div>
            </div>
            <Field label="Notes">
              <Textarea disabled={!can("write")} rows={3} value={String(val("notes", k.notes ?? ""))} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
            </Field>
          </div>
        )}
      </QueryState>
    </Sheet>
  );
}

function MiniStat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold">{value}</div>
    </div>
  );
}

// ====================================================================== keyword table
function KeywordsTab({ clusters, onOpen, integrationsOut }: { clusters: ClusterDto[]; onOpen: (id: number) => void; integrationsOut: (i: KeywordList["integrations"]) => void }) {
  const { p, can } = useSession();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [f, setF] = useState({ clusterId: "", product: "", intent: "", tracked: "", hasVolume: "", priority: "", source: "", sort: "" });
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  useEffect(() => {
    const t = setTimeout(() => setTerm(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(1), [term, f]);
  const filters = { ...f, q: term };
  const q = useProjectQuery<KeywordList>(`/keywords${qs({ ...filters, page, pageSize: 50 })}`);
  useEffect(() => {
    if (q.data) integrationsOut(q.data.integrations);
  }, [q.data, integrationsOut]);
  const bulk = useProjectMutation<Record<string, unknown>, { updated?: number; deleted?: number }>("post", "/keywords/bulk-update", {
    success: (r) => (r.deleted !== undefined ? `${r.deleted} keyword(s) deleted` : `${r.updated} keyword(s) updated`),
    onSuccess: () => setSelected(new Set()),
  });
  const ids = [...selected];
  const toggle = (id: number) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const sortBy = (col: string) => setF({ ...f, sort: f.sort === `-${col}` ? col : `-${col}` });
  const SortTH = ({ col, children, className }: { col: string; children: React.ReactNode; className?: string }) => (
    <TH className={cn("cursor-pointer select-none", className)} onClick={() => sortBy(col)}>
      {children}
      {f.sort === `-${col}` ? " ↓" : f.sort === col ? " ↑" : ""}
    </TH>
  );
  return (
    <Card>
      <CardContent className="pt-5">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search keywords…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select className="w-44" value={f.clusterId} onChange={(e) => setF({ ...f, clusterId: e.target.value })} aria-label="Cluster">
            <option value="">All clusters</option>
            <option value="none">Unclustered</option>
            {clusters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          <Select className="w-36" value={f.product} onChange={(e) => setF({ ...f, product: e.target.value })} aria-label="Product">
            <option value="">All products</option>
            <option value="none">No product</option>
            {PRODUCTS.map((x) => (
              <option key={x.key} value={x.key}>
                {x.name}
              </option>
            ))}
          </Select>
          <Select className="w-36" value={f.intent} onChange={(e) => setF({ ...f, intent: e.target.value })} aria-label="Intent">
            <option value="">All intents</option>
            {INTENTS.map((i) => (
              <option key={i} value={i}>
                {titleCase(i)}
              </option>
            ))}
            <option value="none">Unknown</option>
          </Select>
          <Select className="w-32" value={f.tracked} onChange={(e) => setF({ ...f, tracked: e.target.value })} aria-label="Tracked">
            <option value="">Tracked + not</option>
            <option value="true">Tracked</option>
            <option value="false">Not tracked</option>
          </Select>
          <Select className="w-36" value={f.hasVolume} onChange={(e) => setF({ ...f, hasVolume: e.target.value })} aria-label="Volume">
            <option value="">Any volume data</option>
            <option value="true">Has volume</option>
            <option value="false">Volume unavailable</option>
          </Select>
          <Select className="w-32" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })} aria-label="Priority">
            <option value="">Any priority</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </Select>
          <Select className="w-40" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} aria-label="Source">
            <option value="">All sources</option>
            {["brief", "manual", "bulk", "gsc", "dataforseo_idea", "dataforseo_suggestion", "competitor_gap"].map((s) => (
              <option key={s} value={s}>
                {titleCase(s)}
              </option>
            ))}
          </Select>
          <Button asChild size="sm" variant="outline">
            <a href={downloadUrl(`${p}/keywords/export.csv${qs(filters)}`)} download>
              <Download /> CSV
            </a>
          </Button>
          <Button asChild size="sm" variant="outline">
            <a href={downloadUrl(`${p}/keywords/export.xlsx${qs(filters)}`)} download>
              <FileSpreadsheet /> XLSX
            </a>
          </Button>
        </div>

        {selected.size && can("write") ? (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs">
            <span className="font-medium">{selected.size} selected</span>
            <Button size="sm" variant="outline" onClick={() => bulk.mutate({ ids, isTracked: true })}>
              Track
            </Button>
            <Button size="sm" variant="outline" onClick={() => bulk.mutate({ ids, isTracked: false })}>
              Untrack
            </Button>
            <Select className="h-8 w-44" value="" onChange={(e) => e.target.value && bulk.mutate({ ids, clusterId: e.target.value === "none" ? null : Number(e.target.value) })} aria-label="Set cluster">
              <option value="">Set cluster…</option>
              <option value="none">Unclustered</option>
              {clusters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select className="h-8 w-40" value="" onChange={(e) => e.target.value && bulk.mutate({ ids, product: e.target.value === "none" ? null : e.target.value })} aria-label="Set product">
              <option value="">Set product…</option>
              <option value="none">None</option>
              {PRODUCTS.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.name}
                </option>
              ))}
            </Select>
            <Select className="h-8 w-40" value="" onChange={(e) => e.target.value && bulk.mutate({ ids, businessRelevance: Number(e.target.value) })} aria-label="Set relevance">
              <option value="">Set relevance…</option>
              {[5, 4, 3, 2, 1].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
            <Button size="sm" variant="destructive" onClick={() => confirm(`Delete ${selected.size} keyword(s) and their rank history?`) && bulk.mutate({ ids, delete: true })}>
              <Trash2 /> Delete
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </div>
        ) : null}

        <QueryState query={q}>
          {(data) =>
            data.items.length === 0 ? (
              <EmptyState title="No keywords match" description="Adjust the filters or add keywords." />
            ) : (
              <>
                <Table>
                  <THead>
                    <TR>
                      {can("write") ? (
                        <TH className="w-8">
                          <input
                            type="checkbox"
                            aria-label="Select page"
                            checked={data.items.every((i) => selected.has(i.id))}
                            onChange={(e) => setSelected(e.target.checked ? new Set([...selected, ...data.items.map((i) => i.id)]) : new Set([...selected].filter((id) => !data.items.some((i) => i.id === id))))}
                          />
                        </TH>
                      ) : null}
                      <SortTH col="keyword">Keyword</SortTH>
                      <TH>Cluster / product</TH>
                      <TH>Intent</TH>
                      <SortTH col="volume" className="text-right">
                        Volume
                      </SortTH>
                      <SortTH col="difficulty" className="text-right">
                        KD
                      </SortTH>
                      <SortTH col="cpc" className="text-right">
                        CPC
                      </SortTH>
                      <SortTH col="current_position" className="text-right">
                        Position
                      </SortTH>
                      <SortTH col="opportunity_score" className="text-right">
                        Opportunity
                      </SortTH>
                      <TH>Priority</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {data.items.map((k) => (
                      <TR key={k.id} className="cursor-pointer" onClick={() => onOpen(k.id)}>
                        {can("write") ? (
                          <TD onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" aria-label={`Select ${k.keyword}`} checked={selected.has(k.id)} onChange={() => toggle(k.id)} />
                          </TD>
                        ) : null}
                        <TD className="max-w-[280px] text-xs">
                          <div className="truncate font-medium" title={k.keyword}>
                            {k.keyword}
                          </div>
                          <div className="flex gap-1 text-[10px] text-muted-foreground">
                            {k.isTracked ? <span>tracked</span> : null}
                            {k.isBranded ? <span>· branded</span> : null}
                            <span>· {k.sourceLabel}</span>
                          </div>
                        </TD>
                        <TD className="text-xs">
                          <div className="truncate">{k.clusterName ?? <span className="text-muted-foreground">Unclustered</span>}</div>
                          <div className="text-[10px] text-muted-foreground">{productName(k.product)}</div>
                        </TD>
                        <TD className="text-xs">
                          {k.intent ? (
                            <Tooltip content={k.intentSource === "rule" ? "Heuristic from wording (not measured)" : `Source: ${k.intentSource}`}>
                              <span>
                                {titleCase(k.intent)}
                                {k.intentSource === "rule" ? <span className="text-muted-foreground">*</span> : null}
                              </span>
                            </Tooltip>
                          ) : (
                            DASH
                          )}
                        </TD>
                        <TD className="text-right text-xs">
                          <MetricCell value={k.volume} source={k.volumeSource} />
                        </TD>
                        <TD className="text-right text-xs">
                          <MetricCell value={k.difficulty} source={k.volumeSource} />
                        </TD>
                        <TD className="text-right text-xs">
                          <MetricCell value={k.cpc} source={k.volumeSource} format={(v) => `$${v.toFixed(2)}`} />
                        </TD>
                        <TD className="text-right text-xs">
                          <PositionCell k={k} />
                        </TD>
                        <TD className="text-right text-xs">
                          <ScoreCell k={k} />
                        </TD>
                        <TD>{k.priority ? <Badge variant={PRIORITY_VARIANT[k.priority] ?? "secondary"}>{titleCase(k.priority)}</Badge> : DASH}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
                <p className="mt-2 text-[11px] text-muted-foreground">
                  — means unavailable (never zero). Volume, KD and CPC come from DataForSEO for Pakistan when connected. * intent inferred from wording. Positions are labelled by source on hover.
                </p>
              </>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== clusters
function ClustersTab({ clusters, unclustered, loading }: { clusters: ClusterDto[]; unclustered: number; loading: boolean }) {
  const { can } = useSession();
  const [editing, setEditing] = useState<ClusterDto | "new" | null>(null);
  const [form, setForm] = useState({ name: "", product: "", description: "" });
  useEffect(() => {
    if (editing === "new") setForm({ name: "", product: "", description: "" });
    else if (editing) setForm({ name: editing.name, product: editing.product ?? "", description: editing.description ?? "" });
  }, [editing]);
  const create = useProjectMutation<Record<string, unknown>>("post", "/keywords/clusters", { success: "Cluster created", onSuccess: () => setEditing(null) });
  const patch = useProjectMutation<Record<string, unknown>>("patch", () => `/keywords/clusters/${editing !== "new" && editing ? editing.id : 0}`, { success: "Cluster updated", onSuccess: () => setEditing(null) });
  const del = useProjectMutation<number, { keywordsUnassigned: number }>("del", (id) => `/keywords/clusters/${id}`, { success: (r) => `Cluster deleted; ${r.keywordsUnassigned} keyword(s) unassigned` });
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card className="lg:col-span-2">
        <CardHeader className="flex-row items-start justify-between">
          <div>
            <CardTitle>Clusters</CardTitle>
            <CardDescription>{unclustered} keyword(s) are unclustered. Volume totals only include keywords with volume data.</CardDescription>
          </div>
          {can("write") ? (
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus /> New cluster
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          {loading ? null : clusters.length === 0 ? (
            <EmptyState title="No clusters yet" />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Cluster</TH>
                  <TH>Product</TH>
                  <TH className="text-right">Keywords</TH>
                  <TH className="text-right">Tracked</TH>
                  <TH className="text-right">Volume</TH>
                  <TH className="text-right">Avg score</TH>
                  <TH className="text-right">Avg pos.</TH>
                  <TH />
                </TR>
              </THead>
              <TBody>
                {clusters.map((c) => (
                  <TR key={c.id}>
                    <TD className="text-xs font-medium">
                      {c.name}
                      {c.description ? <div className="text-[10px] font-normal text-muted-foreground">{c.description}</div> : null}
                    </TD>
                    <TD className="text-xs">{productName(c.product)}</TD>
                    <TD className="text-right tabular text-xs">{c.keywords}</TD>
                    <TD className="text-right tabular text-xs">{c.tracked}</TD>
                    <TD className="text-right tabular text-xs">
                      {c.totalVolume === null ? DASH : <Tooltip content={`${c.withVolume} of ${c.keywords} keywords have volume (DataForSEO)`}><span>{fmtNum(c.totalVolume)}</span></Tooltip>}
                    </TD>
                    <TD className="text-right tabular text-xs">{c.avgOpportunityScore ?? "—"}</TD>
                    <TD className="text-right tabular text-xs">{c.avgPosition ?? "—"}</TD>
                    <TD className="text-right">
                      {can("write") ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button size="icon-sm" variant="ghost" aria-label="Cluster actions">
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuItem onSelect={() => setEditing(c)}>Edit</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => confirm(`Delete cluster "${c.name}"? Its keywords become unclustered.`) && del.mutate(c.id)}>Delete</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Keywords per cluster</CardTitle>
        </CardHeader>
        <CardContent>
          <BarList items={clusters.filter((c) => c.keywords > 0).map((c) => ({ key: c.id, label: c.name, value: c.keywords }))} />
        </CardContent>
      </Card>
      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing === "new" ? "New cluster" : "Edit cluster"}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <Field label="Name">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Field>
            <Field label="Product">
              <Select value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value })}>
                <option value="">None</option>
                {PRODUCTS.map((x) => (
                  <option key={x.key} value={x.key}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Description">
              <Textarea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </Field>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button
              loading={create.isPending || patch.isPending}
              disabled={!form.name.trim()}
              onClick={() => {
                const body = { name: form.name.trim(), product: form.product || null, description: form.description || null };
                if (editing === "new") create.mutate(body);
                else patch.mutate(body);
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ====================================================================== scoring method
function ScoringTab() {
  const q = useApiQuery<ScoringDoc>("/keywords/scoring");
  return (
    <QueryState query={q}>
      {(d) => (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{d.method.name}</CardTitle>
              <CardDescription>{d.method.formula}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Table>
                <THead>
                  <TR>
                    <TH>Component</TH>
                    <TH className="text-right">Weight</TH>
                    <TH>Value (0-1)</TH>
                  </TR>
                </THead>
                <TBody>
                  {d.method.components.map((c) => (
                    <TR key={c.key}>
                      <TD className="text-xs font-medium">{titleCase(c.key)}</TD>
                      <TD className="text-right tabular text-xs">{c.weight}</TD>
                      <TD className="text-xs text-muted-foreground">{c.value}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              <p className="text-xs">
                <span className="font-medium">Priority: </span>
                {d.method.priority}
              </p>
              <p className="text-xs text-muted-foreground">{d.method.notes}</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Clustering rules</CardTitle>
              <CardDescription>Applied in order; the first match wins. AI refinement (when configured) only handles keywords no rule matches, and its assignments are hypotheses.</CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <THead>
                  <TR>
                    <TH>Cluster</TH>
                    <TH>Product</TH>
                    <TH>Pattern</TH>
                  </TR>
                </THead>
                <TBody>
                  {d.clusterRules.map((r) => (
                    <TR key={r.cluster}>
                      <TD className="text-xs font-medium">{r.cluster}</TD>
                      <TD className="text-xs">{productName(r.product)}</TD>
                      <TD className="max-w-[260px] truncate font-mono text-[10px] text-muted-foreground" title={r.pattern}>
                        {r.pattern}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}
    </QueryState>
  );
}

// ====================================================================== page
export default function Page() {
  const { can } = useSession();
  const [openId, setOpenId] = useState<number | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [action, setAction] = useState<ActionKind>(null);
  const [integrations, setIntegrations] = useState<KeywordList["integrations"]>();
  const clustersQ = useProjectQuery<{ items: ClusterDto[]; unclustered: number }>("/keywords/clusters");
  const summary = useProjectQuery<KeywordSummary>("/keywords/summary");
  const clusters = clustersQ.data?.items ?? [];
  const autoCluster = useProjectMutation<Record<string, unknown>, { assigned: number; byAi: number; ai: { error?: string } }>("post", "/keywords/auto-cluster", {
    success: (r) => `${r.assigned} keyword(s) clustered${r.byAi ? ` (${r.byAi} by AI: review them)` : ""}${r.ai.error ? `. ${r.ai.error}` : ""}`,
  });
  const rescore = useProjectMutation<Record<string, unknown>, { changed: number }>("post", "/keywords/rescore", { success: (r) => `Scores recomputed (${r.changed} changed)` });
  const ds = summary.data?.dataSource;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Keyword Research"
        icon={KeyRound}
        description={
          <span className="flex flex-wrap items-center gap-2">
            Seed keywords, clusters, enrichment and transparent opportunity scores (Pakistan, English).
            {ds ? <SourceBadge source={ds.source} /> : null}
            {ds?.lastSyncAt ? <Freshness at={ds.lastSyncAt} label="Last data update" /> : null}
          </span>
        }
        actions={
          can("write") ? (
            <>
              <Button size="sm" variant="outline" onClick={() => setBulkOpen(true)}>
                <ListPlus /> Bulk add
              </Button>
              <Button size="sm" variant="outline" onClick={() => setAddOpen(true)}>
                <Plus /> Add keyword
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" loading={autoCluster.isPending || rescore.isPending}>
                    <Wand2 /> Actions
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuLabel>Organise (free)</DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => autoCluster.mutate({ onlyUnclustered: true })}>Auto-cluster unclustered (rules)</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => autoCluster.mutate({ onlyUnclustered: true, useAi: true })}>
                    <Sparkles className="h-3.5 w-3.5" /> Auto-cluster with AI refinement
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => rescore.mutate({})}>Recompute opportunity scores</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Data sources</DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => setAction("import")}>Import GSC queries{integrations && !integrations.gscData ? " (no data)" : ""}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setAction("enrich")}>Enrich volume / KD / CPC{integrations && !integrations.dataforseo ? " (not connected)" : ""}</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setAction("discover")}>Discover new keywords{integrations && !integrations.dataforseo ? " (not connected)" : ""}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : null
        }
      />
      <Kpis />
      {integrations && !integrations.dataforseo ? (
        <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
          DataForSEO is not connected, so search volume, keyword difficulty and CPC show as unavailable (—) and opportunity scores are provisional. Nothing is estimated in their place.
        </p>
      ) : null}
      <Tabs defaultValue="keywords">
        <TabsList>
          <TabsTrigger value="keywords">Keywords</TabsTrigger>
          <TabsTrigger value="clusters">Clusters</TabsTrigger>
          <TabsTrigger value="scoring">Scoring method</TabsTrigger>
        </TabsList>
        <TabsContent value="keywords">
          <KeywordsTab clusters={clusters} onOpen={setOpenId} integrationsOut={setIntegrations} />
        </TabsContent>
        <TabsContent value="clusters">
          <ClustersTab clusters={clusters} unclustered={clustersQ.data?.unclustered ?? 0} loading={clustersQ.isLoading} />
        </TabsContent>
        <TabsContent value="scoring">
          <ScoringTab />
        </TabsContent>
      </Tabs>
      <KeywordSheet id={openId} onClose={() => setOpenId(null)} clusters={clusters} />
      <AddKeywordDialog open={addOpen} onOpenChange={setAddOpen} clusters={clusters} />
      <BulkAddDialog open={bulkOpen} onOpenChange={setBulkOpen} clusters={clusters} />
      <DataActionDialog kind={action} onClose={() => setAction(null)} integrations={integrations} />
    </div>
  );
}
