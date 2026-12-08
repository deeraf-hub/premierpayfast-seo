"use client";

import { Download, ExternalLink, FileSearch, Search, SearchCheck, Sparkles, TrendingDown, MousePointerClick } from "lucide-react";
import { useEffect, useState } from "react";
import { TimeSeriesChart } from "@/components/charts";
import { EmptyState, JsonBlock, KeyValue, LoadingBlock, NotConnected, PageHeader, Pagination, QueryState, SourceBadge, StatCard, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Select, Table, TBody, TD, TH, THead, TR } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { downloadUrl } from "@/lib/api";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { fmtDate, fmtDateTime, fmtNum, fmtPct, qs, shortUrl, titleCase } from "@/lib/utils";
import { FreshnessLine, isUnavailable, PeriodLabel, RANGE_OPTIONS_GSC, RangeSelect, SyncButton, type FreshnessInfo, type ModuleStatus, type Period, type Unavailable } from "./shared";

// ====================================================================== types
interface Totals {
  clicks: number;
  impressions: number;
  ctr: number | null;
  position: number | null;
  daysWithData?: number;
}
interface SummaryResp {
  available: true;
  reason: string | null;
  period: Period;
  previousPeriod: Period;
  current: Totals | null;
  previous: Totals | null;
  previousAvailable: boolean;
  deltas: { clicks: number | null; impressions: number | null; ctrPts: number | null; position: number | null } | null;
  freshness: FreshnessInfo;
}
interface SeriesPoint {
  date: string;
  clicks: number;
  impressions: number;
  ctr: number | null;
  position: number | null;
}
interface SeriesResp {
  available: true;
  period: Period;
  points: SeriesPoint[];
}
interface GroupedItem {
  key: string;
  label?: string;
  clicks: number;
  impressions: number;
  ctr: number | null;
  position: number | null;
  previous: { clicks: number; impressions: number; ctr: number | null; position: number | null } | null;
  change: { clicks: number | null; impressions: number | null; ctrPts: number | null; position: number | null } | null;
}
interface GroupedResp {
  available: true;
  items: GroupedItem[];
  total: number;
  page: number;
  pageSize: number;
  period: Period;
  previousPeriod: Period;
  coverageNote: string | null;
  notes?: string[];
}
interface OppItem {
  key: string;
  clicks: number;
  impressions: number;
  ctr: number | null;
  position: number | null;
  topPage?: string | null;
  bucket?: string;
  baselineCtr?: number | null;
  clickGap?: number;
}
interface OppResp {
  available: true;
  period: Period;
  previousPeriod: Period;
  siteChange: SummaryResp["deltas"];
  strikingDistance: OppItem[];
  lowCtrQueries: OppItem[];
  lowCtrPages: OppItem[];
  pageDrops: Array<{ key: string; current: number; previous: number; change: number; changePct: number }>;
  definitions: Record<string, string>;
}
interface SitemapRow {
  id: number;
  path: string;
  last_submitted: string | null;
  last_downloaded: string | null;
  is_pending: boolean;
  warnings: number;
  errors: number;
  type: string | null;
  contents: Array<{ type: string | null; submitted: number | null; indexed: number | null }>;
}
interface InspectionRow {
  id: number;
  url: string;
  verdict: string | null;
  coverage_state: string | null;
  indexing_state: string | null;
  robots_state: string | null;
  last_crawl_time: string | null;
  google_canonical: string | null;
  user_canonical: string | null;
  mobile_verdict: string | null;
  rich_results: { verdict?: string | null; types?: string[] };
  inspected_at: string;
  canonicalMismatch: boolean;
  indexed: boolean;
}

type Drill = { kind: "page" | "query"; key: string } | null;

const posFmt = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toFixed(1));

