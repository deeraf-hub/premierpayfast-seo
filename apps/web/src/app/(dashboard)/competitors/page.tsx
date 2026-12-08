"use client";

import { BadgeCheck, Download, MoreHorizontal, Pencil, Plus, Radar, RefreshCw, Search, Swords, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState, Freshness, KeyValue, NotConnected, PageHeader, Pagination, QueryState, SourceBadge, StatCard } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, TH, THead, TR, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, Sheet, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Tooltip } from "@/components/ui/tooltip";
import { downloadUrl } from "@/lib/api";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { fmtDate, fmtNum, fmtPct, qs, shortUrl } from "@/lib/utils";

// ====================================================================== types
interface Metrics {
  organicKeywords: number | null;
  organicTrafficEstimate: number | null;
  organicTrafficNote?: string | null;
  positions?: Record<string, number | null> | null;
  backlinks: number | null;
  referringDomains: number | null;
  domainRank: number | null;
  rankedKeywordsFetched?: number | null;
  errors?: string[] | null;
}
interface Competitor {
  id: number;
  domain: string;
  name: string | null;
  type: string;
  typeLabel: string;
  notes: string | null;
  isActive: boolean;
  verified: boolean;
  verifiedAt: string | null;
  verificationNote: string | null;
  serpOverlap: number | null;
  metrics: Metrics | null;
  metricsSource: string | null;
  metricsAvailable: boolean;
  lastAnalyzedAt: string | null;
  createdAt: string;
  keywords: { ranked: number; missing: number; weaker: number; stronger: number } | null;
}
interface CompetitorList {
  items: Competitor[];
  types: Array<{ key: string; label: string; description?: string }> | Record<string, string>;
  dataforseoConfigured: boolean;
  dataSource: { source: string; lastSyncAt: string | null; lastError: string | null };
  refreshing: boolean;
}
interface Comparison {
  columns?: unknown;
  notes: string[] | string | null;
  available: boolean;
  domains: Array<{
    id: number | null;
    name: string | null;
    domain: string;
    isOwn: boolean;
    verified: boolean;
    organicKeywords: number | null;
    organicTrafficEstimate: number | null;
    top3: number | null;
    top10: number | null;
    backlinks: number | null;
    referringDomains: number | null;
    domainRank: number | null;
    checkedAt: string | null;
  }>;
  trackedKeywords: Array<{ keyword: string; ours: number | null; competitors: Record<string, number | null> }>;
}
interface Discovery {
  available: boolean;
  reason?: string;
  keywordsAnalysed: number;
  method: string;
  items: Array<{ domain: string; overlap: number; share: number; avgPosition: number | null; bestPosition: number | null; keywords: string[]; alreadyTracked: boolean }>;
}
interface Gap {
  id: number;
  keyword: string;
  competitorId: number;
  competitor: string | null;
  competitorDomain: string;
  competitorPosition: number | null;
  competitorUrl: string | null;
  volume: number | null;
  volumeSource: string | null;
  ourPosition: number | null;
  ourUrl: string | null;
  gapType: string;
  gapLabel: string;
  inKeywordList: boolean;
  keywordId: number | null;
  checkedAt: string | null;
}
interface GapList {
  items: Gap[];
  total: number;
  page: number;
  pageSize: number;
  gapTypes?: Array<{ key: string; label: string; count?: number }> | Record<string, string>;
}
interface CompKeywordList {
  items: Array<{ id?: number; keyword: string; position: number | null; url: string | null; volume: number | null; ourPosition?: number | null; gapType?: string | null; gapLabel?: string | null; checkedAt?: string | null }>;
  total: number;
  page: number;
  pageSize: number;
}

