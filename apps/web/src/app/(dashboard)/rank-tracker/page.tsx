"use client";

import { Download, LineChart, RefreshCw, Search, TrendingDown, TrendingUp } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { BarList, BarsChart, TimeSeriesChart } from "@/components/charts";
import { EmptyState, Freshness, NotConnected, PageHeader, Pagination, QueryState, SourceBadge, StatCard } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, TH, THead, TR } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Tooltip } from "@/components/ui/tooltip";
import { downloadUrl } from "@/lib/api";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { fmtDate, fmtDateTime, fmtNum, qs, shortUrl, titleCase } from "@/lib/utils";

// ====================================================================== types
interface SourceInfo {
  available: boolean;
  label: string;
  note: string;
  window?: { startDate: string; endDate: string } | null;
}
interface Sources {
  gsc: SourceInfo;
  dataforseo: SourceInfo;
}
interface DataSourceState {
  source: string;
  lastSyncAt: string | null;
  lastError: string | null;
}
interface RankItem {
  keywordId: number;
  keyword: string;
  cluster: string | null;
  product: string | null;
  volume: number | null;
  opportunityScore: number | null;
  priority: string | null;
  currentPosition: number | null;
  previousPosition: number | null;
  change: number | null;
  bucket: string;
  rankingUrl: string | null;
  targetUrl: string | null;
  urlMismatch: boolean;
  positionSource: string | null;
  positionLabel: string;
  lastCheckedAt: string | null;
  gsc: { position: number | null; clicks: number | null; impressions: number | null } | null;
  history: Array<{ check_date: string; position: number | null }>;
}
interface RankList {
  items: RankItem[];
  total: number;
  page: number;
  pageSize: number;
  sources: Sources;
  dataSource: DataSourceState;
}
interface MovementItem {
  keywordId: number;
  keyword: string;
  product: string | null;
  source: string;
  device: string;
  current: number | null;
  previous: number | null;
  currentDate: string | null;
  previousDate: string | null;
  change: number | null;
  movement: string;
  url: string | null;
}
interface Summary {
  distribution: { buckets: Array<{ key: string; label: string; count: number }>; tracked: number; checked: number; unchecked: number; averagePosition: number | null; note: string | null };
  movements: { improved: number; declined: number; new: number; lost: number; stable: number; noComparison: number };
  topGainers: MovementItem[];
  topLosers: MovementItem[];
  sources: Sources;
  dataSource: DataSourceState;
  running: boolean;
}
interface Movements {
  gainers: MovementItem[];
  losers: MovementItem[];
  new: MovementItem[];
  lost: MovementItem[];
  stable: number;
  noComparison: number;
  criteria: { comparedWith: string; threshold: number };
}
interface HistoryResp {
  keyword: { id: number; keyword: string };
  snapshots: Array<{ checkDate: string; checkedAt: string; position: number | null; url: string | null; source: string; sourceLabel: string; device: string; serpFeatures: string[]; competitors: Array<{ domain: string; position: number; url: string }> }>;
  series: Record<string, Array<{ date: string; position: number | null; url: string | null }>>;
}

const SOURCE_SHORT: Record<string, string> = { gsc: "GSC avg", dataforseo: "SERP" };
const pos = (v: number | null | undefined) => (v === null || v === undefined ? "—" : Number.isInteger(v) ? String(v) : v.toFixed(1));

function SourceTag({ source }: { source: string | null }) {
  if (!source) return <span className="text-[10px] text-muted-foreground">not checked</span>;
  return (
    <Tooltip content={source === "gsc" ? "GSC average position: impression-weighted over 28 days, not a live rank." : "Live SERP rank from DataForSEO (Pakistan, desktop)."}>
      <Badge variant={source === "gsc" ? "success" : "info"} className="px-1 py-0 text-[10px]">
        {SOURCE_SHORT[source] ?? source}
      </Badge>
    </Tooltip>
  );
}

