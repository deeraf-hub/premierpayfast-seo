"use client";

import { Download, Gauge, Play, Smartphone, Monitor } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { BarList, TimeSeriesChart } from "@/components/charts";
import { EmptyState, Freshness, KeyValue, PageHeader, Pagination, QueryState, SourceBadge, StatCard } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, TH, THead, TR, type BadgeVariant } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Tooltip } from "@/components/ui/tooltip";
import { downloadUrl } from "@/lib/api";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { fmtDateTime, fmtNum, qs, shortUrl } from "@/lib/utils";

// ====================================================================== types
type Rating = "good" | "needs_improvement" | "poor" | "unavailable";
interface FieldMetric {
  percentile: number;
  category?: string;
}
interface MetricAssessment {
  key: string;
  label: string;
  unit: "ms" | "score";
  coreVital: boolean;
  lab: { value: number | null; rating: Rating } | null;
  field: { value: number | null; rating: Rating } | null;
}
interface Assessment {
  fieldStatus: "pass" | "fail" | "unavailable";
  fieldScope: "url" | "origin" | null;
  labStatus: Rating;
  metrics: MetricAssessment[];
}
interface Opportunity {
  id: string;
  title: string;
  description?: string;
  savingsMs: number | null;
  displayValue: string | null;
  group: string;
}
interface RunDto {
  id: number;
  url: string;
  strategy: "mobile" | "desktop";
  checkedAt: string;
  source: string;
  error: string | null;
  scores: { performance: number | null; accessibility: number | null; bestPractices: number | null; seo: number | null; performanceRating: Rating };
  lab: { note: string; lcpMs: number | null; fcpMs: number | null; cls: number | null; tbtMs: number | null; speedIndexMs: number | null; ttiMs: number | null } | null;
  field: { available: boolean; scope: "url" | "origin" | null; overallCategory: string | null; note: string; lcp: FieldMetric | null; inp: FieldMetric | null; cls: FieldMetric | null; fcp: FieldMetric | null; ttfb: FieldMetric | null } | null;
  finalUrl: string | null;
  lighthouseVersion: string | null;
  assessment: Assessment | null;
  opportunitiesCount: number;
  topOpportunities: Opportunity[];
  opportunities?: Opportunity[];
  diagnostics?: Array<{ id: string; title: string; displayValue: string | null; score: number | null; group: string }>;
}
interface DataSource {
  source: string;
  lastSyncAt: string | null;
  lastError: string | null;
}
interface LatestResp {
  items: RunDto[];
  keyPages: Array<{ url: string; tested: boolean }>;
  available: boolean;
  dataSource: DataSource;
  message: string | null;
}
interface StatusResp {
  running: boolean;
  total?: number;
  done?: number;
  current?: string | null;
  apiKeyConfigured: boolean;
  keyPages: string[];
  dataSource: DataSource;
}
type Counts = Record<Rating, number>;
interface CwvStrategy {
  strategy: string;
  pagesTested: number;
  field: { pass: number; fail: number; unavailable: number };
  labStatus: Counts;
  metrics: Record<string, Counts>;
  avgPerformanceScore: number | null;
  originFieldOnly: number;
}
interface Threshold {
  key: string;
  label: string;
  unit: "ms" | "score";
  good: number;
  poor: number;
  coreVital: boolean;
  kind: "field" | "lab" | "both";
}
interface CwvResp {
  mobile: CwvStrategy;
  desktop: CwvStrategy;
  thresholds: Threshold[];
  note: string;
  available: boolean;
}
interface AggOpp {
  id: string;
  title: string;
  group: string;
  pages: number;
  totalSavingsMs: number;
  maxSavingsMs: number;
  strategies: string[];
  urls: string[];
}
interface HistoryPoint {
  id: number;
  strategy: string;
  checkedAt: string;
  error: string | null;
  performanceScore: number | null;
  lab: { lcpMs: number | null; cls: number | null; tbtMs: number | null; fcpMs: number | null } | null;
  field: { scope: string | null; lcp: number | null; inp: number | null; cls: number | null } | null;
}