// ====================================================================== KPI + chart
function Kpis({ days }: { days: number }) {
  const q = useProjectQuery<SummaryResp | Unavailable>(`/gsc/summary${qs({ days })}`);
  if (q.isLoading) return <KpiRow loading />;
  if (q.error || !q.data) return <KpiRow unavailable="Could not load the summary." />;
  if (isUnavailable(q.data) || !q.data.current) return <KpiRow unavailable={isUnavailable(q.data) ? q.data.reason : q.data.reason ?? "No data for this period."} />;
  const { current: c, deltas: d } = q.data;
  const sub = q.data.previousAvailable ? "vs previous period" : "No full previous period stored";
  return (
    <div>
      <div className="mb-2">
        <PeriodLabel period={q.data.period} previous={q.data.previousAvailable ? q.data.previousPeriod : null} />
      </div>
      <div className="grid gap-4 md:grid-cols-4">
        <StatCard label="Clicks" value={fmtNum(c.clicks)} delta={q.data.previousAvailable ? d?.clicks : null} sub={sub} source="gsc" icon={MousePointerClick} />
        <StatCard label="Impressions" value={fmtNum(c.impressions, { compact: true })} delta={q.data.previousAvailable ? d?.impressions : null} sub={sub} source="gsc" />
        <StatCard label="CTR" value={fmtPct(c.ctr, 2)} delta={q.data.previousAvailable ? d?.ctrPts : null} deltaSuffix=" pts" sub={sub} source="gsc" />
        <StatCard label="Average position" value={posFmt(c.position)} delta={q.data.previousAvailable ? d?.position : null} deltaSuffix="" sub="Impression-weighted; up = better" source="gsc" />
      </div>
    </div>
  );
}

function KpiRow({ loading, unavailable }: { loading?: boolean; unavailable?: string }) {
  return (
    <div className="grid gap-4 md:grid-cols-4">
      {["Clicks", "Impressions", "CTR", "Average position"].map((l) => (
        <StatCard key={l} label={l} value="—" loading={loading} unavailable={unavailable ?? null} source={loading ? null : "unavailable"} />
      ))}
    </div>
  );
}