// ====================================================================== sparkline (single series, lower = better)
function Sparkline({ points }: { points: Array<{ check_date: string; position: number | null }> }) {
  const vals = points.filter((p) => p.position !== null) as Array<{ check_date: string; position: number }>;
  if (vals.length < 2) return <span className="text-[10px] text-muted-foreground">{vals.length ? "1 check" : "—"}</span>;
  const w = 80;
  const h = 22;
  const min = Math.min(...vals.map((v) => v.position));
  const max = Math.max(...vals.map((v) => v.position));
  const span = Math.max(1, max - min);
  const xy = vals.map((v, i) => [(i / (vals.length - 1)) * (w - 4) + 2, ((v.position - min) / span) * (h - 4) + 2]);
  const title = vals.map((v) => `${v.check_date}: ${pos(v.position)}`).join("\n");
  return (
    <svg width={w} height={h} role="img" aria-label="Position history">
      <title>{title}</title>
      <polyline points={xy.map((p) => p.join(",")).join(" ")} fill="none" stroke="var(--series-1)" strokeWidth={1.5} />
      <circle cx={xy[xy.length - 1][0]} cy={xy[xy.length - 1][1]} r={2} fill="var(--series-1)" />
    </svg>
  );
}

function ChangeCell({ change, movement }: { change: number | null; movement?: string }) {
  if (movement === "new") return <Badge variant="success">new</Badge>;
  if (movement === "lost") return <Badge variant="danger">lost</Badge>;
  if (change === null || change === undefined) return <span className="text-muted-foreground">—</span>;
  if (change === 0) return <span className="text-muted-foreground">0</span>;
  return (
    <span className="tabular" style={{ color: change > 0 ? "var(--delta-up)" : "var(--delta-down)" }}>
      {change > 0 ? "▲" : "▼"} {Math.abs(change)}
    </span>
  );
}

