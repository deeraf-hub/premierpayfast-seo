"use client";

import { Activity, AlertOctagon, ArrowRight, BarChart3, Bot, CalendarDays, ClipboardCheck, Gauge, Link2, ListChecks, MousePointerClick, Search, Sparkles, Target, TrendingUp, Workflow } from "lucide-react";
import Link from "next/link";
import { BarList, ScoreGauge, SegmentBar, SEVERITY_COLOR, scoreColor } from "@/components/charts";
import { ErrorState, Freshness, LoadingBlock, PageHeader, SectionTitle, SeverityBadge, SourceBadge, StatCard, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Table, TBody, TD, TH, THead, TR } from "@/components/ui/primitives";
import { useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import type { DataSourceState, Recommendation } from "@/lib/types";
import { fmtDate, fmtDateTime, fmtNum, fmtPct, fmtRelative, shortUrl, titleCase } from "@/lib/utils";

interface Overview {
  generatedAt: string;
  healthScore: null | {
    score: number;
    grade: { grade: string; label: string };
    previousScore: number | null;
    crawlId: number;
    status: string;
    mode: string;
    finishedAt: string;
    pagesCrawled: number;
    issuesCount: number;
    categories: Array<{ category: string; label: string; weight: number; penaltyPct: number; points: number; issues: number }> | null;
    wafBlocked: boolean;
    source: string;
  };
  issues: { openBySeverity: Record<string, number>; open: number; top: Array<{ id: number; issue_type: string; severity: string; title: string; url: string | null; status: string }> };
  searchConsole: { available: true; source: string; period: { start: string; end: string }; clicks: number; impressions: number; ctr: number; position: number; deltas: { clicks: number | null; impressions: number | null; position: number } | null } | { available: false; reason: string };
  analytics: { available: true; source: string; sessions: number; users: number; engagedSessions: number; keyEvents: number; keyEventLabel: string; deltas: { sessions: number | null; keyEvents: number | null } | null } | { available: false; reason: string };
  keywords: { total: number; tracked: number; ranked: number; top3: number; top10: number; top20: number; improving: number; declining: number; averagePosition: number | null; rankingsAvailable: boolean; top: Array<Record<string, unknown>> };
  backlinks: { available: true; source: string; total: number; referringDomains: number; new: number; lost: number; growth: number | null; checkDate: string } | { available: false; reason: string };
  competitors: Array<{ id: number; domain: string; name: string; type: string; metrics: Record<string, unknown>; metrics_source: string | null; last_analyzed_at: string | null }>;
  tasks: { total: number; done: number; open: number; overdue: number; pendingApproval: number; byStatus: Record<string, number> };
  recommendations: Recommendation[];
  automation: { nextJobs: Array<{ job_key: string; name: string; next_run_at: string; last_status: string | null }>; recentRuns: Array<{ id: number; job_key: string; status: string; started_at: string; duration_ms: number | null; error: string | null }> };
  contentCalendar: Array<{ id: number; publish_date: string; title: string; target_keyword: string | null; review_status: string; assignee_team: string | null }>;
  performance: Array<{ url: string; strategy: string; checked_at: string; performance_score: number | null; lcp_ms: number | null; cls: number | null }>;
  aiVisibility: { checks: number; mentioned?: number; cited?: number; lastCheckedAt?: string; note?: string };
  dataSources: DataSourceState[];
}

export default function OverviewPage() {
  const { project } = useSession();
  const q = useProjectQuery<Overview>("/overview");

  if (q.isLoading) return <LoadingBlock rows={8} />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const hs = d.healthScore;
  const gsc = d.searchConsole;
  const ga = d.analytics;
  const bl = d.backlinks;
  const scoreDelta = hs && hs.previousScore !== null ? Math.round((hs.score - Number(hs.previousScore)) * 10) / 10 : null;

  return (
    <div>
      <PageHeader
        title="Executive Overview"
        description={
          <>
            SEO health and growth for <span className="font-medium text-foreground">{project.domain}</span>. Every figure is labelled with its source; anything not yet connected is shown as unavailable, never estimated.
          </>
        }
        actions={
          <>
            <Freshness at={d.generatedAt} label="Generated" />
            <Button asChild size="sm" variant="outline">
              <Link href="/reports">
                <BarChart3 /> Reports
              </Link>
            </Button>
            <Button asChild size="sm">
              <Link href="/assistant">
                <Bot /> Ask the assistant
              </Link>
            </Button>
          </>
        }
      />

      {hs?.wafBlocked || hs?.mode === "baseline" ? (
        <div className="mb-5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          <strong>Crawler access:</strong> the live site&apos;s Cloudflare protection challenges automated requests, so the current score comes from a{" "}
          {hs?.mode === "baseline" ? "manual baseline inspection of 18 key pages" : "partially blocked crawl"}. Ask the website administrator to add a Cloudflare WAF skip rule for the crawler user agent, then run a full crawl from{" "}
          <Link href="/technical-audit" className="font-medium underline">
            Technical SEO Audit
          </Link>
          .
        </div>
      ) : null}

      {/* ---------------------------------------------------------- Health + KPIs */}
      <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
        <Card className="flex flex-col">
          <CardHeader className="flex-row items-start justify-between">
            <div>
              <CardTitle>SEO health score</CardTitle>
              <CardDescription>{hs ? `${hs.pagesCrawled} pages · ${fmtDate(hs.finishedAt)}` : "No audit yet"}</CardDescription>
            </div>
            {hs ? <SourceBadge source={hs.source} /> : null}
          </CardHeader>
          <CardContent className="flex flex-1 flex-col items-center gap-4">
            <ScoreGauge score={hs?.score ?? null} sub={hs ? `Grade ${hs.grade.grade} · ${hs.grade.label}` : undefined} />
            {scoreDelta !== null ? (
              <p className="text-xs text-muted-foreground">
                {scoreDelta >= 0 ? "+" : ""}
                {scoreDelta} vs previous audit
              </p>
            ) : null}
            {hs?.categories ? (
              <div className="w-full space-y-2">
                {hs.categories.map((c) => {
                  const pct = c.weight ? (c.points / c.weight) * 100 : 0;
                  return (
                    <div key={c.category} className="text-xs" title={`${c.points} of ${c.weight} points · ${c.issues} issue types`}>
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
              </div>
            ) : null}
            <Button asChild variant="ghost" size="sm" className="mt-auto">
              <Link href="/technical-audit">
                Open technical audit <ArrowRight />
              </Link>
            </Button>
          </CardContent>
        </Card>

        <div className="grid auto-rows-fr grid-cols-2 gap-4 md:grid-cols-3 2xl:grid-cols-4">
          <StatCard label="Critical issues" icon={AlertOctagon} value={fmtNum(d.issues.openBySeverity.critical)} sub={`${d.issues.open} open issues in total`} href="/technical-audit" source={hs?.source} />
          <StatCard
            label="Organic clicks (28d)"
            icon={MousePointerClick}
            value={gsc.available ? fmtNum(gsc.clicks, { compact: true }) : null}
            delta={gsc.available ? gsc.deltas?.clicks : null}
            unavailable={gsc.available ? null : "Search Console connection pending"}
            source={gsc.available ? gsc.source : "none"}
            href="/search-console"
          />
          <StatCard
            label="Impressions (28d)"
            icon={Search}
            value={gsc.available ? fmtNum(gsc.impressions, { compact: true }) : null}
            delta={gsc.available ? gsc.deltas?.impressions : null}
            unavailable={gsc.available ? null : "Search Console connection pending"}
            source={gsc.available ? gsc.source : "none"}
            href="/search-console"
          />
          <StatCard
            label="Organic sessions (28d)"
            icon={Activity}
            value={ga.available ? fmtNum(ga.sessions, { compact: true }) : null}
            delta={ga.available ? ga.deltas?.sessions : null}
            unavailable={ga.available ? null : "GA4 connection pending"}
            source={ga.available ? ga.source : "none"}
            href="/analytics"
          />
          <StatCard
            label="Merchant lead conversions"
            icon={Target}
            value={ga.available ? fmtNum(ga.keyEvents) : null}
            delta={ga.available ? ga.deltas?.keyEvents : null}
            sub={ga.available ? ga.keyEventLabel : undefined}
            unavailable={ga.available ? null : "Needs GA4 + key-event mapping"}
            source={ga.available ? ga.source : "none"}
            href="/analytics"
          />
          <StatCard
            label="Average position"
            icon={TrendingUp}
            value={d.keywords.averagePosition !== null ? fmtNum(d.keywords.averagePosition, { digits: 1 }) : gsc.available ? fmtNum(gsc.position, { digits: 1 }) : null}
            delta={gsc.available && d.keywords.averagePosition === null ? gsc.deltas?.position : null}
            deltaSuffix=""
            inverseDelta
            sub={d.keywords.averagePosition !== null ? "Tracked keywords" : "Search Console average"}
            unavailable={d.keywords.averagePosition === null && !gsc.available ? "No ranking source connected" : null}
            href="/rank-tracker"
          />
          <StatCard label="Tracked keywords" icon={Search} value={fmtNum(d.keywords.tracked)} sub={`${d.keywords.total} in research list`} href="/keywords" />
          <StatCard
            label="Keywords in top 10"
            icon={TrendingUp}
            value={d.keywords.rankingsAvailable ? fmtNum(d.keywords.top10) : null}
            sub={d.keywords.rankingsAvailable ? `${d.keywords.top3} in top 3 · ${d.keywords.improving}↑ ${d.keywords.declining}↓` : undefined}
            unavailable={d.keywords.rankingsAvailable ? null : "Rankings pending (GSC or DataForSEO)"}
            href="/rank-tracker"
          />
          <StatCard
            label="Referring domains"
            icon={Link2}
            value={bl.available ? fmtNum(bl.referringDomains) : null}
            delta={bl.available ? bl.growth : null}
            deltaSuffix=""
            sub={bl.available ? `${fmtNum(bl.new)} new · ${fmtNum(bl.lost)} lost` : undefined}
            unavailable={bl.available ? null : "DataForSEO connection pending"}
            source={bl.available ? bl.source : "none"}
            href="/backlinks"
          />
          <StatCard label="Pending tasks" icon={ListChecks} value={fmtNum(d.tasks.open)} sub={`${d.tasks.overdue} overdue · ${d.tasks.pendingApproval} awaiting approval`} href="/tasks" />
          <StatCard label="AI recommendations" icon={Sparkles} value={fmtNum(d.recommendations.length)} sub="Open, highest priority first" href="/tasks?tab=recommendations" />
          <StatCard
            label="AI answer visibility"
            icon={Bot}
            value={d.aiVisibility.checks ? `${d.aiVisibility.mentioned}/${d.aiVisibility.checks}` : null}
            sub={d.aiVisibility.checks ? "Sampled answers mentioning the brand" : undefined}
            unavailable={d.aiVisibility.checks ? null : "No sampled checks yet"}
            source={d.aiVisibility.checks ? "sampled" : undefined}
            href="/ai-visibility"
          />
        </div>
      </div>

      {/* ---------------------------------------------------------- Issues + recommendations */}
      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>Open technical issues</CardTitle>
              <CardDescription>Highest severity first</CardDescription>
            </div>
            <Button asChild size="sm" variant="ghost">
              <Link href="/technical-audit">
                View all <ArrowRight />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            <SegmentBar
              className="mb-4"
              segments={(["critical", "high", "medium", "low"] as const).map((s) => ({ label: titleCase(s), value: d.issues.openBySeverity[s] ?? 0, color: SEVERITY_COLOR[s] }))}
            />
            <div className="divide-y">
              {d.issues.top.map((i) => (
                <Link key={i.id} href={`/technical-audit?issue=${i.id}`} className="flex items-start gap-3 py-2.5 hover:bg-muted/30">
                  <SeverityBadge severity={i.severity} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm">{i.title}</div>
                    <div className="truncate text-xs text-muted-foreground">{shortUrl(i.url) || "Site-wide"}</div>
                  </div>
                </Link>
              ))}
              {d.issues.top.length === 0 ? <p className="py-4 text-center text-xs text-muted-foreground">No open issues.</p> : null}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>Priority recommendations</CardTitle>
              <CardDescription>Generated from verified audit and integration data</CardDescription>
            </div>
            <Button asChild size="sm" variant="ghost">
              <Link href="/tasks?tab=recommendations">
                View all <ArrowRight />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="divide-y">
            {d.recommendations.map((r) => (
              <div key={r.id} className="py-2.5">
                <div className="flex items-start gap-2">
                  <SeverityBadge severity={r.priority} />
                  <span className="text-sm font-medium leading-snug">{r.title}</span>
                </div>
                {r.detail ? <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{r.detail}</p> : null}
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{titleCase(r.module)}</Badge>
                  <SourceBadge source={r.confidence === "verified" ? "verified" : r.confidence} />
                  {r.expected_impact ? <span className="text-[11px] text-muted-foreground">Impact: {r.expected_impact}</span> : null}
                </div>
              </div>
            ))}
            {d.recommendations.length === 0 ? <p className="py-4 text-center text-xs text-muted-foreground">No open recommendations.</p> : null}
          </CardContent>
        </Card>
      </div>

      {/* ---------------------------------------------------------- Keywords + competitors */}
      <div className="mt-6 grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>Top ranking keywords</CardTitle>
              <CardDescription>Best current positions among tracked keywords</CardDescription>
            </div>
            <Button asChild size="sm" variant="ghost">
              <Link href="/rank-tracker">
                Rank tracker <ArrowRight />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {d.keywords.top.length ? (
              <Table>
                <THead>
                  <TR>
                    <TH>Keyword</TH>
                    <TH className="text-right">Position</TH>
                    <TH className="text-right">Change</TH>
                    <TH>Product</TH>
                  </TR>
                </THead>
                <TBody>
                  {d.keywords.top.map((k) => {
                    const cur = Number(k.current_position);
                    const prev = k.previous_position === null ? null : Number(k.previous_position);
                    const ch = prev === null ? null : Math.round((prev - cur) * 10) / 10;
                    return (
                      <TR key={String(k.id)}>
                        <TD className="max-w-[220px] truncate">{String(k.keyword)}</TD>
                        <TD className="text-right tabular">{fmtNum(cur, { digits: 1 })}</TD>
                        <TD className="text-right tabular" style={{ color: ch === null || ch === 0 ? undefined : ch > 0 ? "var(--delta-up)" : "var(--delta-down)" }}>
                          {ch === null ? "—" : `${ch > 0 ? "+" : ""}${ch}`}
                        </TD>
                        <TD className="text-xs text-muted-foreground">{String(k.product ?? "—")}</TD>
                      </TR>
                    );
                  })}
                </TBody>
              </Table>
            ) : (
              <p className="rounded-md border border-dashed px-4 py-8 text-center text-xs text-muted-foreground">
                Ranking positions will appear after Search Console is connected or a DataForSEO rank check runs. {d.keywords.total} seed keywords are ready in Keyword Research.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>Competitor comparison</CardTitle>
              <CardDescription>Organic metrics from DataForSEO when connected</CardDescription>
            </div>
            <Button asChild size="sm" variant="ghost">
              <Link href="/competitors">
                Competitors <ArrowRight />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {d.competitors.some((c) => c.metrics_source) ? (
              <BarList
                items={d.competitors
                  .filter((c) => typeof c.metrics.organicKeywords === "number" || typeof c.metrics.organic_keywords === "number")
                  .map((c, i) => ({ key: c.id, label: c.name, value: Number(c.metrics.organicKeywords ?? c.metrics.organic_keywords ?? 0), hint: "keywords", color: `var(--series-${(i % 8) + 1})` }))}
              />
            ) : (
              <div className="divide-y">
                {d.competitors.map((c) => (
                  <div key={c.id} className="flex items-center justify-between py-2 text-sm">
                    <span>
                      {c.name} <span className="text-xs text-muted-foreground">{c.domain}</span>
                    </span>
                    <span className="flex items-center gap-2">
                      <Badge variant="outline">{titleCase(c.type)}</Badge>
                      <SourceBadge source="unavailable" />
                    </span>
                  </div>
                ))}
                <p className="pt-3 text-[11px] text-muted-foreground">Competitor metrics are not estimated. Connect DataForSEO to fetch organic visibility data.</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* ---------------------------------------------------------- Operations */}
      <SectionTitle>Operations</SectionTitle>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Workflow className="h-4 w-4 text-muted-foreground" /> Next scheduled jobs
            </CardTitle>
            <CardDescription>Asia/Karachi time</CardDescription>
          </CardHeader>
          <CardContent className="divide-y">
            {d.automation.nextJobs.map((j) => (
              <div key={j.job_key} className="flex items-center justify-between gap-3 py-2 text-xs">
                <span className="truncate">{j.name}</span>
                <span className="shrink-0 text-muted-foreground" title={fmtDateTime(j.next_run_at)}>
                  {fmtRelative(j.next_run_at)}
                </span>
              </div>
            ))}
            <div className="pt-3">
              <Button asChild size="sm" variant="ghost" className="w-full">
                <Link href="/automation">Automation Center</Link>
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-muted-foreground" /> Upcoming content
            </CardTitle>
            <CardDescription>From the 90-day calendar</CardDescription>
          </CardHeader>
          <CardContent className="divide-y">
            {d.contentCalendar.length ? (
              d.contentCalendar.map((c) => (
                <div key={c.id} className="py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{c.title}</span>
                    <StatusBadge status={c.review_status} />
                  </div>
                  <div className="text-muted-foreground">
                    {fmtDate(c.publish_date)} · {c.target_keyword ?? "no keyword"}
                  </div>
                </div>
              ))
            ) : (
              <p className="py-4 text-center text-xs text-muted-foreground">No content scheduled yet. Generate a 90-day plan in the Content Calendar.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ClipboardCheck className="h-4 w-4 text-muted-foreground" /> Data sources
            </CardTitle>
            <CardDescription>What each module is reading from</CardDescription>
          </CardHeader>
          <CardContent className="divide-y">
            {d.dataSources.map((s) => (
              <div key={s.module} className="flex items-center justify-between py-1.5 text-xs">
                <span>{titleCase(s.module)}</span>
                <span className="flex items-center gap-2">
                  {s.lastSyncAt ? <span className="text-muted-foreground">{fmtRelative(s.lastSyncAt)}</span> : null}
                  <SourceBadge source={s.source} />
                </span>
              </div>
            ))}
            {d.performance.length ? (
              <div className="flex items-center justify-between pt-2 text-xs">
                <span className="flex items-center gap-1.5">
                  <Gauge className="h-3.5 w-3.5" /> Home page performance (lab)
                </span>
                <span className="tabular">{d.performance.map((p) => `${p.strategy}: ${p.performance_score ?? "—"}`).join(" · ")}</span>
              </div>
            ) : null}
            {"available" in gsc && gsc.available ? (
              <div className="pt-2 text-[11px] text-muted-foreground">
                Search Console CTR {fmtPct(gsc.ctr)} · period {gsc.period.start} → {gsc.period.end}
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