// ====================================================================== helpers
const RATING_META: Record<Rating, { label: string; variant: BadgeVariant }> = {
  good: { label: "Good", variant: "success" },
  needs_improvement: { label: "Needs improvement", variant: "warning" },
  poor: { label: "Poor", variant: "danger" },
  unavailable: { label: "Unavailable", variant: "muted" },
};

function RatingBadge({ rating, label }: { rating: Rating | null | undefined; label?: string }) {
  const m = RATING_META[rating ?? "unavailable"];
  return <Badge variant={m.variant}>{label ?? m.label}</Badge>;
}

function FieldStatusBadge({ status }: { status: Assessment["fieldStatus"] | undefined }) {
  if (status === "pass") return <Badge variant="success">Passes CWV</Badge>;
  if (status === "fail") return <Badge variant="danger">Fails CWV</Badge>;
  return <Badge variant="muted">No field data</Badge>;
}

const ms = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
const clsFmt = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toFixed(3));
const fmtMetric = (unit: "ms" | "score", v: number | null | undefined) => (unit === "ms" ? ms(v) : clsFmt(v));
const metricOf = (a: Assessment | null | undefined, key: string) => a?.metrics.find((m) => m.key === key);

function ValueWithRating({ value, rating, unit }: { value: number | null | undefined; rating: Rating | undefined; unit: "ms" | "score" }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground">—</span>;
  const m = RATING_META[rating ?? "unavailable"];
  return (
    <Tooltip content={m.label}>
      <span className="inline-flex items-center gap-1.5 tabular">
        <span className="h-2 w-2 rounded-full" style={{ background: rating === "good" ? "var(--status-good)" : rating === "needs_improvement" ? "var(--status-warning)" : rating === "poor" ? "var(--status-critical)" : "hsl(var(--muted-foreground))" }} />
        {fmtMetric(unit, value)}
        <span className="sr-only">{m.label}</span>
      </span>
    </Tooltip>
  );
}

