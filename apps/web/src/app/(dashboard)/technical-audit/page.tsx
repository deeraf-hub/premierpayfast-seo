"use client";

import { ClipboardCheck, Download, ExternalLink, ListPlus, Loader2, Play, Search, Square, Zap } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { BarList, ScoreGauge, SegmentBar, SEVERITY_COLOR, scoreColor } from "@/components/charts";
import { CheckRow, EmptyState, ErrorState, JsonBlock, KeyValue, LoadingBlock, PageHeader, Pagination, QueryState, SeverityBadge, SourceBadge, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Progress, Select, Table, TBody, TD, TH, THead, TR } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { downloadUrl } from "@/lib/api";
import { useApiQuery, useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import type { Issue, Page, Task } from "@/lib/types";
import { fmtDate, fmtDateTime, fmtDuration, fmtNum, qs, shortUrl, titleCase } from "@/lib/utils";

interface SiteCheck {
  key: string;
  label: string;
  status: string;
  detail: string;
}
interface CrawlRow {
  id: number;
  status: string;
  mode: string;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  pages_crawled: number | null;
  urls_discovered: number | null;
  issues_count: number | null;
  health_score: number | null;
  triggered_by: string | null;
  error: string | null;
  summary?: Record<string, unknown> | null;
}
interface Progress {
  crawlId: number;
  status: string;
  phase: string;
  pagesCrawled: number;
  queued: number;
  discovered: number;
  startedAt: string;
}
interface LatestResp {
  latest: CrawlRow | null;
  lastCompleted: (CrawlRow & { summary: Record<string, unknown> | null }) | null;
  active: Progress | null;
}
interface Summary {
  openBySeverity: Record<string, number>;
  byStatus: Record<string, number>;
  byCategory: Array<{ category: string; label: string; count: number }>;
  byType: Array<{ type: string; severity: string; count: number; title: string; category: string | null; effort: string | null }>;
}
interface Catalog {
  categories: Array<{ key: string; label: string; weight: number }>;
  severities: Array<{ key: string; weight: number }>;
  scoringMethod: string;
}

// ====================================================================== crawl control
function CrawlControl({ latest }: { latest: LatestResp }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"full" | "quick">("full");
  const [maxPages, setMaxPages] = useState("500");
  const start = useProjectMutation<Record<string, unknown>>("post", "/crawls", { success: "Crawl started", onSuccess: () => setOpen(false) });
  const cancel = useProjectMutation<number>("post", (id) => `/crawls/${id}/cancel`, { success: "Cancelling crawl", body: () => ({}) });
  const active = latest.active;

  if (active) {
    return (
      <div className="flex items-center gap-3 rounded-md border bg-card px-3 py-1.5 text-xs">
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
        <span>
          {titleCase(active.phase)} · {active.pagesCrawled} pages · {active.queued} queued
        </span>
        {can("write") ? (
          <Button size="sm" variant="ghost" onClick={() => cancel.mutate(active.crawlId)} loading={cancel.isPending}>
            <Square /> Stop
          </Button>
        ) : null}
      </div>
    );
  }
  if (!can("write")) return null;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <Play /> Run audit
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Run a technical SEO crawl</DialogTitle>
            <DialogDescription>
              The crawler identifies itself honestly, respects robots.txt and crawl-delay, and only reads public pages. It never submits forms or touches payment flows.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <label className="flex cursor-pointer items-start gap-3 rounded-md border p-3 has-[:checked]:border-primary">
              <input type="radio" name="mode" checked={mode === "full"} onChange={() => setMode("full")} className="mt-1" />
              <div>
                <div className="text-sm font-medium">Full audit</div>
                <div className="text-xs text-muted-foreground">All pages up to the limit, external links, images and spelling. Updates the health score and auto-resolves fixed issues.</div>
              </div>
            </label>
            <label className="flex cursor-pointer items-start gap-3 rounded-md border p-3 has-[:checked]:border-primary">
              <input type="radio" name="mode" checked={mode === "quick"} onChange={() => setMode("quick")} className="mt-1" />
              <div>
                <div className="text-sm font-medium">Quick check</div>
                <div className="text-xs text-muted-foreground">First 50 pages, no external link or image probes. Used by the daily 09:00 job.</div>
              </div>
            </label>
            {mode === "full" ? (
              <div className="flex items-center gap-3 text-sm">
                <span className="text-xs text-muted-foreground">Max pages</span>
                <Input className="w-28" type="number" min={1} max={5000} value={maxPages} onChange={(e) => setMaxPages(e.target.value)} />
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button loading={start.isPending} onClick={() => start.mutate({ mode, ...(mode === "full" && maxPages ? { maxPages: Number(maxPages) } : {}) })}>
              <Play /> Start crawl
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ====================================================================== issue detail
function IssueSheet({ issueId, onClose }: { issueId: number | null; onClose: () => void }) {
  const { can, project } = useSession();
  const q = useProjectQuery<Issue & { definition: { title: string; description: string; impact: string; recommendation: string; effort: string } | null; task: { id: number; title: string; status: string; team: string | null } | null }>(
    issueId ? `/issues/${issueId}` : null,
  );
  const patch = useProjectMutation<{ status: string }>("patch", `/issues/${issueId}`, { success: "Issue updated" });
  const toTask = useProjectMutation<Record<string, unknown>, { task: Task; created: boolean }>("post", `/issues/${issueId}/task`, {
    success: (r) => (r.created ? `Task #${r.task.id} created` : `Already linked to task #${r.task.id}`),
  });
  const i = q.data;
  return (
    <Sheet
      open={issueId !== null}
      onOpenChange={(o) => !o && onClose()}
      title={i ? i.title : "Issue"}
      description={i ? <span className="break-all">{i.url ?? "Site-wide issue"}</span> : undefined}
      footer={
        i && can("write") ? (
          <>
            <Select className="w-40" value={i.status} onChange={(e) => patch.mutate({ status: e.target.value })} aria-label="Issue status">
              {["open", "in_progress", "resolved", "ignored"].map((s) => (
                <option key={s} value={s}>
                  {titleCase(s)}
                </option>
              ))}
            </Select>
            <Button onClick={() => toTask.mutate({})} loading={toTask.isPending} disabled={!!i.task}>
              <ListPlus /> {i.task ? `Task #${i.task.id}` : "Create task"}
            </Button>
          </>
        ) : null
      }
    >
      {q.isLoading ? <LoadingBlock /> : q.error ? <ErrorState error={q.error} /> : i ? (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <SeverityBadge severity={i.severity} />
            <Badge variant="outline">{titleCase(i.category)}</Badge>
            <StatusBadge status={i.status} />
            {i.effort ? <Badge variant="secondary">Effort: {i.effort}</Badge> : null}
            {i.url ? (
              <a href={i.url} target="_blank" rel="noreferrer noopener" className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline">
                Open page <ExternalLink className="h-3 w-3" />
              </a>
            ) : null}
          </div>
          <section>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">What was found</h4>
            <p>{i.description}</p>
          </section>
          {i.impact ? (
            <section>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Why it matters</h4>
              <p>{i.impact}</p>
            </section>
          ) : null}
          {i.recommendation ? (
            <section>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recommended fix</h4>
              <p>{i.recommendation}</p>
            </section>
          ) : null}
          {i.suggested_fix ? (
            <section>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Suggested implementation</h4>
              <JsonBlock value={i.suggested_fix} />
              <p className="mt-1 text-[11px] text-muted-foreground">Placeholders marked [VERIFY] or [TODO] must be confirmed by the team before anything is published.</p>
            </section>
          ) : null}
          <section>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Evidence</h4>
            <JsonBlock value={i.evidence} />
          </section>
          <KeyValue
            items={[
              ["First seen", fmtDateTime(i.first_seen_at)],
              ["Last seen", fmtDateTime(i.last_seen_at)],
              ["Resolved", fmtDateTime(i.resolved_at)],
              ["Linked task", i.task ? `#${i.task.id} · ${i.task.title} (${titleCase(i.task.status)})` : "None"],
              ["Project", project.domain],
            ]}
          />
        </div>
      ) : null}
    </Sheet>
  );
}

// ====================================================================== issues tab
function IssuesTab({ summary, categories, onOpen }: { summary: Summary | undefined; categories: Catalog["categories"]; onOpen: (id: number) => void }) {
  const { can } = useSession();
  const [severity, setSeverity] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [type, setType] = useState("");
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  useEffect(() => {
    const t = setTimeout(() => setTerm(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(1), [severity, category, status, type, term]);

  const q = useProjectQuery<Page<Issue>>(`/issues${qs({ severity, category, status, type, q: term, page, pageSize: 50 })}`);
  const bulk = useProjectMutation<Record<string, unknown>, { created: number; skipped: number }>("post", "/issues/tasks/bulk", {
    success: (r) => `${r.created} task(s) created, ${r.skipped} already linked`,
    onSuccess: () => setSelected(new Set()),
  });

  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <Card>
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search URL, title or type…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select className="w-36" value={severity} onChange={(e) => setSeverity(e.target.value)} aria-label="Severity">
            <option value="">All severities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
            <option value="critical,high">Critical + High</option>
          </Select>
          <Select className="w-44" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </Select>
          <Select className="w-52" value={type} onChange={(e) => setType(e.target.value)} aria-label="Issue type">
            <option value="">All issue types</option>
            {Object.values(
              (summary?.byType ?? []).reduce<Record<string, { type: string; title: string; count: number }>>((acc, t) => {
                acc[t.type] = { type: t.type, title: t.title, count: (acc[t.type]?.count ?? 0) + t.count };
                return acc;
              }, {}),
            ).map((t) => (
              <option key={t.type} value={t.type}>
                {t.title} ({t.count})
              </option>
            ))}
          </Select>
          <Select className="w-36" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="">Open + in progress</option>
            <option value="open">Open</option>
            <option value="in_progress">In progress</option>
            <option value="resolved">Resolved</option>
            <option value="ignored">Ignored</option>
            <option value="all">All statuses</option>
          </Select>
        </div>
        {can("write") ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Button size="sm" variant="outline" disabled={selected.size === 0} loading={bulk.isPending} onClick={() => bulk.mutate({ issueIds: [...selected] })}>
              <ListPlus /> Create tasks for {selected.size || ""} selected
            </Button>
            <Button size="sm" variant="ghost" loading={bulk.isPending} onClick={() => bulk.mutate({ minSeverity: "high" })}>
              <Zap /> Convert all critical + high to tasks
            </Button>
            <span className="text-muted-foreground">Duplicates are skipped automatically.</span>
          </div>
        ) : null}
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            data.items.length === 0 ? (
              <EmptyState icon={ClipboardCheck} title="No issues match these filters" />
            ) : (
              <>
                <Table>
                  <THead>
                    <TR>
                      {can("write") ? <TH className="w-8" /> : null}
                      <TH>Severity</TH>
                      <TH>Issue</TH>
                      <TH>URL</TH>
                      <TH>Category</TH>
                      <TH>Status</TH>
                      <TH>Last seen</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {data.items.map((i) => (
                      <TR key={i.id} className="cursor-pointer" onClick={() => onOpen(i.id)}>
                        {can("write") ? (
                          <TD onClick={(e) => e.stopPropagation()}>
                            <input type="checkbox" checked={selected.has(i.id)} onChange={() => toggle(i.id)} aria-label={`Select issue ${i.id}`} />
                          </TD>
                        ) : null}
                        <TD>
                          <SeverityBadge severity={i.severity} />
                        </TD>
                        <TD className="max-w-[340px]">
                          <div className="truncate font-medium">{i.title}</div>
                          {i.task_id ? <div className="text-[11px] text-muted-foreground">Task #{i.task_id}</div> : null}
                        </TD>
                        <TD className="max-w-[260px] truncate text-xs text-muted-foreground">{i.url ? shortUrl(i.url) : "Site-wide"}</TD>
                        <TD className="text-xs">{titleCase(i.category)}</TD>
                        <TD>
                          <StatusBadge status={i.status} />
                        </TD>
                        <TD className="whitespace-nowrap text-xs text-muted-foreground">{fmtDate(i.last_seen_at)}</TD>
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

// ====================================================================== pages tab
function PagesTab({ crawlId }: { crawlId: number | null }) {
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState("");
  const [search, setSearch] = useState("");
  const q = useProjectQuery<Page<Record<string, unknown>>>(crawlId ? `/crawls/${crawlId}/pages${qs({ page, pageSize: 50, q: search, ...(filter === "non200" ? { status: "non200" } : filter ? { indexable: filter } : {}) })}` : null);
  if (!crawlId) return <EmptyState title="No crawl yet" description="Run an audit to list crawled pages." />;
  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-2">
        <Input className="max-w-xs" placeholder="Filter by URL or title" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <Select className="w-44" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }} aria-label="Page filter">
          <option value="">All pages</option>
          <option value="true">Indexable</option>
          <option value="false">Non-indexable</option>
          <option value="non200">Non-200 status</option>
        </Select>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) => (
            <>
              <Table>
                <THead>
                  <TR>
                    <TH>URL</TH>
                    <TH>Status</TH>
                    <TH>Title</TH>
                    <TH className="text-right">Words</TH>
                    <TH className="text-right">Inlinks</TH>
                    <TH className="text-right">Depth</TH>
                    <TH className="text-right">Response</TH>
                    <TH>Indexable</TH>
                  </TR>
                </THead>
                <TBody>
                  {data.items.map((p) => (
                    <TR key={String(p.id)}>
                      <TD className="max-w-[260px] truncate text-xs" title={String(p.url)}>
                        {shortUrl(String(p.url))}
                      </TD>
                      <TD className="tabular text-xs">{p.status_code === null ? "—" : String(p.status_code)}</TD>
                      <TD className="max-w-[260px] truncate text-xs" title={String(p.title ?? "")}>
                        {String(p.title ?? "—")}
                      </TD>
                      <TD className="text-right tabular text-xs">{fmtNum(p.word_count as number | null)}</TD>
                      <TD className="text-right tabular text-xs">{fmtNum(p.inlinks_count as number | null)}</TD>
                      <TD className="text-right tabular text-xs">{fmtNum(p.depth as number | null)}</TD>
                      <TD className="text-right tabular text-xs">{p.response_ms ? `${p.response_ms} ms` : "—"}</TD>
                      <TD className="text-xs">{p.is_indexable ? <Badge variant="success">Yes</Badge> : <span title={String(p.indexability_reason ?? "")}><Badge variant="muted">No</Badge></span>}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
            </>
          )}
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== history tab
function HistoryTab() {
  const [page, setPage] = useState(1);
  const q = useProjectQuery<Page<CrawlRow>>(`/crawls${qs({ page, pageSize: 20 })}`);
  return (
    <Card>
      <CardContent className="pt-5">
        <QueryState query={q}>
          {(data) => (
            <>
              <Table>
                <THead>
                  <TR>
                    <TH>#</TH>
                    <TH>Started</TH>
                    <TH>Mode</TH>
                    <TH>Status</TH>
                    <TH className="text-right">Pages</TH>
                    <TH className="text-right">Issues</TH>
                    <TH className="text-right">Score</TH>
                    <TH>Triggered by</TH>
                    <TH>Note</TH>
                  </TR>
                </THead>
                <TBody>
                  {data.items.map((c) => (
                    <TR key={c.id}>
                      <TD className="tabular text-xs">{c.id}</TD>
                      <TD className="whitespace-nowrap text-xs">{fmtDateTime(c.started_at ?? c.created_at)}</TD>
                      <TD className="text-xs">{titleCase(c.mode)}</TD>
                      <TD>
                        <StatusBadge status={c.status} />
                      </TD>
                      <TD className="text-right tabular text-xs">{fmtNum(c.pages_crawled)}</TD>
                      <TD className="text-right tabular text-xs">{fmtNum(c.issues_count)}</TD>
                      <TD className="text-right tabular text-xs font-medium">{c.health_score ?? "—"}</TD>
                      <TD className="text-xs text-muted-foreground">{c.triggered_by ?? "—"}</TD>
                      <TD className="max-w-[280px] truncate text-xs text-muted-foreground" title={c.error ?? ""}>
                        {c.error ?? ""}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
              <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
            </>
          )}
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== page
function TechnicalAudit() {
  const router = useRouter();
  const params = useSearchParams();
  const issueParam = params.get("issue");
  const [issueId, setIssueId] = useState<number | null>(issueParam ? Number(issueParam) : null);

  const latest = useProjectQuery<LatestResp>("/crawls/latest", {
    refetchInterval: (query) => ((query.state.data as LatestResp | undefined)?.active ? 2000 : false),
  });
  const wasActive = useMemo(() => ({ v: false }), []);
  const summary = useProjectQuery<Summary>("/issues/summary");
  const catalog = useApiQuery<Catalog>("/crawler/catalog", { staleTime: Infinity });

  // When a running crawl finishes, refresh everything once.
  useEffect(() => {
    const active = !!latest.data?.active;
    if (wasActive.v && !active) {
      toast.success("Crawl finished");
      void summary.refetch();
    }
    wasActive.v = active;
  }, [latest.data?.active, wasActive, summary]);

  const openIssue = (id: number | null) => {
    setIssueId(id);
    const url = id ? `/technical-audit?issue=${id}` : "/technical-audit";
    router.replace(url, { scroll: false });
  };

  if (latest.isLoading) return <LoadingBlock rows={8} />;
  if (latest.error || !latest.data) return <ErrorState error={latest.error} />;
  const lc = latest.data.lastCompleted;
  const s = (lc?.summary ?? {}) as { checks?: SiteCheck[]; categories?: Array<{ category: string; label: string; weight: number; points: number; issues: number }>; grade?: { grade: string; label: string }; wafBlocked?: boolean; htmlPages?: number; indexablePages?: number; avgResponseMs?: number; durationMs?: number; sitemapUrlCount?: number; robots?: { blockedAgents?: string[] } | null };
  const active = latest.data.active;

  return (
    <div>
      <PageHeader
        icon={ClipboardCheck}
        title="Technical SEO Audit"
        description="Crawl-based audit of indexability, on-page SEO, content, links, performance signals and structured data. The health score is fully transparent: every point lost is tied to a listed issue."
        actions={
          <>
            <ExportButton />
            <CrawlControl latest={latest.data} />
          </>
        }
      />

      {active ? (
        <Card className="mb-5 p-4">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-medium">Crawl #{active.crawlId} — {titleCase(active.phase)}</span>
            <span className="tabular text-muted-foreground">
              {active.pagesCrawled} crawled · {active.discovered} discovered
            </span>
          </div>
          <Progress value={active.discovered ? (active.pagesCrawled / Math.max(active.discovered, 1)) * 100 : 5} />
        </Card>
      ) : null}

      {lc?.error ? (
        <div className="mb-5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          <strong>Last crawl ({fmtDateTime(lc.finished_at)}):</strong> {lc.error}
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[300px_1fr_1fr]">
        <Card className="flex flex-col items-center gap-3 p-5">
          <ScoreGauge score={lc?.health_score ?? null} sub={s.grade ? `Grade ${s.grade.grade} · ${s.grade.label}` : undefined} />
          <div className="flex items-center gap-2">
            <SourceBadge source={lc?.mode === "baseline" ? "manual_inspection" : "crawler"} />
            <span className="text-[11px] text-muted-foreground">{lc ? `${titleCase(lc.mode)} · ${fmtDate(lc.finished_at)}` : "No audit yet"}</span>
          </div>
          <div className="grid w-full grid-cols-3 gap-2 text-center text-xs">
            <div>
              <div className="text-base font-semibold tabular">{fmtNum(lc?.pages_crawled ?? null)}</div>
              <div className="text-muted-foreground">Pages</div>
            </div>
            <div>
              <div className="text-base font-semibold tabular">{fmtNum(s.indexablePages ?? null)}</div>
              <div className="text-muted-foreground">Indexable</div>
            </div>
            <div>
              <div className="text-base font-semibold tabular">{s.durationMs ? fmtDuration(s.durationMs) : "—"}</div>
              <div className="text-muted-foreground">Duration</div>
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Score by category</CardTitle>
            <CardDescription>Points earned of each category&apos;s weight</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {(s.categories ?? []).map((c) => {
              const pct = c.weight ? (c.points / c.weight) * 100 : 0;
              return (
                <div key={c.category} className="text-xs" title={`${c.issues} issue types`}>
                  <div className="mb-1 flex justify-between">
                    <span>{c.label}</span>
                    <span className="tabular text-muted-foreground">
                      {fmtNum(c.points, { digits: 1 })} / {c.weight}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-muted">
                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: scoreColor(pct) }} />
                  </div>
                </div>
              );
            })}
            {catalog.data ? <p className="pt-2 text-[11px] leading-relaxed text-muted-foreground">{catalog.data.scoringMethod}</p> : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Open issues</CardTitle>
            <CardDescription>By severity and most frequent types</CardDescription>
          </CardHeader>
          <CardContent>
            {summary.data ? (
              <>
                <SegmentBar
                  className="mb-4"
                  segments={(["critical", "high", "medium", "low"] as const).map((sv) => ({ label: titleCase(sv), value: summary.data.openBySeverity[sv] ?? 0, color: SEVERITY_COLOR[sv] }))}
                />
                <BarList
                  items={summary.data.byType.slice(0, 6).map((t) => ({ key: `${t.type}:${t.severity}`, label: t.title, value: t.count, color: SEVERITY_COLOR[t.severity] }))}
                />
              </>
            ) : (
              <LoadingBlock rows={3} />
            )}
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="issues" className="mt-6">
        <TabsList>
          <TabsTrigger value="issues">Issues</TabsTrigger>
          <TabsTrigger value="checks">Site checks</TabsTrigger>
          <TabsTrigger value="pages">Pages</TabsTrigger>
          <TabsTrigger value="history">Crawl history</TabsTrigger>
        </TabsList>
        <TabsContent value="issues">
          <IssuesTab summary={summary.data} categories={catalog.data?.categories ?? []} onOpen={openIssue} />
        </TabsContent>
        <TabsContent value="checks">
          <Card>
            <CardHeader>
              <CardTitle>Site-level checks</CardTitle>
              <CardDescription>robots.txt, AI crawler access, sitemaps, HTTPS/www redirects, staging and legacy domains, security headers</CardDescription>
            </CardHeader>
            <CardContent className="divide-y">
              {(s.checks ?? []).length ? (s.checks ?? []).map((c) => <CheckRow key={c.key} status={c.status} label={c.label} detail={c.detail} />) : <p className="py-4 text-xs text-muted-foreground">No site checks recorded yet.</p>}
              {s.robots?.blockedAgents?.length ? (
                <div className="pt-3 text-xs">
                  <div className="mb-1 font-medium">User agents disallowed in robots.txt</div>
                  <div className="flex flex-wrap gap-1">
                    {s.robots.blockedAgents.map((a) => (
                      <Badge key={a} variant="outline">
                        {a}
                      </Badge>
                    ))}
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="pages">
          <PagesTab crawlId={lc?.id ?? null} />
        </TabsContent>
        <TabsContent value="history">
          <HistoryTab />
        </TabsContent>
      </Tabs>

      <IssueSheet issueId={issueId} onClose={() => openIssue(null)} />
    </div>
  );
}

function ExportButton() {
  const { p } = useSession();
  return (
    <Button asChild size="sm" variant="outline">
      <a href={downloadUrl(`${p}/issues/export.csv`)} download>
        <Download /> Export CSV
      </a>
    </Button>
  );
}

export default function TechnicalAuditPage() {
  return (
    <Suspense fallback={<LoadingBlock rows={8} />}>
      <TechnicalAudit />
    </Suspense>
  );
}