// ====================================================================== check dialog
function CheckDialog({ open, onOpenChange, sources }: { open: boolean; onOpenChange: (o: boolean) => void; sources?: Sources }) {
  const [source, setSource] = useState("auto");
  const [mobile, setMobile] = useState(false);
  const [maxCalls, setMaxCalls] = useState("50");
  const check = useProjectMutation<Record<string, unknown>, { keywords: number; gsc?: { withImpressions: number }; dataforseo?: { serpCalls: number; found: number; budgetStop: string | null } }>("post", "/ranks/check", {
    success: (r) =>
      `Checked ${r.keywords} keywords.${r.gsc ? ` GSC: ${r.gsc.withImpressions} with impressions.` : ""}${r.dataforseo ? ` SERP: ${r.dataforseo.serpCalls} calls, found in ${r.dataforseo.found}.${r.dataforseo.budgetStop ? ` Stopped: ${r.dataforseo.budgetStop}` : ""}` : ""}`,
    onSuccess: () => onOpenChange(false),
  });
  const none = sources && !sources.gsc.available && !sources.dataforseo.available;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Check rankings now</DialogTitle>
          <DialogDescription>Checks tracked keywords. GSC average positions are free; DataForSEO live SERP checks are paid and capped per run.</DialogDescription>
        </DialogHeader>
        {sources ? (
          <div className="space-y-1 text-xs">
            <div className="flex items-center gap-2">
              <Badge variant={sources.gsc.available ? "success" : "muted"}>{sources.gsc.available ? "Available" : "No data"}</Badge> {sources.gsc.label}
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={sources.dataforseo.available ? "success" : "muted"}>{sources.dataforseo.available ? "Connected" : "Not connected"}</Badge> {sources.dataforseo.label}
            </div>
          </div>
        ) : null}
        {none ? <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">No rank source is connected. Connect Search Console (and sync) or DataForSEO on the Integrations page first.</p> : null}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Source">
            <Select value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="auto">All available</option>
              <option value="gsc">GSC average position only</option>
              <option value="dataforseo">DataForSEO SERP only</option>
            </Select>
          </Field>
          <Field label="Max SERP calls">
            <Input type="number" value={maxCalls} onChange={(e) => setMaxCalls(e.target.value)} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={mobile} onCheckedChange={setMobile} /> Also check mobile SERPs (doubles SERP calls)
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={check.isPending} onClick={() => check.mutate({ source, devices: mobile ? ["desktop", "mobile"] : ["desktop"], maxSerpCalls: Number(maxCalls) || 50 })}>
            <RefreshCw /> Run check
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ====================================================================== history sheet
function HistorySheet({ item, onClose }: { item: RankItem | null; onClose: () => void }) {
  const [days, setDays] = useState(180);
  const [seriesKey, setSeriesKey] = useState("");
  const q = useProjectQuery<HistoryResp>(item ? `/ranks/keywords/${item.keywordId}/history${qs({ days })}` : null);
  const keys = Object.keys(q.data?.series ?? {});
  useEffect(() => {
    if (!keys.length) return;
    if (!keys.includes(seriesKey)) {
      const preferred = item?.positionSource === "gsc" ? "gsc:all" : "dataforseo:desktop";
      setSeriesKey(keys.includes(preferred) ? preferred : keys[0]);
    }
  }, [keys, seriesKey, item]);
  const latestSerp = q.data?.snapshots.filter((s) => s.source === "dataforseo").slice(-1)[0];
  const label = (k: string) => {
    const [s, d] = k.split(":");
    return s === "gsc" ? "GSC average position" : `DataForSEO SERP (${d})`;
  };
  return (
    <Sheet open={item !== null} onOpenChange={(o) => !o && onClose()} title={item?.keyword ?? ""} description={item ? `${item.positionLabel}${item.lastCheckedAt ? ` · last checked ${fmtDateTime(item.lastCheckedAt)}` : ""}` : undefined}>
      <QueryState query={q}>
        {(d) =>
          d.snapshots.length === 0 ? (
            <EmptyState title="No rank checks yet" description="Run 'Check now' to record the first snapshot." />
          ) : (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2">
                <Select className="w-56" value={seriesKey} onChange={(e) => setSeriesKey(e.target.value)} aria-label="Series">
                  {keys.map((k) => (
                    <option key={k} value={k}>
                      {label(k)}
                    </option>
                  ))}
                </Select>
                <Select className="w-36" value={String(days)} onChange={(e) => setDays(Number(e.target.value))} aria-label="Range">
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                  <option value="180">180 days</option>
                  <option value="365">1 year</option>
                </Select>
              </div>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Position history</CardTitle>
                  <CardDescription>{seriesKey.startsWith("gsc") ? "Average position from Search Console." : "Live SERP rank."} Axis reversed: higher on the chart is better. Gaps mean the domain was not found in the top 100.</CardDescription>
                </CardHeader>
                <CardContent>
                  <TimeSeriesChart data={(d.series[seriesKey] ?? []) as unknown as Array<Record<string, unknown>>} series={[{ key: "position", label: label(seriesKey), slot: 0 }]} area={false} reversed format={(v) => v.toFixed(1)} height={220} />
                </CardContent>
              </Card>
              {latestSerp ? (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm">Latest SERP ({fmtDate(latestSerp.checkDate)}, {latestSerp.device})</CardTitle>
                    <CardDescription>SERP features: {latestSerp.serpFeatures.length ? latestSerp.serpFeatures.map(titleCase).join(", ") : "none recorded"}</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <Table>
                      <THead>
                        <TR>
                          <TH className="w-12">Pos.</TH>
                          <TH>Competing domain</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {latestSerp.competitors.map((c) => (
                          <TR key={c.domain}>
                            <TD className="tabular text-xs">{c.position}</TD>
                            <TD className="text-xs">
                              {c.domain} <span className="text-muted-foreground">{shortUrl(c.url)}</span>
                            </TD>
                          </TR>
                        ))}
                        <TR>
                          <TD className="tabular text-xs font-medium">{pos(latestSerp.position)}</TD>
                          <TD className="text-xs font-medium">Premier PayFast {latestSerp.url ? <span className="font-normal text-muted-foreground">{shortUrl(latestSerp.url)}</span> : "(not in top 100)"}</TD>
                        </TR>
                      </TBody>
                    </Table>
                  </CardContent>
                </Card>
              ) : null}
              <Table>
                <THead>
                  <TR>
                    <TH>Date</TH>
                    <TH>Source</TH>
                    <TH className="text-right">Position</TH>
                    <TH>URL</TH>
                  </TR>
                </THead>
                <TBody>
                  {[...d.snapshots].reverse().slice(0, 40).map((s) => (
                    <TR key={`${s.checkDate}-${s.source}-${s.device}`}>
                      <TD className="text-xs">{fmtDate(s.checkDate)}</TD>
                      <TD className="text-xs">
                        {s.sourceLabel}
                        {s.source === "dataforseo" ? ` (${s.device})` : ""}
                      </TD>
                      <TD className="text-right tabular text-xs">{s.position === null ? <span className="text-muted-foreground">not found</span> : pos(s.position)}</TD>
                      <TD className="max-w-[200px] truncate text-xs text-muted-foreground">{shortUrl(s.url)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          )
        }
      </QueryState>
    </Sheet>
  );
}

// ====================================================================== tabs
function RankingsTab({ onOpen }: { onOpen: (i: RankItem) => void }) {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [bucket, setBucket] = useState("");
  const [sort, setSort] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => setTerm(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(1), [term, bucket, sort]);
  const q = useProjectQuery<RankList>(`/ranks${qs({ q: term, bucket, sort, page, pageSize: 50 })}`);
  return (
    <Card>
      <CardContent className="pt-5">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search tracked keywords…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select className="w-40" value={bucket} onChange={(e) => setBucket(e.target.value)} aria-label="Bucket">
            <option value="">All positions</option>
            <option value="top3">1-3</option>
            <option value="top10">4-10</option>
            <option value="top20">11-20</option>
            <option value="top50">21-50</option>
            <option value="top100">51-100</option>
            <option value="not_ranking">Not ranking</option>
            <option value="unchecked">Not checked yet</option>
          </Select>
          <Select className="w-40" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
            <option value="">Best position</option>
            <option value="-position">Worst position</option>
            <option value="-volume">Highest volume</option>
            <option value="-score">Highest opportunity</option>
            <option value="keyword">A-Z</option>
            <option value="-checked">Recently checked</option>
          </Select>
        </div>
        <QueryState query={q}>
          {(d) =>
            d.items.length === 0 ? (
              <EmptyState title="No tracked keywords match" description="Track keywords on the Keyword Research page." />
            ) : (
              <>
                <Table>
                  <THead>
                    <TR>
                      <TH>Keyword</TH>
                      <TH className="text-right">Position</TH>
                      <TH className="text-right">Previous</TH>
                      <TH className="text-right">Change</TH>
                      <TH>Trend</TH>
                      <TH>Source</TH>
                      <TH>Ranking URL</TH>
                      <TH className="text-right">Volume</TH>
                      <TH>Checked</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {d.items.map((r) => (
                      <TR key={r.keywordId} className="cursor-pointer" onClick={() => onOpen(r)}>
                        <TD className="max-w-[240px] text-xs">
                          <div className="truncate font-medium" title={r.keyword}>
                            {r.keyword}
                          </div>
                          <div className="text-[10px] text-muted-foreground">{r.cluster ?? "Unclustered"}</div>
                        </TD>
                        <TD className="text-right tabular text-xs font-medium">{r.positionSource ? r.currentPosition === null ? <span className="font-normal text-muted-foreground">&gt;100</span> : pos(r.currentPosition) : "—"}</TD>
                        <TD className="text-right tabular text-xs text-muted-foreground">{pos(r.previousPosition)}</TD>
                        <TD className="text-right text-xs">
                          <ChangeCell change={r.change} />
                        </TD>
                        <TD>
                          <Sparkline points={r.history} />
                        </TD>
                        <TD>
                          <SourceTag source={r.positionSource} />
                        </TD>
                        <TD className="max-w-[200px] truncate text-xs" title={r.rankingUrl ?? undefined}>
                          {r.rankingUrl ? shortUrl(r.rankingUrl) : <span className="text-muted-foreground">—</span>}
                          {r.urlMismatch ? (
                            <Tooltip content={`Target page is ${shortUrl(r.targetUrl)}; a different page ranks.`}>
                              <Badge variant="warning" className="ml-1 px-1 py-0 text-[10px]">
                                not target
                              </Badge>
                            </Tooltip>
                          ) : null}
                        </TD>
                        <TD className="text-right tabular text-xs">{fmtNum(r.volume)}</TD>
                        <TD className="text-xs text-muted-foreground">{r.lastCheckedAt ? fmtDate(r.lastCheckedAt) : "never"}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
                <p className="mt-2 text-[11px] text-muted-foreground">
                  GSC avg = impression-weighted average position over 28 days (all devices and locations). SERP = live Google.com.pk rank from DataForSEO. The two are not directly comparable.
                </p>
              </>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

function MovementTable({ items, empty }: { items: MovementItem[]; empty: string }) {
  if (!items.length) return <p className="py-4 text-center text-xs text-muted-foreground">{empty}</p>;
  return (
    <Table>
      <THead>
        <TR>
          <TH>Keyword</TH>
          <TH className="text-right">Was</TH>
          <TH className="text-right">Now</TH>
          <TH className="text-right">Change</TH>
          <TH>Source</TH>
        </TR>
      </THead>
      <TBody>
        {items.map((m) => (
          <TR key={`${m.keywordId}-${m.source}`}>
            <TD className="max-w-[200px] truncate text-xs" title={m.keyword}>
              {m.keyword}
            </TD>
            <TD className="text-right tabular text-xs text-muted-foreground" title={m.previousDate ?? undefined}>
              {m.previous === null ? ">100" : pos(m.previous)}
            </TD>
            <TD className="text-right tabular text-xs" title={m.currentDate ?? undefined}>
              {m.current === null ? ">100" : pos(m.current)}
            </TD>
            <TD className="text-right text-xs">
              <ChangeCell change={m.change} movement={m.movement} />
            </TD>
            <TD>
              <SourceTag source={m.source} />
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

function MovementsTab() {
  const [days, setDays] = useState("");
  const [source, setSource] = useState("");
  const q = useProjectQuery<Movements>(`/ranks/movements${qs({ days, source })}`);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select className="w-52" value={days} onChange={(e) => setDays(e.target.value)} aria-label="Compare with">
          <option value="">Compare with previous check</option>
          <option value="7">vs 7+ days earlier</option>
          <option value="28">vs 28+ days earlier</option>
          <option value="90">vs 90+ days earlier</option>
        </Select>
        <Select className="w-48" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source">
          <option value="">Each keyword's main source</option>
          <option value="gsc">GSC average position</option>
          <option value="dataforseo">DataForSEO SERP</option>
        </Select>
      </div>
      <QueryState query={q}>
        {(m) => (
          <>
            <p className="text-[11px] text-muted-foreground">
              Compared with the {m.criteria.comparedWith}. Moves smaller than {m.criteria.threshold} position are counted as stable ({m.stable}). {m.noComparison} keyword(s) have only one check.
            </p>
            <div className="grid gap-4 lg:grid-cols-2">
              {(
                [
                  ["Gainers", m.gainers, TrendingUp, "No keywords improved."],
                  ["Losers", m.losers, TrendingDown, "No keywords declined."],
                  ["New in results", m.new, TrendingUp, "No newly ranking keywords."],
                  ["Lost from results", m.lost, TrendingDown, "No keywords dropped out of the top 100."],
                ] as const
              ).map(([title, items, Icon, empty]) => (
                <Card key={title}>
                  <CardHeader className="pb-2">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Icon className="h-4 w-4 text-muted-foreground" /> {title} ({items.length})
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <MovementTable items={items as MovementItem[]} empty={empty} />
                  </CardContent>
                </Card>
              ))}
            </div>
          </>
        )}
      </QueryState>
    </div>
  );
}

function SerpFeaturesCard() {
  const q = useProjectQuery<{ keywordsChecked: number; features: Array<{ feature: string; count: number }> }>("/ranks/serp-features");
  return (
    <Card>
      <CardHeader>
        <CardTitle>SERP features</CardTitle>
        <CardDescription>Non-organic result types seen in the latest DataForSEO check per keyword.</CardDescription>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(d) =>
            d.keywordsChecked === 0 ? (
              <EmptyState title="No live SERP checks yet" description="SERP features are recorded by DataForSEO rank checks." />
            ) : d.features.length === 0 ? (
              <p className="text-xs text-muted-foreground">No SERP features recorded across {d.keywordsChecked} keywords.</p>
            ) : (
              <BarList items={d.features.map((f) => ({ key: f.feature, label: titleCase(f.feature), value: f.count, hint: `of ${d.keywordsChecked}` }))} />
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== page
export default function Page() {
  const { p, can } = useSession();
  const [checkOpen, setCheckOpen] = useState(false);
  const [open, setOpen] = useState<RankItem | null>(null);
  const s = useProjectQuery<Summary>("/ranks/summary");
  const d = s.data;
  const noSources = d && !d.sources.gsc.available && !d.sources.dataforseo.available;
  const dist = useMemo(() => (d ? d.distribution.buckets.map((b) => ({ bucket: b.label, keywords: b.count })) : []), [d]);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Rank Tracker"
        icon={LineChart}
        description={
          <span className="flex flex-wrap items-center gap-2">
            Positions over time from Search Console (average position) and DataForSEO (live SERP rank).
            {d ? <SourceBadge source={d.dataSource.source} /> : null}
            {d?.dataSource.lastSyncAt ? <Freshness at={d.dataSource.lastSyncAt} label="Last check" /> : null}
          </span>
        }
        actions={
          <>
            <Button asChild size="sm" variant="outline">
              <a href={downloadUrl(`${p}/ranks/export.csv`)} download>
                <Download /> CSV
              </a>
            </Button>
            {can("write") ? (
              <Button size="sm" onClick={() => setCheckOpen(true)} loading={d?.running}>
                <RefreshCw /> Check now
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid gap-4 md:grid-cols-4">
        <StatCard label="Tracked keywords" value={fmtNum(d?.distribution.tracked)} loading={s.isLoading} sub={d ? `${d.distribution.checked} checked, ${d.distribution.unchecked} never checked` : undefined} />
        <StatCard
          label="Average position"
          value={pos(d?.distribution.averagePosition)}
          loading={s.isLoading}
          unavailable={d && d.distribution.averagePosition === null ? "No ranking keywords checked yet." : null}
          sub="Across ranking keywords; lower is better"
        />
        <StatCard label="Top 10" value={d ? fmtNum((d.distribution.buckets.find((b) => b.key === "top3")?.count ?? 0) + (d.distribution.buckets.find((b) => b.key === "top10")?.count ?? 0)) : "—"} loading={s.isLoading} unavailable={d && !d.distribution.checked ? "Not checked yet." : null} />
        <StatCard label="Movements since last check" value={d ? `▲${d.movements.improved} ▼${d.movements.declined}` : "—"} loading={s.isLoading} sub={d ? `${d.movements.new} new, ${d.movements.lost} lost` : undefined} unavailable={d && !d.distribution.checked ? "Needs two checks." : null} />
      </div>
      {noSources ? <NotConnected provider="Search Console or DataForSEO" reason="Rank tracking needs synced Search Console data (free, average positions) or DataForSEO credentials (paid, live SERP ranks). No positions are shown until one is connected." /> : null}
      <Tabs defaultValue="rankings">
        <TabsList>
          <TabsTrigger value="rankings">Rankings</TabsTrigger>
          <TabsTrigger value="distribution">Distribution</TabsTrigger>
          <TabsTrigger value="movements">Movements</TabsTrigger>
        </TabsList>
        <TabsContent value="rankings">
          <RankingsTab onOpen={setOpen} />
        </TabsContent>
        <TabsContent value="distribution">
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Position distribution</CardTitle>
                <CardDescription>{d?.distribution.note ?? "Tracked keywords by current position bucket."}</CardDescription>
              </CardHeader>
              <CardContent>
                {d && d.distribution.checked ? <BarsChart data={dist} xKey="bucket" series={[{ key: "keywords", label: "Keywords", slot: 0 }]} /> : <EmptyState title="No checks yet" description="Run 'Check now' to populate the distribution." />}
              </CardContent>
            </Card>
            <SerpFeaturesCard />
          </div>
        </TabsContent>
        <TabsContent value="movements">
          <MovementsTab />
        </TabsContent>
      </Tabs>
      <CheckDialog open={checkOpen} onOpenChange={setCheckOpen} sources={d?.sources} />
      <HistorySheet item={open} onClose={() => setOpen(null)} />
    </div>
  );
}
