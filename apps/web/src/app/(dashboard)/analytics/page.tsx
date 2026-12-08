"use client";

import { BarChart3, Download, Pencil, Plus, Radio, Search, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { BarList, TimeSeriesChart } from "@/components/charts";
import { EmptyState, ErrorState, LoadingBlock, NotConnected, PageHeader, Pagination, QueryState, SourceBadge, StatCard } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, TH, THead, TR } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { downloadUrl } from "@/lib/api";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { fmtNum, fmtPct, qs, titleCase } from "@/lib/utils";
import { FreshnessLine, isUnavailable, PeriodLabel, RANGE_OPTIONS_GA4, RangeSelect, SyncButton, type ModuleStatus, type Period, type Unavailable } from "../search-console/shared";

// ====================================================================== types
interface Totals {
  sessions: number;
  activeUsers: number;
  newUsers: number;
  engagedSessions: number;
  engagementRate: number | null;
  avgEngagementTime: number | null;
  keyEvents: number;
  merchantLeads: number;
  days: number;
}
interface SummaryResp {
  available: true;
  reason: string | null;
  period: Period;
  previousPeriod: Period;
  current: Totals | null;
  previous: Totals | null;
  deltas: { sessions: number | null; activeUsers: number | null; engagedSessions: number | null; engagementRatePts: number | null; keyEvents: number | null; merchantLeads: number | null } | null;
  merchantLeads: { total: number; byEvent: Array<{ event: string; label: string; count: number }>; mappedEvents: string[]; definition: string };
  scope: string;
}
interface Point {
  date: string;
  sessions: number;
  activeUsers: number;
  engagementRate: number | null;
  keyEvents: number;
  merchantLeads: number | null;
}
interface Item {
  key: string;
  sessions: number;
  activeUsers: number;
  engagedSessions: number;
  engagementRate: number | null;
  avgEngagementTime: number | null;
  keyEvents: number;
  keyEventRate: number | null;
  previous: { sessions: number; keyEvents: number } | null;
  sessionsChangePct: number | null;
  share?: number | null;
}
interface ListResp {
  available: true;
  scope: string;
  items: Item[];
  total: number;
  page: number;
  pageSize: number;
  period: Period;
  coverageNote: string | null;
}
interface Mapping {
  id: number;
  eventName: string;
  businessObjective: string;
  label: string;
  isPrimary: boolean;
}
interface EventsResp {
  available: boolean;
  reason?: string;
  period?: Period;
  items?: Array<{ event: string; eventCount: number; keyEvents: number; previousEventCount: number | null; mapping: Mapping | null; isKeyEvent: boolean }>;
  mappedButNotSeen?: Mapping[];
  mappings: Mapping[];
}

const OBJECTIVES = ["merchant_lead", "engagement", "developer_interest", "support", "other"];
const secs = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v < 60 ? `${Math.round(v)}s` : `${Math.floor(v / 60)}m ${Math.round(v % 60)}s`);

function Change({ value, suffix = "%" }: { value: number | null | undefined; suffix?: string }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground">—</span>;
  return <span style={{ color: value === 0 ? undefined : value > 0 ? "var(--delta-up)" : "var(--delta-down)" }}>{`${value > 0 ? "+" : ""}${value}${suffix}`}</span>;
}

// ====================================================================== KPIs + trend
function Kpis({ days }: { days: number }) {
  const q = useProjectQuery<SummaryResp | Unavailable>(`/ga4/summary${qs({ days })}`);
  const labels = ["Organic sessions", "Users", "Engagement rate", "Key events", "Merchant leads"];
  if (q.isLoading || q.error || !q.data || isUnavailable(q.data) || !q.data.current) {
    const reason = q.error ? "Could not load the summary." : q.data && isUnavailable(q.data) ? q.data.reason : q.data && !isUnavailable(q.data) ? q.data.reason ?? "No data for this period." : null;
    return (
      <div className="grid gap-4 md:grid-cols-5">
        {labels.map((l) => (
          <StatCard key={l} label={l} value="—" loading={q.isLoading} unavailable={reason} source={q.isLoading ? null : "unavailable"} />
        ))}
      </div>
    );
  }
  const { current: c, deltas: d } = q.data;
  const hasPrev = !!q.data.previous;
  const sub = hasPrev ? "vs previous period" : "No previous period stored";
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <PeriodLabel period={q.data.period} previous={hasPrev ? q.data.previousPeriod : null} />
        <span className="text-[11px] text-muted-foreground">· {q.data.scope}</span>
      </div>
      <div className="grid gap-4 md:grid-cols-5">
        <StatCard label="Organic sessions" value={fmtNum(c.sessions)} delta={d?.sessions} sub={sub} source="ga4" />
        <StatCard label="Users" value={fmtNum(c.activeUsers)} delta={d?.activeUsers} sub="Sum of daily active users" source="ga4" />
        <StatCard label="Engagement rate" value={fmtPct(c.engagementRate, 1)} delta={d?.engagementRatePts} deltaSuffix=" pts" sub={`Avg. engagement ${secs(c.avgEngagementTime)}`} source="ga4" />
        <StatCard label="Key events" value={fmtNum(c.keyEvents)} delta={d?.keyEvents} sub="Organic sessions" source="ga4" />
        <StatCard
          label="Merchant leads"
          value={q.data.merchantLeads.mappedEvents.length ? fmtNum(c.merchantLeads) : "—"}
          unavailable={q.data.merchantLeads.mappedEvents.length ? null : "No primary merchant_lead event is mapped. Add one in Key-event mapping."}
          delta={d?.merchantLeads}
          sub={q.data.merchantLeads.mappedEvents.join(", ")}
          source="ga4"
        />
      </div>
    </div>
  );
}