const TYPE_OPTIONS = [
  { key: "commercial", label: "Commercial competitor", help: "Competes for the same merchants (business rival)." },
  { key: "organic", label: "Search competitor", help: "Ranks for our keywords, may not be a business rival." },
  { key: "both", label: "Both", help: "Business rival that also competes in search." },
];
const typeVariant = (t: string) => (t === "commercial" ? "violet" : t === "organic" ? "info" : "default") as "violet" | "info" | "default";
const dash = (v: number | null | undefined) => (v === null || v === undefined ? "—" : fmtNum(v));
const posText = (v: number | null | undefined) => (v === null || v === undefined ? "—" : String(Math.round(v * 10) / 10));
const notesList = (n: Comparison["notes"]) => (Array.isArray(n) ? n : n ? [n] : []);
const gapTypeList = (g: GapList["gapTypes"]) => (Array.isArray(g) ? g : g ? Object.entries(g).map(([key, label]) => ({ key, label })) : []);

function FetchedOnlyNote() {
  return (
    <p className="text-[11px] text-muted-foreground">
      Competitor metrics are fetched from DataForSEO (Labs and Backlinks APIs) and shown exactly as returned. Nothing is estimated or extrapolated here; a dash means the metric has not been fetched or the
      provider returned nothing. DataForSEO&apos;s own traffic figure is itself a provider estimate and is labelled as such.
    </p>
  );
}