function TrendCard({ days }: { days: number }) {
  const q = useProjectQuery<SeriesResp | Unavailable>(`/gsc/timeseries${qs({ days })}`);
  return (
    <Card className="mt-4">
      <CardHeader className="flex-row items-start justify-between gap-2">
        <div>
          <CardTitle>Performance over time</CardTitle>
          <CardDescription>Daily site totals from Search Console. Each metric has its own chart and axis.</CardDescription>
        </div>
        <SourceBadge source="gsc" />
      </CardHeader>
      <CardContent>
        <QueryState query={q} rows={6}>
          {(data) =>
            isUnavailable(data) || data.points.length === 0 ? (
              <EmptyState title="No daily data stored" description={isUnavailable(data) ? data.reason : "No rows in this period."} />
            ) : (
              <Tabs defaultValue="clicks">
                <TabsList>
                  <TabsTrigger value="clicks">Clicks</TabsTrigger>
                  <TabsTrigger value="impressions">Impressions</TabsTrigger>
                  <TabsTrigger value="ctr">CTR</TabsTrigger>
                  <TabsTrigger value="position">Position</TabsTrigger>
                </TabsList>
                <TabsContent value="clicks">
                  <TimeSeriesChart data={data.points as unknown as Array<Record<string, unknown>>} series={[{ key: "clicks", label: "Clicks", slot: 0 }]} />
                </TabsContent>
                <TabsContent value="impressions">
                  <TimeSeriesChart data={data.points as unknown as Array<Record<string, unknown>>} series={[{ key: "impressions", label: "Impressions", slot: 1 }]} />
                </TabsContent>
                <TabsContent value="ctr">
                  <TimeSeriesChart data={data.points as unknown as Array<Record<string, unknown>>} series={[{ key: "ctr", label: "CTR", slot: 2 }]} area={false} format={(v) => fmtPct(v, 1)} />
                </TabsContent>
                <TabsContent value="position">
                  <TimeSeriesChart data={data.points as unknown as Array<Record<string, unknown>>} series={[{ key: "position", label: "Avg. position", slot: 3 }]} area={false} reversed format={(v) => v.toFixed(1)} />
                </TabsContent>
              </Tabs>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== grouped tables
function ChangeCell({ value, suffix = "%", inverse }: { value: number | null | undefined; suffix?: string; inverse?: boolean }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground">—</span>;
  const good = inverse ? value < 0 : value > 0;
  return <span style={{ color: value === 0 ? undefined : good ? "var(--delta-up)" : "var(--delta-down)" }}>{`${value > 0 ? "+" : ""}${value}${suffix}`}</span>;
}

function GroupedTable({
  path,
  dimLabel,
  days,
  extra,
  exportPath,
  onRow,
  searchable = true,
  compact,
  renderKey,
}: {
  path: string;
  dimLabel: string;
  days: number;
  extra?: Record<string, string>;
  exportPath?: string;
  onRow?: (key: string) => void;
  searchable?: boolean;
  compact?: boolean;
  renderKey?: (item: GroupedItem) => React.ReactNode;
}) {
  const { p } = useSession();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [sort, setSort] = useState("-clicks");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => setTerm(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(1), [term, sort, days, path]);
  const q = useProjectQuery<GroupedResp | Unavailable>(`${path}${qs({ days, q: term, sort, page, pageSize: compact ? 20 : 50, ...extra })}`);
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {searchable ? (
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8" placeholder={`Filter ${dimLabel.toLowerCase()}…`} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        ) : null}
        <Select className="w-44" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
          <option value="-clicks">Most clicks</option>
          <option value="-impressions">Most impressions</option>
          <option value="-ctr">Highest CTR</option>
          <option value="ctr">Lowest CTR</option>
          <option value="position">Best position</option>
          <option value="-position">Worst position</option>
          <option value="key">A–Z</option>
        </Select>
        {exportPath ? (
          <Button asChild size="sm" variant="outline">
            <a href={downloadUrl(`${p}${exportPath}${qs({ days, q: term })}`)} download>
              <Download /> CSV
            </a>
          </Button>
        ) : null}
      </div>
      <QueryState query={q}>
        {(data) =>
          isUnavailable(data) ? (
            <EmptyState title="No data" description={data.reason} />
          ) : data.items.length === 0 ? (
            <EmptyState title={`No ${dimLabel.toLowerCase()} rows for this period`} description={data.coverageNote ?? undefined} />
          ) : (
            <>
              <Table>
                <THead>
                  <TR>
                    <TH>{dimLabel}</TH>
                    <TH className="text-right">Clicks</TH>
                    <TH className="text-right">Δ clicks</TH>
                    <TH className="text-right">Impressions</TH>
                    <TH className="text-right">CTR</TH>
                    <TH className="text-right">Position</TH>
                    <TH className="text-right">Δ pos.</TH>
                  </TR>
                </THead>
                <TBody>
                  {data.items.map((i) => (
                    <TR key={i.key} className={onRow ? "cursor-pointer" : undefined} onClick={onRow ? () => onRow(i.key) : undefined}>
                      <TD className="max-w-[380px] truncate text-xs" title={i.key}>
                        {renderKey ? renderKey(i) : i.label ?? i.key}
                      </TD>
                      <TD className="text-right tabular text-xs font-medium">{fmtNum(i.clicks)}</TD>
                      <TD className="text-right tabular text-xs">
                        <ChangeCell value={i.change?.clicks} />
                      </TD>
                      <TD className="text-right tabular text-xs">{fmtNum(i.impressions)}</TD>
                      <TD className="text-right tabular text-xs">{fmtPct(i.ctr, 2)}</TD>
                      <TD className="text-right tabular text-xs">{posFmt(i.position)}</TD>
                      <TD className="text-right tabular text-xs">
                        <ChangeCell value={i.change?.position} suffix="" />
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
              {data.coverageNote || data.notes?.length ? (
                <p className="text-[11px] text-muted-foreground">{[data.coverageNote, ...(data.notes ?? [])].filter(Boolean).join(" ")}</p>
              ) : null}
            </>
          )
        }
      </QueryState>
    </div>
  );
}

function DrillSheet({ drill, days, onClose }: { drill: Drill; days: number; onClose: () => void }) {
  return (
    <Sheet
      open={drill !== null}
      onOpenChange={(o) => !o && onClose()}
      title={drill ? (drill.kind === "page" ? "Queries for this page" : "Pages ranking for this query") : ""}
      description={drill ? <span className="break-all">{drill.key}</span> : undefined}
    >
      {drill ? (
        <div className="space-y-3">
          {drill.kind === "page" ? (
            <a href={drill.key} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
              Open page <ExternalLink className="h-3 w-3" />
            </a>
          ) : null}
          <GroupedTable
            path={drill.kind === "page" ? "/gsc/pages/queries" : "/gsc/queries/pages"}
            extra={drill.kind === "page" ? { url: drill.key } : { query: drill.key }}
            dimLabel={drill.kind === "page" ? "Query" : "Page"}
            days={Math.min(days, 28)}
            compact
            renderKey={drill.kind === "query" ? (i) => shortUrl(i.key) : undefined}
          />
          <p className="text-[11px] text-muted-foreground">Query and page pairs are stored for the most recent 28 days only, so this view covers at most 28 days.</p>
        </div>
      ) : null}
    </Sheet>
  );
}

// ====================================================================== opportunities
function OpportunitiesTab({ days, onDrill }: { days: number; onDrill: (d: Drill) => void }) {
  const q = useProjectQuery<OppResp | Unavailable>(`/gsc/opportunities${qs({ days })}`);
  return (
    <QueryState query={q}>
      {(data) =>
        isUnavailable(data) ? (
          <EmptyState title="No opportunities yet" description={data.reason} />
        ) : (
          <div className="grid gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <PeriodLabel period={data.period} previous={data.previousPeriod} />
              <SourceBadge source="rule_based" />
            </div>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-primary" /> Striking distance queries
                </CardTitle>
                <CardDescription>{data.definitions.strikingDistance}</CardDescription>
              </CardHeader>
              <CardContent>
                {data.strikingDistance.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No queries meet the criteria in this period.</p>
                ) : (
                  <Table>
                    <THead>
                      <TR>
                        <TH>Query</TH>
                        <TH>Top page</TH>
                        <TH className="text-right">Impressions</TH>
                        <TH className="text-right">Clicks</TH>
                        <TH className="text-right">CTR</TH>
                        <TH className="text-right">Position</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {data.strikingDistance.map((s) => (
                        <TR key={s.key} className="cursor-pointer" onClick={() => onDrill({ kind: "query", key: s.key })}>
                          <TD className="max-w-[260px] truncate text-xs font-medium">{s.key}</TD>
                          <TD className="max-w-[240px] truncate text-xs text-muted-foreground">{s.topPage ? shortUrl(s.topPage) : "—"}</TD>
                          <TD className="text-right tabular text-xs">{fmtNum(s.impressions)}</TD>
                          <TD className="text-right tabular text-xs">{fmtNum(s.clicks)}</TD>
                          <TD className="text-right tabular text-xs">{fmtPct(s.ctr, 2)}</TD>
                          <TD className="text-right tabular text-xs">{posFmt(s.position)}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                )}
              </CardContent>
            </Card>
            <div className="grid gap-4 lg:grid-cols-2">
              {(["lowCtrPages", "lowCtrQueries"] as const).map((k) => (
                <Card key={k}>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      {k === "lowCtrPages" ? "Low-CTR pages" : "Low-CTR queries"} <SourceBadge source="estimated" />
                    </CardTitle>
                    <CardDescription>{data.definitions.lowCtr} Click gap is an estimate against the site&apos;s own baseline.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {data[k].length === 0 ? (
                      <p className="text-xs text-muted-foreground">Nothing below the site&apos;s baseline in this period.</p>
                    ) : (
                      <Table>
                        <THead>
                          <TR>
                            <TH>{k === "lowCtrPages" ? "Page" : "Query"}</TH>
                            <TH className="text-right">CTR</TH>
                            <TH className="text-right">Baseline</TH>
                            <TH className="text-right">Pos.</TH>
                            <TH className="text-right">Click gap</TH>
                          </TR>
                        </THead>
                        <TBody>
                          {data[k].map((r) => (
                            <TR key={r.key} className="cursor-pointer" onClick={() => onDrill({ kind: k === "lowCtrPages" ? "page" : "query", key: r.key })}>
                              <TD className="max-w-[220px] truncate text-xs" title={r.key}>
                                {k === "lowCtrPages" ? shortUrl(r.key) : r.key}
                              </TD>
                              <TD className="text-right tabular text-xs">{fmtPct(r.ctr, 2)}</TD>
                              <TD className="text-right tabular text-xs text-muted-foreground">{fmtPct(r.baselineCtr, 2)}</TD>
                              <TD className="text-right tabular text-xs">{posFmt(r.position)}</TD>
                              <TD className="text-right tabular text-xs font-medium">{fmtNum(r.clickGap)}</TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <TrendingDown className="h-4 w-4 text-primary" /> Pages losing clicks
                </CardTitle>
                <CardDescription>{data.definitions.pageDrops}</CardDescription>
              </CardHeader>
              <CardContent>
                {data.pageDrops.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No significant page-level drops.</p>
                ) : (
                  <Table>
                    <THead>
                      <TR>
                        <TH>Page</TH>
                        <TH className="text-right">Previous</TH>
                        <TH className="text-right">Current</TH>
                        <TH className="text-right">Change</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {data.pageDrops.map((d) => (
                        <TR key={d.key} className="cursor-pointer" onClick={() => onDrill({ kind: "page", key: d.key })}>
                          <TD className="max-w-[380px] truncate text-xs" title={d.key}>
                            {shortUrl(d.key)}
                          </TD>
                          <TD className="text-right tabular text-xs">{fmtNum(d.previous)}</TD>
                          <TD className="text-right tabular text-xs">{fmtNum(d.current)}</TD>
                          <TD className="text-right tabular text-xs">
                            <ChangeCell value={d.changePct} />
                          </TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </div>
        )
      }
    </QueryState>
  );
}

// ====================================================================== sitemaps & inspections
function SitemapsTab() {
  const q = useProjectQuery<{ available: boolean; reason: string | null; items: SitemapRow[] }>("/gsc/sitemaps");
  return (
    <Card>
      <CardContent className="pt-5">
        <QueryState query={q}>
          {(data) =>
            !data.available ? (
              <EmptyState icon={FileSearch} title="No sitemap data" description={data.reason ?? undefined} />
            ) : (
              <Table>
                <THead>
                  <TR>
                    <TH>Sitemap</TH>
                    <TH>Type</TH>
                    <TH>Last submitted</TH>
                    <TH>Last read by Google</TH>
                    <TH className="text-right">Submitted URLs</TH>
                    <TH className="text-right">Warnings</TH>
                    <TH className="text-right">Errors</TH>
                    <TH>Status</TH>
                  </TR>
                </THead>
                <TBody>
                  {data.items.map((s) => {
                    const submitted = s.contents.reduce<number | null>((a, c) => (c.submitted === null ? a : (a ?? 0) + c.submitted), null);
                    return (
                      <TR key={s.id}>
                        <TD className="max-w-[300px] truncate text-xs" title={s.path}>
                          {shortUrl(s.path)}
                        </TD>
                        <TD className="text-xs">{s.type ? titleCase(s.type.toLowerCase()) : "—"}</TD>
                        <TD className="whitespace-nowrap text-xs">{fmtDate(s.last_submitted)}</TD>
                        <TD className="whitespace-nowrap text-xs">{fmtDate(s.last_downloaded)}</TD>
                        <TD className="text-right tabular text-xs">{fmtNum(submitted)}</TD>
                        <TD className="text-right tabular text-xs">{fmtNum(s.warnings)}</TD>
                        <TD className="text-right tabular text-xs">{fmtNum(s.errors)}</TD>
                        <TD>{s.errors > 0 ? <StatusBadge status="error" label="Errors" /> : s.is_pending ? <StatusBadge status="pending" /> : <StatusBadge status="success" label="Read" />}</TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

function InspectDialog({ open, onOpenChange, configured }: { open: boolean; onOpenChange: (o: boolean) => void; configured: boolean }) {
  const { project } = useSession();
  const [url, setUrl] = useState("");
  const inspect = useProjectMutation<{ url: string }, InspectionRow>("post", "/gsc/inspect", {
    success: (r) => `Inspected: ${r.verdict ?? "no verdict"}`,
    onSuccess: () => {
      setUrl("");
      onOpenChange(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Inspect a URL</DialogTitle>
          <DialogDescription>
            Runs Google&apos;s URL Inspection API for one URL on {project.domain}. This reads Google&apos;s index status only; it does not request indexing or change the site. Quota: 2,000 inspections per day.
          </DialogDescription>
        </DialogHeader>
        <Input placeholder={`${project.baseUrl.replace(/\/$/, "")}/page/`} value={url} onChange={(e) => setUrl(e.target.value)} />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!url.trim() || !configured} loading={inspect.isPending} onClick={() => inspect.mutate({ url: url.trim() })}>
            <SearchCheck /> Inspect
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function InspectionsTab({ configured }: { configured: boolean }) {
  const { can } = useSession();
  const [page, setPage] = useState(1);
  const [verdict, setVerdict] = useState("");
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<InspectionRow | null>(null);
  const q = useProjectQuery<{ available: boolean; reason: string | null; items: InspectionRow[]; total: number; page: number; pageSize: number }>(`/gsc/inspections${qs({ page, pageSize: 50, verdict })}`);
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-2">
        <Select className="w-44" value={verdict} onChange={(e) => { setVerdict(e.target.value); setPage(1); }} aria-label="Verdict">
          <option value="">All verdicts</option>
          <option value="PASS">Pass (indexed)</option>
          <option value="NEUTRAL">Neutral (excluded)</option>
          <option value="FAIL">Fail</option>
        </Select>
        <span className="text-xs text-muted-foreground">Key pages are inspected on each sync.</span>
        {can("write") ? (
          <Button size="sm" className="ml-auto" onClick={() => setOpen(true)} disabled={!configured} title={!configured ? "Connect Search Console first" : undefined}>
            <SearchCheck /> Inspect URL
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            !data.available && !verdict ? (
              <EmptyState icon={SearchCheck} title="No inspections yet" description={data.reason ?? undefined} />
            ) : (
              <>
                <Table>
                  <THead>
                    <TR>
                      <TH>URL</TH>
                      <TH>Verdict</TH>
                      <TH>Coverage</TH>
                      <TH>Canonical</TH>
                      <TH>Last crawl</TH>
                      <TH>Inspected</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {data.items.map((r) => (
                      <TR key={r.id} className="cursor-pointer" onClick={() => setDetail(r)}>
                        <TD className="max-w-[280px] truncate text-xs" title={r.url}>
                          {shortUrl(r.url)}
                        </TD>
                        <TD>{r.verdict ? <StatusBadge status={r.verdict === "PASS" ? "pass" : r.verdict === "FAIL" ? "fail" : "pending"} label={titleCase(r.verdict.toLowerCase())} /> : <StatusBadge status={null} />}</TD>
                        <TD className="max-w-[220px] truncate text-xs">{r.coverage_state ?? "—"}</TD>
                        <TD className="text-xs">{r.canonicalMismatch ? <Badge variant="warning">Google chose another</Badge> : r.google_canonical ? <Badge variant="success">Matches</Badge> : "—"}</TD>
                        <TD className="whitespace-nowrap text-xs">{fmtDate(r.last_crawl_time)}</TD>
                        <TD className="whitespace-nowrap text-xs text-muted-foreground">{fmtDateTime(r.inspected_at)}</TD>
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
      <InspectDialog open={open} onOpenChange={setOpen} configured={configured} />
      <Sheet open={detail !== null} onOpenChange={(o) => !o && setDetail(null)} title="URL Inspection result" description={detail ? <span className="break-all">{detail.url}</span> : undefined}>
        {detail ? (
          <div className="space-y-4">
            <KeyValue
              items={[
                ["Verdict", detail.verdict ?? "—"],
                ["Coverage", detail.coverage_state],
                ["Indexing allowed", detail.indexing_state],
                ["robots.txt", detail.robots_state],
                ["Last crawl", fmtDateTime(detail.last_crawl_time)],
                ["Declared canonical", detail.user_canonical],
                ["Google-selected canonical", detail.google_canonical],
                ["Mobile usability", detail.mobile_verdict],
                ["Rich results", detail.rich_results?.types?.length ? detail.rich_results.types.join(", ") : detail.rich_results?.verdict ?? "—"],
                ["Inspected", fmtDateTime(detail.inspected_at)],
              ]}
            />
            <div className="flex items-center gap-2">
              <SourceBadge source="gsc" />
              <span className="text-[11px] text-muted-foreground">Read-only result from Google&apos;s URL Inspection API.</span>
            </div>
            <JsonBlock value={detail.rich_results} />
          </div>
        ) : null}
      </Sheet>
    </Card>
  );
}

// ====================================================================== page
export default function SearchConsolePage() {
  const [days, setDays] = useState(28);
  const [drill, setDrill] = useState<Drill>(null);
  const status = useProjectQuery<ModuleStatus>("/gsc/status", {
    refetchInterval: (query) => ((query.state.data as ModuleStatus | undefined)?.sync.running ? 3000 : false),
  });
  const s = status.data;

  const header = (
    <PageHeader
      icon={SearchCheck}
      title="Google Search Console"
      description="Clicks, impressions, CTR and positions from the official Search Console API, with query and page breakdowns, sitemaps and URL Inspection. Read-only: nothing is submitted to Google or changed on the site."
      actions={
        <>
          {s?.hasData ? <RangeSelect value={days} onChange={setDays} options={RANGE_OPTIONS_GSC} /> : null}
          <SyncButton module="gsc" status={s} />
        </>
      }
    />
  );

  if (status.isLoading) {
    return (
      <div>
        {header}
        <LoadingBlock rows={8} />
      </div>
    );
  }
  if (!s) {
    return (
      <div>
        {header}
        <QueryState query={status}>{() => null}</QueryState>
      </div>
    );
  }

  return (
    <div>
      {header}
      <div className="mb-4">
        <FreshnessLine status={s} />
      </div>
      {!s.hasData ? (
        s.configured ? (
          <EmptyState
            icon={SearchCheck}
            title={s.sync.running ? "First sync in progress" : "Connected — no data synced yet"}
            description={s.sync.running ? "Pulling up to 16 months of data. This page refreshes automatically." : s.reason ?? "Run a sync to load data. The daily job runs at 09:10 (Asia/Karachi)."}
            action={<SyncButton module="gsc" status={s} />}
          />
        ) : (
          <NotConnected provider="Google Search Console" reason={s.reason ?? undefined} />
        )
      ) : (
        <>
          <Kpis days={days} />
          <TrendCard days={days} />
          <Tabs defaultValue="queries" className="mt-6">
            <TabsList className="flex-wrap">
              <TabsTrigger value="queries">Queries</TabsTrigger>
              <TabsTrigger value="pages">Pages</TabsTrigger>
              <TabsTrigger value="countries">Countries</TabsTrigger>
              <TabsTrigger value="devices">Devices</TabsTrigger>
              <TabsTrigger value="opportunities">Opportunities</TabsTrigger>
              <TabsTrigger value="sitemaps">Sitemaps</TabsTrigger>
              <TabsTrigger value="inspections">URL inspection</TabsTrigger>
            </TabsList>
            <TabsContent value="queries">
              <Card>
                <CardContent className="pt-5">
                  <GroupedTable path="/gsc/queries" dimLabel="Query" days={days} exportPath="/gsc/queries/export.csv" onRow={(key) => setDrill({ kind: "query", key })} />
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="pages">
              <Card>
                <CardContent className="pt-5">
                  <GroupedTable path="/gsc/pages" dimLabel="Page" days={days} exportPath="/gsc/pages/export.csv" onRow={(key) => setDrill({ kind: "page", key })} renderKey={(i) => shortUrl(i.key)} />
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="countries">
              <Card>
                <CardContent className="pt-5">
                  <GroupedTable path="/gsc/countries" dimLabel="Country" days={days} />
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="devices">
              <Card>
                <CardContent className="pt-5">
                  <GroupedTable path="/gsc/devices" dimLabel="Device" days={days} searchable={false} />
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="opportunities">
              <OpportunitiesTab days={days} onDrill={setDrill} />
            </TabsContent>
            <TabsContent value="sitemaps">
              <SitemapsTab />
            </TabsContent>
            <TabsContent value="inspections">
              <InspectionsTab configured={s.configured} />
            </TabsContent>
          </Tabs>
        </>
      )}
      <DrillSheet drill={drill} days={days} onClose={() => setDrill(null)} />
    </div>
  );
}