function TrendCard({ days }: { days: number }) {
  const q = useProjectQuery<{ available: true; points: Point[] } | Unavailable>(`/ga4/timeseries${qs({ days })}`);
  return (
    <Card className="mt-4">
      <CardHeader className="flex-row items-start justify-between gap-2">
        <div>
          <CardTitle>Organic traffic over time</CardTitle>
          <CardDescription>Daily Organic Search sessions from GA4. Each metric has its own chart and axis.</CardDescription>
        </div>
        <SourceBadge source="ga4" />
      </CardHeader>
      <CardContent>
        <QueryState query={q} rows={6}>
          {(data) =>
            isUnavailable(data) || data.points.length === 0 ? (
              <EmptyState title="No daily data stored" description={isUnavailable(data) ? data.reason : "No rows in this period."} />
            ) : (
              <Tabs defaultValue="sessions">
                <TabsList>
                  <TabsTrigger value="sessions">Sessions</TabsTrigger>
                  <TabsTrigger value="keyEvents">Key events</TabsTrigger>
                  <TabsTrigger value="leads">Merchant leads</TabsTrigger>
                </TabsList>
                <TabsContent value="sessions">
                  <TimeSeriesChart data={data.points as unknown as Array<Record<string, unknown>>} series={[{ key: "sessions", label: "Organic sessions", slot: 0 }]} />
                </TabsContent>
                <TabsContent value="keyEvents">
                  <TimeSeriesChart data={data.points as unknown as Array<Record<string, unknown>>} series={[{ key: "keyEvents", label: "Key events", slot: 1 }]} />
                </TabsContent>
                <TabsContent value="leads">
                  {data.points.some((p) => p.merchantLeads !== null) ? (
                    <TimeSeriesChart data={data.points as unknown as Array<Record<string, unknown>>} series={[{ key: "merchantLeads", label: "Merchant leads", slot: 2 }]} />
                  ) : (
                    <EmptyState title="No merchant lead event mapped" description="Mark an event as primary for the merchant_lead objective in Key-event mapping." />
                  )}
                </TabsContent>
              </Tabs>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== breakdown tables
function BreakdownTable({ path, dimLabel, days, exportPath, searchable = true }: { path: string; dimLabel: string; days: number; exportPath?: string; searchable?: boolean }) {
  const { p } = useSession();
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [sort, setSort] = useState("-sessions");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => setTerm(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(1), [term, sort, days]);
  const q = useProjectQuery<ListResp | Unavailable>(`${path}${qs({ days, q: term, sort, page, pageSize: 50 })}`);
  const withShare = path !== "/ga4/landing-pages";
  return (
    <Card>
      <CardHeader className="gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {searchable ? (
            <div className="relative min-w-[200px] flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="pl-8" placeholder={`Filter ${dimLabel.toLowerCase()}…`} value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
          ) : null}
          <Select className="w-48" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
            <option value="-sessions">Most sessions</option>
            <option value="-keyEvents">Most key events</option>
            <option value="-engagementRate">Highest engagement</option>
            <option value="engagementRate">Lowest engagement</option>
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
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            isUnavailable(data) ? (
              <EmptyState title="No data" description={data.reason} />
            ) : data.items.length === 0 ? (
              <EmptyState title={`No ${dimLabel.toLowerCase()} rows for this period`} description={data.coverageNote ?? undefined} />
            ) : (
              <>
                {withShare ? (
                  <BarList className="mb-5" items={data.items.slice(0, 8).map((i) => ({ key: i.key, label: titleCase(i.key), value: i.sessions, hint: i.share !== null && i.share !== undefined ? fmtPct(i.share, 1) : undefined }))} />
                ) : null}
                <Table>
                  <THead>
                    <TR>
                      <TH>{dimLabel}</TH>
                      <TH className="text-right">Sessions</TH>
                      <TH className="text-right">Δ sessions</TH>
                      {withShare ? <TH className="text-right">Share</TH> : null}
                      <TH className="text-right">Engagement</TH>
                      <TH className="text-right">Avg. time</TH>
                      <TH className="text-right">Key events</TH>
                      <TH className="text-right">Key event rate</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {data.items.map((i) => (
                      <TR key={i.key}>
                        <TD className="max-w-[360px] truncate text-xs" title={i.key}>
                          {i.key || "(not set)"}
                        </TD>
                        <TD className="text-right tabular text-xs font-medium">{fmtNum(i.sessions)}</TD>
                        <TD className="text-right tabular text-xs">
                          <Change value={i.sessionsChangePct} />
                        </TD>
                        {withShare ? <TD className="text-right tabular text-xs">{fmtPct(i.share ?? null, 1)}</TD> : null}
                        <TD className="text-right tabular text-xs">{fmtPct(i.engagementRate, 1)}</TD>
                        <TD className="text-right tabular text-xs">{secs(i.avgEngagementTime)}</TD>
                        <TD className="text-right tabular text-xs">{fmtNum(i.keyEvents)}</TD>
                        <TD className="text-right tabular text-xs">{fmtPct(i.keyEventRate, 2)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
                <p className="text-[11px] text-muted-foreground">
                  Scope: {data.scope}.{data.coverageNote ? ` ${data.coverageNote}` : ""}
                </p>
              </>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== events + mappings
function EventsTab({ days }: { days: number }) {
  const q = useProjectQuery<EventsResp>(`/ga4/events${qs({ days })}`);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Events from organic sessions</CardTitle>
        <CardDescription>Event counts with their business mapping. Events flagged as key events in GA4 are marked.</CardDescription>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(data) =>
            !data.available ? (
              <EmptyState title="No event data" description={data.reason} />
            ) : (
              <>
                <Table>
                  <THead>
                    <TR>
                      <TH>Event</TH>
                      <TH>Mapping</TH>
                      <TH className="text-right">Count</TH>
                      <TH className="text-right">Previous</TH>
                      <TH className="text-right">Key events</TH>
                    </TR>
                  </THead>
                  <TBody>
                    {(data.items ?? []).map((e) => (
                      <TR key={e.event}>
                        <TD className="text-xs font-medium">
                          {e.event} {e.isKeyEvent ? <Badge variant="success" className="ml-1">Key event</Badge> : null}
                        </TD>
                        <TD className="text-xs">
                          {e.mapping ? (
                            <span className="inline-flex flex-wrap items-center gap-1">
                              {e.mapping.label}
                              <Badge variant="outline">{titleCase(e.mapping.businessObjective)}</Badge>
                              {e.mapping.isPrimary ? <Badge variant="info">Primary</Badge> : null}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">Unmapped</span>
                          )}
                        </TD>
                        <TD className="text-right tabular text-xs">{fmtNum(e.eventCount)}</TD>
                        <TD className="text-right tabular text-xs text-muted-foreground">{fmtNum(e.previousEventCount)}</TD>
                        <TD className="text-right tabular text-xs">{fmtNum(e.keyEvents)}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                {data.mappedButNotSeen?.length ? (
                  <div className="mt-4 rounded-md border border-dashed p-3 text-xs">
                    <div className="mb-1 font-medium">Mapped events with no occurrences in this period</div>
                    <div className="flex flex-wrap gap-1">
                      {data.mappedButNotSeen.map((m) => (
                        <Badge key={m.id} variant={m.isPrimary ? "warning" : "muted"}>
                          {m.eventName}
                          {m.isPrimary ? " (primary)" : ""}
                        </Badge>
                      ))}
                    </div>
                    <p className="mt-1 text-muted-foreground">Check that the site sends these event names, or update the mapping.</p>
                  </div>
                ) : null}
              </>
            )
          }
        </QueryState>
      </CardContent>
    </Card>
  );
}

function MappingDialog({ mapping, open, onOpenChange }: { mapping: Mapping | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [eventName, setEventName] = useState("");
  const [label, setLabel] = useState("");
  const [objective, setObjective] = useState("merchant_lead");
  const [primary, setPrimary] = useState(false);
  useEffect(() => {
    if (!open) return;
    setEventName(mapping?.eventName ?? "");
    setLabel(mapping?.label ?? "");
    setObjective(mapping?.businessObjective ?? "merchant_lead");
    setPrimary(mapping?.isPrimary ?? false);
  }, [open, mapping]);
  const close = () => onOpenChange(false);
  const create = useProjectMutation<Record<string, unknown>>("post", "/ga4/event-mappings", { success: "Mapping added", onSuccess: close });
  const save = useProjectMutation<Record<string, unknown>>("patch", `/ga4/event-mappings/${mapping?.id ?? 0}`, { success: "Mapping updated", onSuccess: close });
  const valid = /^[A-Za-z][A-Za-z0-9_]*$/.test(eventName) && label.trim().length > 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{mapping ? "Edit key-event mapping" : "Add key-event mapping"}</DialogTitle>
          <DialogDescription>Maps a GA4 event name to a business objective. Merchant leads are counted from events marked primary for the merchant_lead objective.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Field label="GA4 event name">
            <Input value={eventName} disabled={!!mapping} placeholder="generate_lead" onChange={(e) => setEventName(e.target.value.trim())} />
          </Field>
          <Field label="Label">
            <Input value={label} placeholder="Merchant lead (sign-up form submitted)" onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <Field label="Business objective">
            <Select value={objective} onChange={(e) => setObjective(e.target.value)}>
              {OBJECTIVES.map((o) => (
                <option key={o} value={o}>
                  {titleCase(o)}
                </option>
              ))}
            </Select>
          </Field>
          <label className="flex items-center gap-3 text-sm">
            <Switch checked={primary} onCheckedChange={setPrimary} />
            Primary conversion for this objective
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={!valid}
            loading={create.isPending || save.isPending}
            onClick={() => (mapping ? save.mutate({ label, businessObjective: objective, isPrimary: primary }) : create.mutate({ eventName, label, businessObjective: objective, isPrimary: primary }))}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MappingsTab({ configured }: { configured: boolean }) {
  const { can } = useSession();
  const q = useProjectQuery<{ items: Mapping[] }>("/ga4/event-mappings");
  const [editing, setEditing] = useState<Mapping | null>(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<Mapping | null>(null);
  const del = useProjectMutation<number>("del", (id) => `/ga4/event-mappings/${id}`, { success: "Mapping deleted", onSuccess: () => setConfirm(null) });
  const [showLive, setShowLive] = useState(false);
  const live = useProjectQuery<{ items: Array<{ eventName: string; mapped: boolean }>; window: string }>(showLive ? "/ga4/property-key-events" : null, { retry: false });
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-2">
          <div>
            <CardTitle>Key-event mapping</CardTitle>
            <CardDescription>How GA4 events map to business objectives in this dashboard.</CardDescription>
          </div>
          {can("write") ? (
            <Button size="sm" onClick={() => { setEditing(null); setOpen(true); }}>
              <Plus /> Add mapping
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          <QueryState query={q}>
            {(data) =>
              data.items.length === 0 ? (
                <EmptyState title="No mappings" description="Add the event your merchant sign-up or contact form sends to GA4." />
              ) : (
                <Table>
                  <THead>
                    <TR>
                      <TH>Event</TH>
                      <TH>Label</TH>
                      <TH>Objective</TH>
                      <TH>Primary</TH>
                      <TH className="w-24" />
                    </TR>
                  </THead>
                  <TBody>
                    {data.items.map((m) => (
                      <TR key={m.id}>
                        <TD className="text-xs font-medium">{m.eventName}</TD>
                        <TD className="max-w-[260px] truncate text-xs">{m.label}</TD>
                        <TD className="text-xs">{titleCase(m.businessObjective)}</TD>
                        <TD>{m.isPrimary ? <Badge variant="info">Primary</Badge> : <span className="text-xs text-muted-foreground">—</span>}</TD>
                        <TD className="text-right">
                          {can("write") ? (
                            <Button size="icon-sm" variant="ghost" aria-label={`Edit ${m.eventName}`} onClick={() => { setEditing(m); setOpen(true); }}>
                              <Pencil />
                            </Button>
                          ) : null}
                          {can("manage") ? (
                            <Button size="icon-sm" variant="ghost" aria-label={`Delete ${m.eventName}`} onClick={() => setConfirm(m)}>
                              <Trash2 />
                            </Button>
                          ) : null}
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              )
            }
          </QueryState>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-primary" /> Key events in the property
          </CardTitle>
          <CardDescription>Live read from the GA4 property: events that produced key events in the last 90 days.</CardDescription>
        </CardHeader>
        <CardContent>
          {!showLive ? (
            <Button size="sm" variant="outline" disabled={!configured} onClick={() => setShowLive(true)} title={!configured ? "Connect GA4 first" : undefined}>
              Load from GA4
            </Button>
          ) : live.isLoading ? (
            <LoadingBlock rows={3} />
          ) : live.error ? (
            <ErrorState error={live.error} onRetry={() => void live.refetch()} />
          ) : live.data && live.data.items.length === 0 ? (
            <p className="text-xs text-muted-foreground">No key events recorded in the property in the last 90 days.</p>
          ) : (
            <div className="space-y-1.5">
              {live.data?.items.map((e) => (
                <div key={e.eventName} className="flex items-center justify-between text-xs">
                  <span className="font-medium">{e.eventName}</span>
                  {e.mapped ? <Badge variant="success">Mapped</Badge> : <Badge variant="muted">Not mapped</Badge>}
                </div>
              ))}
              <div className="pt-2">
                <SourceBadge source="live" />
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      <MappingDialog mapping={editing} open={open} onOpenChange={setOpen} />
      <Dialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete mapping?</DialogTitle>
            <DialogDescription>
              Removes the mapping for &quot;{confirm?.eventName}&quot;. GA4 data is not changed, but merchant lead totals will no longer include this event.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant="destructive" loading={del.isPending} onClick={() => confirm && del.mutate(confirm.id)}>
              <Trash2 /> Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ====================================================================== page
export default function AnalyticsPage() {
  const [days, setDays] = useState(28);
  const status = useProjectQuery<ModuleStatus>("/ga4/status", {
    refetchInterval: (query) => ((query.state.data as ModuleStatus | undefined)?.sync.running ? 3000 : false),
  });
  const s = status.data;
  const header = (
    <PageHeader
      icon={BarChart3}
      title="Google Analytics 4"
      description="Organic sessions, engagement, key events and merchant leads from the GA4 Data API. Channels are shown for context. Read-only: nothing is changed in GA4."
      actions={
        <>
          {s?.hasData ? <RangeSelect value={days} onChange={setDays} options={RANGE_OPTIONS_GA4} /> : null}
          <SyncButton module="ga4" status={s} />
        </>
      }
    />
  );
  if (status.isLoading || !s) {
    return (
      <div>
        {header}
        {status.isLoading ? <LoadingBlock rows={8} /> : <QueryState query={status}>{() => null}</QueryState>}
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
        <div className="space-y-6">
          {s.configured ? (
            <EmptyState
              icon={BarChart3}
              title={s.sync.running ? "First sync in progress" : "Connected — no data synced yet"}
              description={s.sync.running ? "Pulling up to 13 months of data. This page refreshes automatically." : s.reason ?? "Run a sync to load data. The daily job runs at 09:20 (Asia/Karachi)."}
              action={<SyncButton module="ga4" status={s} />}
            />
          ) : (
            <NotConnected provider="Google Analytics 4" reason={s.reason ?? undefined} />
          )}
          {/* Mappings are configuration and can be prepared before GA4 is connected. */}
          <MappingsTab configured={s.configured} />
        </div>
      ) : (
        <>
          <Kpis days={days} />
          <TrendCard days={days} />
          <Tabs defaultValue="landing" className="mt-6">
            <TabsList className="flex-wrap">
              <TabsTrigger value="landing">Landing pages</TabsTrigger>
              <TabsTrigger value="channels">Channels</TabsTrigger>
              <TabsTrigger value="devices">Devices</TabsTrigger>
              <TabsTrigger value="events">Events</TabsTrigger>
              <TabsTrigger value="mappings">Key-event mapping</TabsTrigger>
            </TabsList>
            <TabsContent value="landing">
              <BreakdownTable path="/ga4/landing-pages" dimLabel="Landing page" days={days} exportPath="/ga4/landing-pages/export.csv" />
            </TabsContent>
            <TabsContent value="channels">
              <BreakdownTable path="/ga4/channels" dimLabel="Channel" days={days} searchable={false} />
            </TabsContent>
            <TabsContent value="devices">
              <BreakdownTable path="/ga4/devices" dimLabel="Device" days={days} searchable={false} />
            </TabsContent>
            <TabsContent value="events">
              <EventsTab days={days} />
            </TabsContent>
            <TabsContent value="mappings">
              <MappingsTab configured={s.configured} />
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