// ====================================================================== run dialog
function RunDialog({ open, onOpenChange, keyPages }: { open: boolean; onOpenChange: (o: boolean) => void; keyPages: string[] }) {
  const [scope, setScope] = useState<"key" | "url">("key");
  const [url, setUrl] = useState("");
  const [strategy, setStrategy] = useState<"mobile" | "desktop" | "both">("both");
  const run = useProjectMutation<Record<string, unknown>, { total: number }>("post", "/performance/run", {
    success: (r) => `PageSpeed check started for ${r.total} test(s). Results appear as each finishes.`,
    onSuccess: () => onOpenChange(false),
  });
  const submit = () => run.mutate(scope === "url" ? { url, strategy } : { strategy });
  const tests = (scope === "key" ? keyPages.length : 1) * (strategy === "both" ? 2 : 1);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Run PageSpeed test</DialogTitle>
          <DialogDescription>Tests run one at a time through Google PageSpeed Insights. Each test takes 20 to 60 seconds.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Field label="Pages">
            <Select value={scope} onChange={(e) => setScope(e.target.value as "key" | "url")}>
              <option value="key">All key pages ({keyPages.length})</option>
              <option value="url">A single URL</option>
            </Select>
          </Field>
          {scope === "url" ? (
            <Field label="URL" help="Must be on the project's domain.">
              <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://premierpayfast.com/onecheckout/" list="perf-key-pages" />
              <datalist id="perf-key-pages">
                {keyPages.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>
            </Field>
          ) : null}
          <Field label="Device">
            <Select value={strategy} onChange={(e) => setStrategy(e.target.value as "mobile" | "desktop" | "both")}>
              <option value="both">Mobile and desktop</option>
              <option value="mobile">Mobile</option>
              <option value="desktop">Desktop</option>
            </Select>
          </Field>
          <p className="text-xs text-muted-foreground">{tests} test(s) will run.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} loading={run.isPending} disabled={scope === "url" && !/^https?:\/\//.test(url)}>
            <Play /> Run
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ====================================================================== latest results table
function LatestTable({ data, onOpen }: { data: LatestResp; onOpen: (id: number) => void }) {
  const [strategy, setStrategy] = useState<"mobile" | "desktop">("mobile");
  const rows = data.items.filter((i) => i.strategy === strategy);
  const untested = data.keyPages.filter((k) => !data.items.some((i) => i.url === k.url && i.strategy === strategy));
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>Latest results by page</CardTitle>
          <CardDescription>Lab = one simulated Lighthouse load (diagnostic). Field = Chrome UX Report, real users, 75th percentile over 28 days.</CardDescription>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant={strategy === "mobile" ? "default" : "outline"} onClick={() => setStrategy("mobile")}>
            <Smartphone /> Mobile
          </Button>
          <Button size="sm" variant={strategy === "desktop" ? "default" : "outline"} onClick={() => setStrategy("desktop")}>
            <Monitor /> Desktop
          </Button>
        </div>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <THead>
            <TR>
              <TH rowSpan={2}>Page</TH>
              <TH rowSpan={2}>Tested</TH>
              <TH colSpan={4} className="border-l text-center">
                Lab (Lighthouse) <SourceBadge source="verified" />
              </TH>
              <TH colSpan={4} className="border-l text-center">
                Field (Chrome UX Report) <SourceBadge source="verified" />
              </TH>
            </TR>
            <TR>
              <TH className="border-l">Score</TH>
              <TH>LCP</TH>
              <TH>CLS</TH>
              <TH>TBT</TH>
              <TH className="border-l">LCP p75</TH>
              <TH>INP p75</TH>
              <TH>CLS p75</TH>
              <TH>Core Web Vitals</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((r) => {
              const a = r.assessment;
              const fieldOk = !!r.field?.available;
              return (
                <TR key={r.id} className="cursor-pointer" onClick={() => onOpen(r.id)}>
                  <TD className="max-w-[220px] truncate font-medium" title={r.url}>
                    {shortUrl(r.url)}
                  </TD>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground">{fmtDateTime(r.checkedAt)}</TD>
                  {r.error ? (
                    <TD colSpan={8} className="border-l text-xs text-red-600 dark:text-red-400">
                      Test failed: {r.error}
                    </TD>
                  ) : (
                    <>
                      <TD className="border-l">
                        <RatingBadge rating={r.scores.performanceRating} label={r.scores.performance === null ? "—" : String(r.scores.performance)} />
                      </TD>
                      <TD>
                        <ValueWithRating value={metricOf(a, "lcp")?.lab?.value} rating={metricOf(a, "lcp")?.lab?.rating} unit="ms" />
                      </TD>
                      <TD>
                        <ValueWithRating value={metricOf(a, "cls")?.lab?.value} rating={metricOf(a, "cls")?.lab?.rating} unit="score" />
                      </TD>
                      <TD>
                        <ValueWithRating value={metricOf(a, "tbt")?.lab?.value} rating={metricOf(a, "tbt")?.lab?.rating} unit="ms" />
                      </TD>
                      {fieldOk ? (
                        <>
                          <TD className="border-l">
                            <ValueWithRating value={metricOf(a, "lcp")?.field?.value} rating={metricOf(a, "lcp")?.field?.rating} unit="ms" />
                          </TD>
                          <TD>
                            <ValueWithRating value={metricOf(a, "inp")?.field?.value} rating={metricOf(a, "inp")?.field?.rating} unit="ms" />
                          </TD>
                          <TD>
                            <ValueWithRating value={metricOf(a, "cls")?.field?.value} rating={metricOf(a, "cls")?.field?.rating} unit="score" />
                          </TD>
                          <TD>
                            <div className="flex items-center gap-1.5">
                              <FieldStatusBadge status={a?.fieldStatus} />
                              {a?.fieldScope === "origin" ? (
                                <Tooltip content="This URL has too little traffic; values are for the whole origin.">
                                  <span>
                                    <Badge variant="outline">Origin</Badge>
                                  </span>
                                </Tooltip>
                              ) : null}
                            </div>
                          </TD>
                        </>
                      ) : (
                        <TD colSpan={4} className="border-l text-xs text-muted-foreground">
                          Field data unavailable: not enough real-user data in the Chrome UX Report.
                        </TD>
                      )}
                    </>
                  )}
                </TR>
              );
            })}
          </TBody>
        </Table>
        {!rows.length ? <EmptyState title={`No ${strategy} results yet`} description="Run a test to measure the key pages." className="mt-4" /> : null}
        {untested.length && rows.length ? (
          <p className="mt-3 text-xs text-muted-foreground">
            Not yet tested on {strategy}: {untested.map((u) => shortUrl(u.url)).join(", ")}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

// ====================================================================== CWV summary
function CwvSummary() {
  const q = useProjectQuery<CwvResp>("/performance/cwv");
  return (
    <QueryState query={q}>
      {(d) =>
        !d.available ? (
          <EmptyState icon={Gauge} title="No Core Web Vitals data yet" description="Run a PageSpeed test to populate the summary." />
        ) : (
          <div className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              {[d.mobile, d.desktop].map((s) => (
                <Card key={s.strategy}>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 capitalize">
                      {s.strategy === "mobile" ? <Smartphone className="h-4 w-4" /> : <Monitor className="h-4 w-4" />} {s.strategy}
                    </CardTitle>
                    <CardDescription>
                      {s.pagesTested} page(s) tested. Average lab score {s.avgPerformanceScore ?? "—"}.
                      {s.originFieldOnly ? ` ${s.originFieldOnly} page(s) only have origin-level field data.` : ""}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="flex flex-wrap gap-2 text-sm">
                      <Badge variant="success">Pass: {s.field.pass}</Badge>
                      <Badge variant="danger">Fail: {s.field.fail}</Badge>
                      <Badge variant="muted">No field data: {s.field.unavailable}</Badge>
                      <SourceBadge source="verified" />
                    </div>
                    <Table>
                      <THead>
                        <TR>
                          <TH>Metric</TH>
                          <TH>Good</TH>
                          <TH>Needs improvement</TH>
                          <TH>Poor</TH>
                          <TH>Unavailable</TH>
                        </TR>
                      </THead>
                      <TBody>
                        {Object.entries(s.metrics)
                          .sort(([a], [b]) => a.localeCompare(b))
                          .map(([k, c]) => (
                            <TR key={k}>
                              <TD className="text-xs">
                                {k.split(".")[0].toUpperCase()} <Badge variant={k.endsWith(".field") ? "info" : "secondary"}>{k.endsWith(".field") ? "field" : "lab"}</Badge>
                              </TD>
                              <TD className="tabular">{c.good}</TD>
                              <TD className="tabular">{c.needs_improvement}</TD>
                              <TD className="tabular">{c.poor}</TD>
                              <TD className="tabular text-muted-foreground">{c.unavailable}</TD>
                            </TR>
                          ))}
                      </TBody>
                    </Table>
                  </CardContent>
                </Card>
              ))}
            </div>
            <Card>
              <CardHeader>
                <CardTitle>Threshold legend</CardTitle>
                <CardDescription>{d.note}</CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <THead>
                    <TR>
                      <TH>Metric</TH>
                      <TH>Data</TH>
                      <TH>
                        <RatingBadge rating="good" />
                      </TH>
                      <TH>
                        <RatingBadge rating="needs_improvement" />
                      </TH>
                      <TH>
                        <RatingBadge rating="poor" />
                      </TH>
                    </TR>
                  </THead>
                  <TBody>
                    {d.thresholds.map((t) => (
                      <TR key={t.key}>
                        <TD>
                          {t.label} {t.coreVital ? <Badge variant="default">Core Web Vital</Badge> : null}
                        </TD>
                        <TD className="text-xs text-muted-foreground">{t.kind === "both" ? "Lab and field" : t.kind === "lab" ? "Lab only" : "Field only"}</TD>
                        <TD className="tabular">≤ {fmtMetric(t.unit, t.good)}</TD>
                        <TD className="tabular">
                          {fmtMetric(t.unit, t.good)} to {fmtMetric(t.unit, t.poor)}
                        </TD>
                        <TD className="tabular">&gt; {fmtMetric(t.unit, t.poor)}</TD>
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

// ====================================================================== history
const HISTORY_METRICS: Record<string, { label: string; get: (p: HistoryPoint) => number | null; format: (v: number) => string }> = {
  score: { label: "Lab performance score", get: (p) => p.performanceScore, format: (v) => String(Math.round(v)) },
  lab_lcp: { label: "Lab LCP (ms)", get: (p) => p.lab?.lcpMs ?? null, format: (v) => ms(v) },
  lab_tbt: { label: "Lab TBT (ms)", get: (p) => p.lab?.tbtMs ?? null, format: (v) => ms(v) },
  field_lcp: { label: "Field LCP p75 (ms)", get: (p) => p.field?.lcp ?? null, format: (v) => ms(v) },
  field_inp: { label: "Field INP p75 (ms)", get: (p) => p.field?.inp ?? null, format: (v) => ms(v) },
  lab_cls: { label: "Lab CLS", get: (p) => p.lab?.cls ?? null, format: (v) => v.toFixed(3) },
};

function History({ urls }: { urls: string[] }) {
  const [url, setUrl] = useState(urls[0] ?? "");
  const [metric, setMetric] = useState("score");
  const [days, setDays] = useState(90);
  useEffect(() => {
    if (!url && urls[0]) setUrl(urls[0]);
  }, [urls, url]);
  const q = useProjectQuery<{ points: HistoryPoint[] }>(url ? `/performance/history${qs({ url, days })}` : null);
  const def = HISTORY_METRICS[metric];
  const data = useMemo(() => {
    const byDay = new Map<string, Record<string, unknown>>();
    for (const p of q.data?.points ?? []) {
      if (p.error) continue;
      const v = def.get(p);
      if (v === null) continue;
      const date = p.checkedAt.slice(0, 10);
      const row = byDay.get(date) ?? { date };
      row[p.strategy] = v;
      byDay.set(date, row);
    }
    return Array.from(byDay.values()).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }, [q.data, def]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>History per URL</CardTitle>
        <CardDescription>One metric at a time on a single axis. Lab values vary between runs; field values are 28-day rolling.</CardDescription>
        <div className="flex flex-wrap gap-2 pt-2">
          <Select value={url} onChange={(e) => setUrl(e.target.value)} className="w-72">
            {urls.map((u) => (
              <option key={u} value={u}>
                {shortUrl(u)}
              </option>
            ))}
          </Select>
          <Select value={metric} onChange={(e) => setMetric(e.target.value)} className="w-56">
            {Object.entries(HISTORY_METRICS).map(([k, m]) => (
              <option key={k} value={k}>
                {m.label}
              </option>
            ))}
          </Select>
          <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="w-36">
            {[30, 90, 180, 365].map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </Select>
        </div>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {() =>
            data.length ? (
              <TimeSeriesChart
                data={data}
                area={false}
                series={[
                  { key: "mobile", label: "Mobile", slot: 0 },
                  { key: "desktop", label: "Desktop", slot: 1 },
                ]}
                format={def.format}
              />
            ) : (
              <EmptyState title="No history for this URL and metric" description={metric.startsWith("field") ? "Field data is unavailable for this URL." : "Run tests over time to build a trend."} />
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== opportunities
function Opportunities() {
  const [strategy, setStrategy] = useState("");
  const q = useProjectQuery<{ items: AggOpp[]; runsConsidered: number; note: string }>(`/performance/opportunities${qs({ strategy })}`);
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>Top opportunities across key pages</CardTitle>
          <CardDescription>
            Lighthouse lab estimates. <SourceBadge source="estimated" />
          </CardDescription>
        </div>
        <Select value={strategy} onChange={(e) => setStrategy(e.target.value)} className="w-40">
          <option value="">Both devices</option>
          <option value="mobile">Mobile</option>
          <option value="desktop">Desktop</option>
        </Select>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(d) =>
            d.items.length ? (
              <div className="space-y-6">
                <BarList items={d.items.slice(0, 10).map((o) => ({ key: o.id, label: o.title, value: Math.round(o.maxSavingsMs), hint: `${o.pages} page(s)` }))} format={(v) => `${fmtNum(v)} ms`} />
                <Table>
                  <THead>
                    <TR>
                      <TH>Opportunity</TH>
                      <TH>Group</TH>
                      <TH>Pages</TH>
                      <TH>Devices</TH>
                      <TH>Max savings</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {d.items.map((o) => (
                      <TR key={o.id}>
                        <TD>
                          <div className="font-medium">{o.title}</div>
                          <div className="text-xs text-muted-foreground">{o.urls.map((u) => shortUrl(u)).slice(0, 5).join(", ")}</div>
                        </TD>
                        <TD className="text-xs">{o.group}</TD>
                        <TD className="tabular">{o.pages}</TD>
                        <TD className="text-xs">{o.strategies.join(", ")}</TD>
                        <TD className="tabular">{o.maxSavingsMs ? ms(o.maxSavingsMs) : "—"}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                <p className="text-xs text-muted-foreground">{d.note}</p>
              </div>
            ) : (
              <EmptyState title="No opportunities recorded" description="Opportunities appear after successful PageSpeed tests." />
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== run history list
function RunsList({ onOpen }: { onOpen: (id: number) => void }) {
  const [page, setPage] = useState(1);
  const [errors, setErrors] = useState(false);
  const q = useProjectQuery<{ items: RunDto[]; total: number; page: number; pageSize: number }>(`/performance/runs${qs({ page, pageSize: 25, errors: errors ? "true" : "" })}`);
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>All test runs</CardTitle>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={errors} onChange={(e) => (setErrors(e.target.checked), setPage(1))} /> Failed runs only
        </label>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(d) => (
            <>
              <Table>
                <THead>
                  <TR>
                    <TH>When</TH>
                    <TH>Page</TH>
                    <TH>Device</TH>
                    <TH>Lab score</TH>
                    <TH>Field</TH>
                    <TH>Result</TH>
                  </TR>
                </THead>
                <TBody>
                  {d.items.map((r) => (
                    <TR key={r.id} className="cursor-pointer" onClick={() => onOpen(r.id)}>
                      <TD className="whitespace-nowrap text-xs">{fmtDateTime(r.checkedAt)}</TD>
                      <TD className="max-w-[240px] truncate">{shortUrl(r.url)}</TD>
                      <TD className="capitalize">{r.strategy}</TD>
                      <TD className="tabular">{r.scores.performance ?? "—"}</TD>
                      <TD>{r.error ? "—" : <FieldStatusBadge status={r.assessment?.fieldStatus} />}</TD>
                      <TD className="max-w-[280px] truncate text-xs">{r.error ? <span className="text-red-600 dark:text-red-400">Failed: {r.error}</span> : "OK"}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              {!d.items.length ? <EmptyState title="No runs" /> : null}
              <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
            </>
          )}
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== detail sheet
function RunSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const q = useProjectQuery<RunDto>(id ? `/performance/runs/${id}` : null);
  const r = q.data;
  return (
    <Sheet open={id !== null} onOpenChange={(o) => !o && onClose()} title={r ? `${shortUrl(r.url)} (${r.strategy})` : "PageSpeed run"} description={r ? `Tested ${fmtDateTime(r.checkedAt)}${r.lighthouseVersion ? `, Lighthouse ${r.lighthouseVersion}` : ""}` : undefined}>
      <QueryState query={q}>
        {(r) =>
          r.error ? (
            <EmptyState title="This test failed" description={r.error} />
          ) : (
            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {(
                  [
                    ["Performance", r.scores.performance],
                    ["Accessibility", r.scores.accessibility],
                    ["Best practices", r.scores.bestPractices],
                    ["SEO", r.scores.seo],
                  ] as Array<[string, number | null]>
                ).map(([l, v]) => (
                  <Card key={l} className="p-3">
                    <div className="text-xs text-muted-foreground">{l}</div>
                    <div className="text-xl font-semibold">{v ?? "—"}</div>
                  </Card>
                ))}
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <Card className="p-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-sm font-semibold">Lab data</span>
                    <Badge variant="secondary">Lighthouse, simulated</Badge>
                  </div>
                  <KeyValue
                    items={(["lcp", "fcp", "cls", "tbt", "si"] as const).map((k) => {
                      const m = metricOf(r.assessment, k);
                      return [m?.label ?? k, <ValueWithRating key={k} value={m?.lab?.value} rating={m?.lab?.rating} unit={m?.unit ?? "ms"} />];
                    })}
                  />
                  <p className="mt-3 text-[11px] text-muted-foreground">{r.lab?.note}</p>
                </Card>
                <Card className="p-4">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-sm font-semibold">Field data</span>
                    {r.field?.available ? <Badge variant="info">{r.field.scope === "origin" ? "Origin-level" : "This URL"}</Badge> : <Badge variant="muted">Unavailable</Badge>}
                  </div>
                  {r.field?.available ? (
                    <>
                      <KeyValue
                        items={(["lcp", "inp", "cls", "fcp", "ttfb"] as const).map((k) => {
                          const m = metricOf(r.assessment, k);
                          return [m?.label ?? k, <ValueWithRating key={k} value={m?.field?.value} rating={m?.field?.rating} unit={m?.unit ?? "ms"} />];
                        })}
                      />
                      <div className="mt-3">
                        <FieldStatusBadge status={r.assessment?.fieldStatus} />
                      </div>
                    </>
                  ) : null}
                  <p className="mt-3 text-[11px] text-muted-foreground">{r.field?.note}</p>
                </Card>
              </div>
              <div>
                <h3 className="mb-2 text-sm font-semibold">Opportunities ({r.opportunities?.length ?? 0})</h3>
                {r.opportunities?.length ? (
                  <Table>
                    <TBody>
                      {r.opportunities.map((o) => (
                        <TR key={o.id}>
                          <TD>
                            <div className="font-medium">{o.title}</div>
                            {o.displayValue ? <div className="text-xs text-muted-foreground">{o.displayValue}</div> : null}
                          </TD>
                          <TD className="text-xs">{o.group}</TD>
                          <TD className="tabular">{o.savingsMs ? ms(o.savingsMs) : "—"}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                ) : (
                  <p className="text-xs text-muted-foreground">None reported.</p>
                )}
              </div>
              {r.diagnostics?.length ? (
                <div>
                  <h3 className="mb-2 text-sm font-semibold">Diagnostics and SEO audits</h3>
                  <Table>
                    <TBody>
                      {r.diagnostics.map((d) => (
                        <TR key={d.id}>
                          <TD>{d.title}</TD>
                          <TD className="text-xs">{d.group === "seo-audit" ? "SEO audit" : d.group}</TD>
                          <TD className="text-xs text-muted-foreground">{d.displayValue ?? ""}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              ) : null}
            </div>
          )
        }
      </QueryState>
    </Sheet>
  );
}

// ====================================================================== page
export default function PerformancePage() {
  const { p, can } = useSession();
  const [runOpen, setRunOpen] = useState(false);
  const [detail, setDetail] = useState<number | null>(null);
  const status = useProjectQuery<StatusResp>("/performance/status", { refetchInterval: (query) => ((query.state.data as StatusResp | undefined)?.running ? 4000 : false) });
  const latest = useProjectQuery<LatestResp>("/performance/latest", { refetchInterval: status.data?.running ? 6000 : false });
  const running = !!status.data?.running;
  const items = latest.data?.items ?? [];
  const ok = items.filter((i) => !i.error);
  const mobile = ok.filter((i) => i.strategy === "mobile");
  const avg = (xs: Array<number | null>) => {
    const v = xs.filter((x): x is number => x !== null);
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  };
  const avgMobile = avg(mobile.map((m) => m.scores.performance));
  const avgDesktop = avg(ok.filter((i) => i.strategy === "desktop").map((m) => m.scores.performance));
  const withField = ok.filter((i) => i.assessment?.fieldStatus !== "unavailable");
  const passing = withField.filter((i) => i.assessment?.fieldStatus === "pass").length;
  const failedLatest = items.filter((i) => i.error).length;

  return (
    <div>
      <PageHeader
        title="Website Performance"
        icon={Gauge}
        description="Google PageSpeed Insights for key pages. Field data (real users) decides Core Web Vitals; lab data is a single simulated load for diagnosis."
        actions={
          <>
            {status.data?.dataSource?.lastSyncAt ? <Freshness at={status.data.dataSource.lastSyncAt} label="Last check" /> : null}
            <Button asChild variant="outline" size="sm">
              <a href={downloadUrl(`${p}/performance/export.csv`)} download>
                <Download /> CSV
              </a>
            </Button>
            {can("write") ? (
              <Button size="sm" onClick={() => setRunOpen(true)} loading={running} disabled={running}>
                <Play /> {running ? `Running ${status.data?.done ?? 0}/${status.data?.total ?? 0}` : "Run test"}
              </Button>
            ) : null}
          </>
        }
      />
      {status.data && !status.data.apiKeyConfigured ? (
        <div className="mb-4 rounded-md border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          No PageSpeed API key is configured. Keyless requests share a very small Google quota and often fail with HTTP 429; add a key on the Integrations page for reliable daily checks.
        </div>
      ) : null}
      {running ? <div className="mb-4 rounded-md border border-primary/30 bg-primary/5 px-4 py-2 text-xs">Testing {status.data?.current ?? "…"}</div> : null}

      <div className="grid gap-4 md:grid-cols-4">
        <StatCard label="Avg mobile score (lab)" value={avgMobile ?? "—"} unavailable={avgMobile === null ? "No successful mobile tests yet." : null} source={avgMobile === null ? null : "verified"} loading={latest.isLoading} />
        <StatCard label="Avg desktop score (lab)" value={avgDesktop ?? "—"} unavailable={avgDesktop === null ? "No successful desktop tests yet." : null} source={avgDesktop === null ? null : "verified"} loading={latest.isLoading} />
        <StatCard
          label="Passing Core Web Vitals (field)"
          value={`${passing} / ${withField.length}`}
          unavailable={withField.length ? null : "No field data for tested pages."}
          sub="Tests with field data"
          source={withField.length ? "verified" : null}
          loading={latest.isLoading}
        />
        <StatCard label="Key pages tested" value={`${latest.data?.keyPages.filter((k) => k.tested).length ?? 0} / ${latest.data?.keyPages.length ?? 0}`} sub={failedLatest ? `${failedLatest} latest test(s) failed` : "Latest tests succeeded"} loading={latest.isLoading} />
      </div>

      <Tabs defaultValue="latest" className="mt-6">
        <TabsList>
          <TabsTrigger value="latest">Latest results</TabsTrigger>
          <TabsTrigger value="cwv">Core Web Vitals</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
          <TabsTrigger value="opportunities">Opportunities</TabsTrigger>
          <TabsTrigger value="runs">All runs</TabsTrigger>
        </TabsList>
        <TabsContent value="latest">
          <QueryState query={latest}>
            {(d) =>
              d.items.length ? (
                <LatestTable data={d} onOpen={setDetail} />
              ) : (
                <EmptyState icon={Gauge} title="No PageSpeed tests yet" description={d.message ?? undefined} action={can("write") ? <Button size="sm" onClick={() => setRunOpen(true)}>Run test</Button> : undefined} />
              )
            }
          </QueryState>
        </TabsContent>
        <TabsContent value="cwv">
          <CwvSummary />
        </TabsContent>
        <TabsContent value="history">
          <History urls={Array.from(new Set([...(latest.data?.keyPages.map((k) => k.url) ?? []), ...items.map((i) => i.url)]))} />
        </TabsContent>
        <TabsContent value="opportunities">
          <Opportunities />
        </TabsContent>
        <TabsContent value="runs">
          <RunsList onOpen={setDetail} />
        </TabsContent>
      </Tabs>

      <RunDialog open={runOpen} onOpenChange={setRunOpen} keyPages={status.data?.keyPages ?? []} />
      <RunSheet id={detail} onClose={() => setDetail(null)} />
    </div>
  );
}