// ====================================================================== competitor form
function CompetitorDialog({ open, onOpenChange, editing, initialDomain }: { open: boolean; onOpenChange: (o: boolean) => void; editing: Competitor | null; initialDomain?: string }) {
  const [domain, setDomain] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState("commercial");
  const [notes, setNotes] = useState("");
  const [verified, setVerified] = useState(false);
  const [active, setActive] = useState(true);
  useEffect(() => {
    if (!open) return;
    setDomain(editing?.domain ?? initialDomain ?? "");
    setName(editing?.name ?? "");
    setType(editing?.type ?? (initialDomain ? "organic" : "commercial"));
    setNotes(editing?.notes ?? "");
    setVerified(editing?.verified ?? false);
    setActive(editing?.isActive ?? true);
  }, [open, editing, initialDomain]);
  const create = useProjectMutation<Record<string, unknown>, Competitor>("post", "/competitors", { success: "Competitor added", onSuccess: () => onOpenChange(false) });
  const update = useProjectMutation<Record<string, unknown>, Competitor>("patch", () => `/competitors/${editing?.id}`, { success: "Competitor updated", onSuccess: () => onOpenChange(false) });
  const body = { domain: domain.trim(), name: name.trim() || null, type, notes: notes.trim() || null, verified };
  const save = () => (editing ? update.mutate({ ...body, isActive: active }) : create.mutate(body));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${editing.domain}` : "Add competitor"}</DialogTitle>
          <DialogDescription>Only add domains you know compete with Premier PayFast. Mark as verified once someone on the team has confirmed it.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field label="Domain">
            <Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="example.com.pk" />
          </Field>
          <Field label="Display name (optional)">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Type" help={TYPE_OPTIONS.find((t) => t.key === type)?.help}>
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              {TYPE_OPTIONS.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Notes">
            <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Why this is a competitor, source of the information…" />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={verified} onCheckedChange={setVerified} /> Verified competitor (confirmed by the team)
          </label>
          {editing ? (
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={active} onCheckedChange={setActive} /> Active (included in refreshes and comparisons)
            </label>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!domain.trim()} loading={create.isPending || update.isPending} onClick={save}>
            {editing ? "Save" : "Add competitor"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ====================================================================== refresh
function RefreshDialog({ open, onOpenChange, configured }: { open: boolean; onOpenChange: (o: boolean) => void; configured: boolean }) {
  const [includeUnverified, setIncludeUnverified] = useState(false);
  const [includeOwn, setIncludeOwn] = useState(true);
  const [limit, setLimit] = useState("200");
  const refresh = useProjectMutation<Record<string, unknown>, { refreshed?: number; competitors?: number; errors?: unknown[] }>("post", "/competitors/refresh", {
    success: (r) => `Refreshed ${r.refreshed ?? r.competitors ?? 0} domain(s)${r.errors?.length ? `, ${r.errors.length} error(s)` : ""}.`,
    onSuccess: () => onOpenChange(false),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Refresh competitor metrics</DialogTitle>
          <DialogDescription>Fetches domain overview, backlink summary and ranked keywords from DataForSEO for each active competitor. Paid API calls.</DialogDescription>
        </DialogHeader>
        {!configured ? <NotConnected provider="DataForSEO" reason="Add DataForSEO credentials on the Integrations page. Without them no competitor metrics can be fetched, and none are estimated." /> : null}
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={includeOwn} onCheckedChange={setIncludeOwn} /> Include premierpayfast.com (for the comparison baseline)
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={includeUnverified} onCheckedChange={setIncludeUnverified} /> Include unverified competitors
          </label>
          <Field label="Ranked keywords per domain" help="Used for keyword gaps. Higher costs more.">
            <Input type="number" value={limit} onChange={(e) => setLimit(e.target.value)} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!configured} loading={refresh.isPending} onClick={() => refresh.mutate({ includeUnverified, includeOwnDomain: includeOwn, rankedLimit: Number(limit) || 200 })}>
            <RefreshCw /> Refresh
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ====================================================================== per-competitor sheet
function CompetitorSheet({ comp, onClose }: { comp: Competitor | null; onClose: () => void }) {
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [comp?.id]);
  const q = useProjectQuery<CompKeywordList>(comp ? `/competitors/${comp.id}/keywords${qs({ page, pageSize: 50 })}` : null);
  const m = comp?.metrics;
  return (
    <Sheet open={comp !== null} onOpenChange={(o) => !o && onClose()} title={comp?.name || comp?.domain || ""} description={comp ? `${comp.domain} · ${comp.typeLabel}` : undefined}>
      {comp ? (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <SourceBadge source={comp.metricsAvailable ? comp.metricsSource ?? "dataforseo" : "unavailable"} />
            {comp.verified ? <Badge variant="success">Verified</Badge> : <Badge variant="warning">Unverified</Badge>}
            {comp.lastAnalyzedAt ? <Freshness at={comp.lastAnalyzedAt} label="Fetched" /> : <span className="text-xs text-muted-foreground">Never fetched</span>}
          </div>
          <KeyValue
            items={[
              ["Organic keywords", dash(m?.organicKeywords)],
              ["Traffic (DataForSEO estimate)", m?.organicTrafficEstimate === null || m?.organicTrafficEstimate === undefined ? "—" : `${fmtNum(m.organicTrafficEstimate)} (provider estimate)`],
              ["Backlinks", dash(m?.backlinks)],
              ["Referring domains", dash(m?.referringDomains)],
              ["Domain rank", dash(m?.domainRank)],
              ["SERP overlap with our keywords", comp.serpOverlap === null ? "—" : fmtNum(comp.serpOverlap)],
              ["Notes", comp.notes ?? "—"],
            ]}
          />
          {m?.errors?.length ? <p className="text-xs" style={{ color: "var(--delta-down)" }}>Fetch errors: {m.errors.join("; ")}</p> : null}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Keywords this competitor ranks for</CardTitle>
              <CardDescription>From DataForSEO ranked keywords, fetched on refresh.</CardDescription>
            </CardHeader>
            <CardContent>
              <QueryState query={q}>
                {(d) =>
                  d.items.length === 0 ? (
                    <EmptyState title="No ranked keywords fetched" description="Refresh this competitor with DataForSEO connected." />
                  ) : (
                    <>
                      <Table>
                        <THead>
                          <TR>
                            <TH>Keyword</TH>
                            <TH className="text-right">Their pos.</TH>
                            <TH className="text-right">Our pos.</TH>
                            <TH className="text-right">Volume</TH>
                            <TH>URL</TH>
                          </TR>
                        </THead>
                        <TBody>
                          {d.items.map((k, i) => (
                            <TR key={k.id ?? `${k.keyword}-${i}`}>
                              <TD className="max-w-[200px] truncate text-xs" title={k.keyword}>
                                {k.keyword}
                              </TD>
                              <TD className="text-right tabular text-xs">{posText(k.position)}</TD>
                              <TD className="text-right tabular text-xs">{posText(k.ourPosition)}</TD>
                              <TD className="text-right tabular text-xs">{dash(k.volume)}</TD>
                              <TD className="max-w-[160px] truncate text-xs text-muted-foreground">{shortUrl(k.url)}</TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                      <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
                    </>
                  )
                }
              </QueryState>
            </CardContent>
          </Card>
        </div>
      ) : null}
    </Sheet>
  );
}

// ====================================================================== tabs
function CompetitorsTab({ data, onEdit, onOpen }: { data: CompetitorList; onEdit: (c: Competitor) => void; onOpen: (c: Competitor) => void }) {
  const { can } = useSession();
  const [typeFilter, setTypeFilter] = useState("");
  const update = useProjectMutation<{ id: number; verified?: boolean; isActive?: boolean }, Competitor>("patch", (v) => `/competitors/${v.id}`, { success: "Updated", body: ({ id: _id, ...rest }) => rest });
  const del = useProjectMutation<{ id: number }, unknown>("del", (v) => `/competitors/${v.id}`, { success: "Competitor deleted" });
  const items = data.items.filter((c) => !typeFilter || c.type === typeFilter);
  return (
    <Card>
      <CardContent className="pt-5">
        <div className="mb-3 flex items-center gap-2">
          <Select className="w-52" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="Type">
            <option value="">All types</option>
            {TYPE_OPTIONS.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </Select>
        </div>
        {items.length === 0 ? (
          <EmptyState icon={Swords} title="No competitors yet" description="Add the competitors you know, or discover search competitors from SERP overlap." />
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Competitor</TH>
                <TH>Type</TH>
                <TH>Verified</TH>
                <TH className="text-right">Organic kw</TH>
                <TH className="text-right">Ref. domains</TH>
                <TH className="text-right">Gaps (missing / weaker)</TH>
                <TH>Fetched</TH>
                <TH className="w-10" />
              </TR>
            </THead>
            <TBody>
              {items.map((c) => (
                <TR key={c.id} className={c.isActive ? "cursor-pointer" : "cursor-pointer opacity-60"} onClick={() => onOpen(c)}>
                  <TD className="text-xs">
                    <div className="font-medium">{c.name || c.domain}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {c.domain}
                      {!c.isActive ? " · inactive" : ""}
                    </div>
                  </TD>
                  <TD>
                    <Badge variant={typeVariant(c.type)}>{c.typeLabel}</Badge>
                  </TD>
                  <TD onClick={(e) => e.stopPropagation()}>
                    {can("write") ? (
                      <Tooltip content={c.verified ? `Verified${c.verifiedAt ? ` ${fmtDate(c.verifiedAt)}` : ""}` : "Not yet confirmed by the team"}>
                        <span>
                          <Switch checked={c.verified} onCheckedChange={(v) => update.mutate({ id: c.id, verified: v })} aria-label="Verified" />
                        </span>
                      </Tooltip>
                    ) : c.verified ? (
                      <BadgeCheck className="h-4 w-4" style={{ color: "var(--delta-up)" }} />
                    ) : (
                      <span className="text-xs text-muted-foreground">No</span>
                    )}
                  </TD>
                  <TD className="text-right tabular text-xs">{dash(c.metrics?.organicKeywords)}</TD>
                  <TD className="text-right tabular text-xs">{dash(c.metrics?.referringDomains)}</TD>
                  <TD className="text-right tabular text-xs">{c.keywords ? `${fmtNum(c.keywords.missing)} / ${fmtNum(c.keywords.weaker)}` : "—"}</TD>
                  <TD className="text-xs text-muted-foreground">{c.lastAnalyzedAt ? fmtDate(c.lastAnalyzedAt) : "never"}</TD>
                  <TD onClick={(e) => e.stopPropagation()}>
                    {can("write") ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="icon-sm" variant="ghost" aria-label="Actions">
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem onSelect={() => onEdit(c)}>
                            <Pencil /> Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => update.mutate({ id: c.id, isActive: !c.isActive })}>{c.isActive ? "Deactivate" : "Activate"}</DropdownMenuItem>
                          {can("manage") ? (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onSelect={() => {
                                  if (window.confirm(`Delete ${c.domain} and its fetched data?`)) del.mutate({ id: c.id });
                                }}
                              >
                                <Trash2 /> Delete
                              </DropdownMenuItem>
                            </>
                          ) : null}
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
  );
}

function ComparisonTab() {
  const q = useProjectQuery<Comparison>("/competitors/comparison");
  return (
    <QueryState query={q}>
      {(d) => (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Domain comparison</CardTitle>
              <CardDescription>Premier PayFast vs active competitors. Values are the latest DataForSEO fetch; a dash means not fetched.</CardDescription>
            </CardHeader>
            <CardContent>
              {!d.available ? <NotConnected provider="DataForSEO" reason="No competitor metrics have been fetched. Connect DataForSEO and run a refresh." className="mb-3" /> : null}
              <Table>
                <THead>
                  <TR>
                    <TH>Domain</TH>
                    <TH className="text-right">Organic keywords</TH>
                    <TH className="text-right">Top 3</TH>
                    <TH className="text-right">Top 10</TH>
                    <TH className="text-right">
                      <Tooltip content="DataForSEO's own estimate of monthly organic traffic. Not measured traffic.">
                        <span className="underline decoration-dotted">Traffic (est.)</span>
                      </Tooltip>
                    </TH>
                    <TH className="text-right">Backlinks</TH>
                    <TH className="text-right">Ref. domains</TH>
                    <TH className="text-right">Domain rank</TH>
                    <TH>Fetched</TH>
                  </TR>
                </THead>
                <TBody>
                  {d.domains.map((r) => (
                    <TR key={r.domain} className={r.isOwn ? "bg-muted/40 font-medium" : undefined}>
                      <TD className="text-xs">
                        {r.name || r.domain} {r.isOwn ? <Badge variant="secondary">Our site</Badge> : r.verified ? null : <Badge variant="warning">unverified</Badge>}
                      </TD>
                      <TD className="text-right tabular text-xs">{dash(r.organicKeywords)}</TD>
                      <TD className="text-right tabular text-xs">{dash(r.top3)}</TD>
                      <TD className="text-right tabular text-xs">{dash(r.top10)}</TD>
                      <TD className="text-right tabular text-xs">{dash(r.organicTrafficEstimate)}</TD>
                      <TD className="text-right tabular text-xs">{dash(r.backlinks)}</TD>
                      <TD className="text-right tabular text-xs">{dash(r.referringDomains)}</TD>
                      <TD className="text-right tabular text-xs">{dash(r.domainRank)}</TD>
                      <TD className="text-xs text-muted-foreground">{r.checkedAt ? fmtDate(r.checkedAt) : "never"}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              <div className="mt-3 space-y-1">
                {notesList(d.notes).map((n) => (
                  <p key={n} className="text-[11px] text-muted-foreground">
                    {n}
                  </p>
                ))}
                <FetchedOnlyNote />
              </div>
            </CardContent>
          </Card>
          {d.trackedKeywords.length ? (
            <Card>
              <CardHeader>
                <CardTitle>Tracked keywords: who ranks where</CardTitle>
                <CardDescription>Positions from the latest live SERP checks (DataForSEO). Dash = not in the top 100 or not checked.</CardDescription>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <Table>
                  <THead>
                    <TR>
                      <TH>Keyword</TH>
                      <TH className="text-right">Us</TH>
                      {Object.keys(d.trackedKeywords[0].competitors).map((dom) => (
                        <TH key={dom} className="text-right">
                          {dom}
                        </TH>
                      ))}
                    </TR>
                  </THead>
                  <TBody>
                    {d.trackedKeywords.map((k) => (
                      <TR key={k.keyword}>
                        <TD className="max-w-[220px] truncate text-xs">{k.keyword}</TD>
                        <TD className="text-right tabular text-xs font-medium">{posText(k.ours)}</TD>
                        {Object.keys(d.trackedKeywords[0].competitors).map((dom) => (
                          <TD key={dom} className="text-right tabular text-xs">
                            {posText(k.competitors[dom])}
                          </TD>
                        ))}
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </CardContent>
            </Card>
          ) : null}
        </div>
      )}
    </QueryState>
  );
}

function DiscoverTab({ onAdd }: { onAdd: (domain: string) => void }) {
  const { can } = useSession();
  const [minOverlap, setMinOverlap] = useState("2");
  const [includePlatforms, setIncludePlatforms] = useState(false);
  const q = useProjectQuery<Discovery>(`/competitors/discover${qs({ minOverlap, includePlatforms: includePlatforms ? "true" : "", topN: 30 })}`);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Discover search competitors</CardTitle>
        <CardDescription>Domains that appear in the same Google results as our tracked keywords, counted from stored DataForSEO SERP checks. No extra API calls.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <Field label="Min. shared keywords" className="w-40">
            <Input type="number" value={minOverlap} onChange={(e) => setMinOverlap(e.target.value)} />
          </Field>
          <label className="mt-5 flex items-center gap-2 text-sm">
            <Switch checked={includePlatforms} onCheckedChange={setIncludePlatforms} /> Include platforms (Wikipedia, YouTube, marketplaces…)
          </label>
        </div>
        <QueryState query={q}>
          {(d) =>
            !d.available ? (
              <EmptyState icon={Radar} title="No SERP data to analyse" description={d.reason ?? "Run DataForSEO rank checks on the Rank Tracker first."} />
            ) : d.items.length === 0 ? (
              <EmptyState icon={Radar} title="No overlapping domains" description={`Analysed ${d.keywordsAnalysed} keywords; try lowering the minimum overlap.`} />
            ) : (
              <>
                <p className="mb-2 text-[11px] text-muted-foreground">
                  {d.method} Based on {d.keywordsAnalysed} checked keywords.
                </p>
                <Table>
                  <THead>
                    <TR>
                      <TH>Domain</TH>
                      <TH className="text-right">Shared keywords</TH>
                      <TH className="text-right">Share</TH>
                      <TH className="text-right">Avg pos.</TH>
                      <TH className="text-right">Best</TH>
                      <TH>Example keywords</TH>
                      <TH />
                    </TR>
                  </THead>
                  <TBody>
                    {d.items.map((r) => (
                      <TR key={r.domain}>
                        <TD className="text-xs font-medium">{r.domain}</TD>
                        <TD className="text-right tabular text-xs">{r.overlap}</TD>
                        <TD className="text-right tabular text-xs">{fmtPct(r.share)}</TD>
                        <TD className="text-right tabular text-xs">{posText(r.avgPosition)}</TD>
                        <TD className="text-right tabular text-xs">{posText(r.bestPosition)}</TD>
                        <TD className="max-w-[260px] truncate text-xs text-muted-foreground" title={r.keywords.join(", ")}>
                          {r.keywords.slice(0, 3).join(", ")}
                        </TD>
                        <TD className="text-right">
                          {r.alreadyTracked ? (
                            <Badge variant="muted">Tracked</Badge>
                          ) : can("write") ? (
                            <Button size="sm" variant="outline" onClick={() => onAdd(r.domain)}>
                              <Plus /> Add
                            </Button>
                          ) : null}
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

function GapsTab({ competitors }: { competitors: Competitor[] }) {
  const { p, can } = useSession();
  const [competitorId, setCompetitorId] = useState("");
  const [gapType, setGapType] = useState("");
  const [minVolume, setMinVolume] = useState("");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<number[]>([]);
  useEffect(() => {
    const t = setTimeout(() => setTerm(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    setPage(1);
    setSelected([]);
  }, [competitorId, gapType, minVolume, term]);
  const filters = { competitorId, gapType, minVolume, q: term };
  const q = useProjectQuery<GapList>(`/competitors/gaps${qs({ ...filters, page, pageSize: 50 })}`);
  const add = useProjectMutation<{ gapIds: number[]; track: boolean }, { added?: number; existing?: number }>("post", "/competitors/gaps/add-keywords", {
    success: (r) => `Added ${r.added ?? 0} keyword(s)${r.existing ? `, ${r.existing} already in the list` : ""}.`,
    onSuccess: () => setSelected([]),
  });
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Keyword gaps</CardTitle>
        <CardDescription>Keywords a competitor ranks for where we do not rank, or rank lower. From fetched DataForSEO ranked keywords only.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search keywords…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select className="w-48" value={competitorId} onChange={(e) => setCompetitorId(e.target.value)} aria-label="Competitor">
            <option value="">All competitors</option>
            {competitors.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name || c.domain}
              </option>
            ))}
          </Select>
          <Select className="w-40" value={gapType} onChange={(e) => setGapType(e.target.value)} aria-label="Gap type">
            <option value="">All gap types</option>
            {gapTypeList(q.data?.gapTypes).map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
              </option>
            ))}
          </Select>
          <Input className="w-32" type="number" placeholder="Min volume" value={minVolume} onChange={(e) => setMinVolume(e.target.value)} />
          <Button asChild size="sm" variant="outline">
            <a href={downloadUrl(`${p}/competitors/gaps/export.csv${qs(filters)}`)} download>
              <Download /> CSV
            </a>
          </Button>
        </div>
        {selected.length && can("write") ? (
          <div className="mb-3 flex items-center gap-2 rounded-md border bg-muted/40 p-2 text-sm">
            {selected.length} selected
            <Button size="sm" loading={add.isPending} onClick={() => add.mutate({ gapIds: selected, track: false })}>
              Add to keywords
            </Button>
            <Button size="sm" variant="outline" loading={add.isPending} onClick={() => add.mutate({ gapIds: selected, track: true })}>
              Add and track
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
              Clear
            </Button>
          </div>
        ) : null}
        <QueryState query={q}>
          {(d) =>
            d.items.length === 0 ? (
              <EmptyState title="No keyword gaps" description="Gaps appear after competitors are refreshed with DataForSEO." />
            ) : (
              <>
                <Table>
                  <THead>
                    <TR>
                      {can("write") ? (
                        <TH className="w-8">
                          <input
                            type="checkbox"
                            aria-label="Select all"
                            checked={d.items.filter((g) => !g.inKeywordList).every((g) => selected.includes(g.id)) && d.items.some((g) => !g.inKeywordList)}
                            onChange={(e) => setSelected(e.target.checked ? d.items.filter((g) => !g.inKeywordList).map((g) => g.id) : [])}
                          />
                        </TH>
                      ) : null}
                      <TH>Keyword</TH>
                      <TH>Competitor</TH>
                      <TH className="text-right">Their pos.</TH>
                      <TH className="text-right">Our pos.</TH>
                      <TH className="text-right">Volume</TH>
                      <TH>Gap</TH>
                      <TH>In list</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {d.items.map((g) => (
                      <TR key={g.id}>
                        {can("write") ? (
                          <TD>
                            <input type="checkbox" aria-label={`Select ${g.keyword}`} disabled={g.inKeywordList} checked={selected.includes(g.id)} onChange={() => toggle(g.id)} />
                          </TD>
                        ) : null}
                        <TD className="max-w-[220px] truncate text-xs font-medium" title={g.keyword}>
                          {g.keyword}
                        </TD>
                        <TD className="text-xs">
                          {g.competitor || g.competitorDomain}
                          {g.competitorUrl ? <div className="max-w-[180px] truncate text-[10px] text-muted-foreground">{shortUrl(g.competitorUrl)}</div> : null}
                        </TD>
                        <TD className="text-right tabular text-xs">{posText(g.competitorPosition)}</TD>
                        <TD className="text-right tabular text-xs">{g.ourPosition === null ? <span className="text-muted-foreground">not ranking</span> : posText(g.ourPosition)}</TD>
                        <TD className="text-right tabular text-xs">
                          {g.volume === null ? (
                            "—"
                          ) : (
                            <Tooltip content={`Source: ${g.volumeSource ?? "DataForSEO"}`}>
                              <span>{fmtNum(g.volume)}</span>
                            </Tooltip>
                          )}
                        </TD>
                        <TD>
                          <Badge variant={g.gapType === "missing" ? "danger" : g.gapType === "weaker" ? "warning" : "secondary"}>{g.gapLabel}</Badge>
                        </TD>
                        <TD className="text-xs">{g.inKeywordList ? <Badge variant="success">Yes</Badge> : <span className="text-muted-foreground">No</span>}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
              </>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== page
export default function Page() {
  const { can } = useSession();
  const [tab, setTab] = useState("competitors");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Competitor | null>(null);
  const [prefill, setPrefill] = useState<string | undefined>();
  const [refreshOpen, setRefreshOpen] = useState(false);
  const [open, setOpen] = useState<Competitor | null>(null);
  const q = useProjectQuery<CompetitorList>("/competitors?active=all");
  const d = q.data;
  const items = d?.items ?? [];
  const verified = items.filter((c) => c.verified).length;
  const fetched = items.filter((c) => c.metricsAvailable).length;
  const missing = items.reduce((s, c) => s + (c.keywords?.missing ?? 0), 0);
  const openForm = (c: Competitor | null, domain?: string) => {
    setEditing(c);
    setPrefill(domain);
    setFormOpen(true);
  };
  return (
    <div className="space-y-6">
      <PageHeader
        title="Competitor Intelligence"
        icon={Swords}
        description={
          <span className="flex flex-wrap items-center gap-2">
            Commercial and search competitors, with metrics fetched from DataForSEO only.
            {d ? <SourceBadge source={d.dataforseoConfigured ? "dataforseo" : "unavailable"} /> : null}
            {d?.dataSource.lastSyncAt ? <Freshness at={d.dataSource.lastSyncAt} label="Last refresh" /> : null}
          </span>
        }
        actions={
          can("write") ? (
            <>
              <Button size="sm" variant="outline" onClick={() => setRefreshOpen(true)} loading={d?.refreshing}>
                <RefreshCw /> Refresh metrics
              </Button>
              <Button size="sm" onClick={() => openForm(null)}>
                <Plus /> Add competitor
              </Button>
            </>
          ) : null
        }
      />
      <div className="grid gap-4 md:grid-cols-4">
        <StatCard label="Competitors" value={fmtNum(items.length)} loading={q.isLoading} sub={`${items.filter((c) => c.isActive).length} active`} />
        <StatCard label="Verified" value={fmtNum(verified)} loading={q.isLoading} sub="Confirmed by the team" />
        <StatCard label="With fetched metrics" value={fmtNum(fetched)} loading={q.isLoading} source={d?.dataforseoConfigured ? "dataforseo" : undefined} unavailable={d && !d.dataforseoConfigured ? "DataForSEO not connected" : null} />
        <StatCard label="Missing keywords" value={fmtNum(missing)} loading={q.isLoading} sub="They rank, we don't" unavailable={d && !fetched ? "Not fetched yet" : null} />
      </div>
      {d && !d.dataforseoConfigured ? (
        <NotConnected provider="DataForSEO" reason="You can still manage the competitor list. Metrics, keyword gaps and SERP-overlap discovery need DataForSEO; no metric is estimated without it." />
      ) : null}
      <FetchedOnlyNote />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="competitors">Competitors</TabsTrigger>
          <TabsTrigger value="comparison">Comparison</TabsTrigger>
          <TabsTrigger value="gaps">Keyword gaps</TabsTrigger>
          <TabsTrigger value="discover">Discover</TabsTrigger>
        </TabsList>
        <TabsContent value="competitors">
          <QueryState query={q}>{(data) => <CompetitorsTab data={data} onEdit={(c) => openForm(c)} onOpen={setOpen} />}</QueryState>
        </TabsContent>
        <TabsContent value="comparison">
          <ComparisonTab />
        </TabsContent>
        <TabsContent value="gaps">
          <GapsTab competitors={items} />
        </TabsContent>
        <TabsContent value="discover">
          <DiscoverTab onAdd={(domain) => openForm(null, domain)} />
        </TabsContent>
      </Tabs>
      <CompetitorDialog open={formOpen} onOpenChange={setFormOpen} editing={editing} initialDomain={prefill} />
      <RefreshDialog open={refreshOpen} onOpenChange={setRefreshOpen} configured={!!d?.dataforseoConfigured} />
      <CompetitorSheet comp={open} onClose={() => setOpen(null)} />
    </div>
  );
}
