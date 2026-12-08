"use client";

import { Cloud, FileSpreadsheet, FileText, Mail, Plus, ScrollText, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState, KeyValue, PageHeader, Pagination, QueryState, SeverityBadge, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Select, Table, TBody, TD, TH, THead, TR, type BadgeVariant } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Tooltip } from "@/components/ui/tooltip";
import { useApiQuery, useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { fmtDate, fmtDateTime, fmtNum, titleCase } from "@/lib/utils";

// ====================================================================== types
type DataStatus = "verified" | "estimated" | "unavailable";
type Cell = string | number | null;
interface Metric {
  label: string;
  value: Cell;
  previous?: Cell;
  change?: number | null;
  unit?: string;
  status: DataStatus;
  source: string;
  note?: string;
}
interface Section {
  key: string;
  title: string;
  status: DataStatus;
  source: string;
  period: string | null;
  note: string | null;
  metrics: Metric[];
  tables: Array<{ title: string; columns: string[]; rows: Cell[][]; note?: string }>;
}
interface Snapshot {
  title: string;
  period: { start: string; end: string };
  comparisonPeriod: { start: string; end: string };
  generatedAt: string;
  sections: Section[];
  disclaimers: string[];
}
interface ReportFile {
  name: string;
  size: number;
  downloadUrl: string;
  driveLink?: string | null;
}
interface Report {
  id: number;
  type: string;
  typeLabel: string;
  title: string;
  periodStart: string | null;
  periodEnd: string | null;
  status: string;
  error: string | null;
  generatedBy: string;
  creatorName: string | null;
  createdAt: string;
  files: Partial<Record<"pdf" | "xlsx" | "csv", ReportFile>>;
  dataAvailability: Array<{ section: string; status: DataStatus; source: string; note: string | null }>;
  data?: Snapshot | null;
}
interface ListResp {
  items: Report[];
  total: number;
  page: number;
  pageSize: number;
  distribution: { email: boolean; drive: boolean };
}
interface TypesResp {
  items: Array<{ type: string; title: string; description: string; defaultPeriod: { start: string; end: string } }>;
}
interface Digest {
  date: string;
  items: Array<{ priority: string; kind: string; title: string; detail: string | null; link: string }>;
  openIssues: Record<string, number>;
  overdueTasks: number;
  failedJobs: number;
}

// ====================================================================== helpers
const STATUS_META: Record<DataStatus, { label: string; variant: BadgeVariant; tip: string }> = {
  verified: { label: "Verified", variant: "success", tip: "Measured directly: crawler, Google APIs, PageSpeed or the platform's own records" },
  estimated: { label: "Estimated", variant: "warning", tip: "Third-party estimate or sampled observation" },
  unavailable: { label: "Unavailable", variant: "muted", tip: "Source not connected or not yet run. Never shown as zero." },
};

function DataTag({ status }: { status: DataStatus }) {
  const m = STATUS_META[status] ?? STATUS_META.unavailable;
  return (
    <Tooltip content={m.tip}>
      <span>
        <Badge variant={m.variant}>{m.label}</Badge>
      </span>
    </Tooltip>
  );
}

const fmtCell = (v: Cell | undefined) => (v === null || v === undefined || v === "" ? "—" : typeof v === "number" ? fmtNum(v) : String(v));
const fmtSize = (b: number) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

function DownloadButtons({ r }: { r: Report }) {
  const items: Array<["pdf" | "xlsx" | "csv", string, typeof FileText]> = [
    ["pdf", "PDF", FileText],
    ["xlsx", "XLSX", FileSpreadsheet],
    ["csv", "CSV", FileSpreadsheet],
  ];
  return (
    <div className="flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
      {items.map(([fmt, label, Icon]) => {
        const f = r.files[fmt];
        return f ? (
          <Tooltip key={fmt} content={`${f.name} (${fmtSize(f.size)})`}>
            <Button asChild size="sm" variant="outline">
              <a href={f.downloadUrl} download>
                <Icon /> {label}
              </a>
            </Button>
          </Tooltip>
        ) : null;
      })}
    </div>
  );
}

// ====================================================================== generate dialog
function GenerateDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; onCreated: (r: Report) => void }) {
  const types = useApiQuery<TypesResp>("/reports/types");
  const [type, setType] = useState("executive");
  const [custom, setCustom] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const def = types.data?.items.find((t) => t.type === type);
  useEffect(() => {
    if (def) {
      setStart(def.defaultPeriod.start);
      setEnd(def.defaultPeriod.end);
    }
  }, [def]);
  const gen = useProjectMutation<Record<string, unknown>, Report>("post", "/reports", {
    success: "Report generated",
    onSuccess: (r) => {
      onOpenChange(false);
      onCreated(r);
    },
  });
  const valid = !custom || (start && end && start <= end);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Generate report</DialogTitle>
          <DialogDescription>Creates PDF, Excel and CSV files from the data stored in the platform. Missing data is labelled unavailable, never zero.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Field label="Report type" help={def?.description}>
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              {(types.data?.items ?? []).map((t) => (
                <option key={t.type} value={t.type}>
                  {t.title}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Period">
            <Select value={custom ? "custom" : "default"} onChange={(e) => setCustom(e.target.value === "custom")}>
              <option value="default">Default{def ? ` (${def.defaultPeriod.start} to ${def.defaultPeriod.end})` : ""}</option>
              <option value="custom">Custom dates</option>
            </Select>
          </Field>
          {custom ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Start">
                <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
              </Field>
              <Field label="End">
                <Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
              </Field>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">Comparison is against the previous month for full calendar months, otherwise the equally long preceding period.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => gen.mutate(custom ? { type, periodStart: start, periodEnd: end } : { type })} loading={gen.isPending} disabled={!valid}>
            Generate
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ====================================================================== email dialog
function EmailDialog({ report, onClose, configured }: { report: Report | null; onClose: () => void; configured: boolean }) {
  const [to, setTo] = useState("");
  const send = useProjectMutation<{ to?: string[] }, { sent: boolean; recipients: string[] }>("post", () => `/reports/${report?.id}/email`, {
    success: (r) => (r.sent ? `Emailed to ${r.recipients.join(", ")}` : "Email could not be sent; see notifications"),
    onSuccess: onClose,
  });
  const list = to.split(/[,;\s]+/).filter(Boolean);
  return (
    <Dialog open={report !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Email report</DialogTitle>
          <DialogDescription>{report?.title}</DialogDescription>
        </DialogHeader>
        {configured ? (
          <Field label="Recipients" help="Comma-separated. Leave empty to use the default recipients saved with the SMTP integration.">
            <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@company.com" />
          </Field>
        ) : (
          <EmptyState icon={Mail} title="SMTP email — connection pending" description="Add SMTP settings on the Integrations page to email reports. Files can still be downloaded." />
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          {configured ? (
            <Button onClick={() => send.mutate(list.length ? { to: list } : {})} loading={send.isPending}>
              <Mail /> Send
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ====================================================================== detail sheet
function SectionView({ s }: { s: Section }) {
  return (
    <div className="rounded-lg border">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold">{s.title}</div>
          <div className="text-xs text-muted-foreground">
            {s.source}
            {s.period ? ` · ${s.period}` : ""}
          </div>
        </div>
        <DataTag status={s.status} />
      </div>
      <div className="space-y-4 px-4 py-3">
        {s.note ? <p className="text-xs text-muted-foreground">{s.note}</p> : null}
        {s.metrics.length ? (
          <Table>
            <THead>
              <TR>
                <TH>Metric</TH>
                <TH>Value</TH>
                <TH>Previous</TH>
                <TH>Change</TH>
                <TH>Data</TH>
              </TR>
            </THead>
            <TBody>
              {s.metrics.map((m, i) => (
                <TR key={i}>
                  <TD>
                    <div>{m.label}</div>
                    {m.note ? <div className="text-[11px] text-muted-foreground">{m.note}</div> : null}
                    <div className="text-[11px] text-muted-foreground">{m.source}</div>
                  </TD>
                  <TD className="font-medium tabular">{fmtCell(m.value)}</TD>
                  <TD className="tabular text-muted-foreground">{m.previous === undefined ? "" : fmtCell(m.previous)}</TD>
                  <TD className="tabular text-xs">{m.change === null || m.change === undefined ? "" : `${m.change > 0 ? "+" : ""}${m.change}%`}</TD>
                  <TD>
                    <DataTag status={m.status} />
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        ) : null}
        {s.tables
          .filter((t) => t.rows.length)
          .map((t, i) => (
            <div key={i}>
              <div className="mb-1 text-xs font-semibold">{t.title}</div>
              {t.note ? <p className="mb-1 text-[11px] text-muted-foreground">{t.note}</p> : null}
              <div className="max-h-80 overflow-auto rounded border">
                <Table>
                  <THead>
                    <TR>
                      {t.columns.map((c) => (
                        <TH key={c}>{c}</TH>
                      ))}
                    </TR>
                  </THead>
                  <TBody>
                    {t.rows.slice(0, 100).map((r, j) => (
                      <TR key={j}>
                        {t.columns.map((_, k) => (
                          <TD key={k} className="max-w-[240px] truncate text-xs" title={fmtCell(r[k])}>
                            {fmtCell(r[k])}
                          </TD>
                        ))}
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </div>
              {t.rows.length > 100 ? <p className="mt-1 text-[11px] text-muted-foreground">Showing 100 of {t.rows.length} rows. The Excel file contains all rows.</p> : null}
            </div>
          ))}
      </div>
    </div>
  );
}

function ReportSheet({ id, onClose, distribution, onEmail }: { id: number | null; onClose: () => void; distribution: ListResp["distribution"] | undefined; onEmail: (r: Report) => void }) {
  const { can } = useSession();
  const q = useProjectQuery<Report>(id ? `/reports/${id}` : null);
  const drive = useProjectMutation<Record<string, never>>("post", () => `/reports/${id}/drive`, { success: "Uploaded to Google Drive" });
  const del = useProjectMutation<undefined>("del", () => `/reports/${id}`, { success: "Report deleted", onSuccess: onClose });
  const r = q.data;
  const counts = { verified: 0, estimated: 0, unavailable: 0 } as Record<DataStatus, number>;
  for (const s of r?.data?.sections ?? []) for (const m of s.metrics) counts[m.status] = (counts[m.status] ?? 0) + 1;
  return (
    <Sheet
      open={id !== null}
      onOpenChange={(o) => !o && onClose()}
      width="max-w-4xl"
      title={r?.title ?? "Report"}
      description={r ? `Generated ${fmtDateTime(r.createdAt)} ${r.generatedBy === "schedule" ? "by the scheduler" : `by ${r.creatorName ?? "a user"}`}` : undefined}
      footer={
        r ? (
          <>
            {can("manage") ? (
              <Button variant="ghost" size="sm" onClick={() => confirm("Delete this report and its files?") && del.mutate(undefined)} loading={del.isPending}>
                <Trash2 /> Delete
              </Button>
            ) : null}
            {can("write") ? (
              <>
                <Tooltip content={distribution?.drive ? "Upload PDF and XLSX to the configured Drive folder" : "Google Drive is not connected"}>
                  <span>
                    <Button variant="outline" size="sm" onClick={() => drive.mutate({})} loading={drive.isPending} disabled={!distribution?.drive || r.status !== "ready"}>
                      <Cloud /> {distribution?.drive ? "Upload to Drive" : "Drive not connected"}
                    </Button>
                  </span>
                </Tooltip>
                <Button variant="outline" size="sm" onClick={() => onEmail(r)} disabled={r.status !== "ready"}>
                  <Mail /> {distribution?.email ? "Email" : "Email (not configured)"}
                </Button>
              </>
            ) : null}
            <DownloadButtons r={r} />
          </>
        ) : undefined
      }
    >
      <QueryState query={q}>
        {(r) =>
          r.status !== "ready" ? (
            <EmptyState title={`Report ${r.status}`} description={r.error ?? undefined} />
          ) : (
            <div className="space-y-4">
              <KeyValue
                items={[
                  ["Type", r.typeLabel],
                  ["Period", r.data ? `${r.data.period.start} to ${r.data.period.end}` : "—"],
                  ["Compared with", r.data ? `${r.data.comparisonPeriod.start} to ${r.data.comparisonPeriod.end}` : "—"],
                  [
                    "Metrics",
                    <span key="c" className="flex flex-wrap gap-1.5">
                      <Badge variant="success">{counts.verified} verified</Badge>
                      <Badge variant="warning">{counts.estimated} estimated</Badge>
                      <Badge variant="muted">{counts.unavailable} unavailable</Badge>
                    </span>,
                  ],
                  ["Drive", Object.values(r.files).some((f) => f?.driveLink) ? Object.entries(r.files).filter(([, f]) => f?.driveLink).map(([k, f]) => <a key={k} href={f!.driveLink!} target="_blank" rel="noopener noreferrer" className="mr-2 hover:underline">{k.toUpperCase()}</a>) : "Not uploaded"],
                ]}
              />
              <Card>
                <CardHeader>
                  <CardTitle>Data availability</CardTitle>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TBody>
                      {r.dataAvailability.map((d) => (
                        <TR key={d.section}>
                          <TD className="font-medium">{d.section}</TD>
                          <TD>
                            <DataTag status={d.status} />
                          </TD>
                          <TD className="text-xs text-muted-foreground">{d.source}</TD>
                          <TD className="max-w-[320px] text-xs text-muted-foreground">{d.note}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </CardContent>
              </Card>
              {(r.data?.sections ?? []).map((s) => (
                <SectionView key={s.key} s={s} />
              ))}
              <ul className="list-disc space-y-1 pl-5 text-[11px] text-muted-foreground">
                {(r.data?.disclaimers ?? []).map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            </div>
          )
        }
      </QueryState>
    </Sheet>
  );
}

// ====================================================================== digest
function DigestPreview() {
  const q = useProjectQuery<Digest>("/reports/digest/preview");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Daily action list preview</CardTitle>
        <CardDescription>What the 09:45 digest would contain right now. It is emailed when SMTP is configured, otherwise stored as an in-app notification.</CardDescription>
      </CardHeader>
      <CardContent>
        <QueryState query={q}>
          {(d) => (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2 text-xs">
                <Badge variant="danger">{d.openIssues.critical ?? 0} critical</Badge>
                <Badge variant="serious">{d.openIssues.high ?? 0} high</Badge>
                <Badge variant="warning">{d.openIssues.medium ?? 0} medium</Badge>
                <Badge variant="info">{d.openIssues.low ?? 0} low</Badge>
                <Badge variant="outline">{d.overdueTasks} overdue task(s)</Badge>
                <Badge variant="outline">{d.failedJobs} failed job(s) in 36 h</Badge>
              </div>
              {d.items.length ? (
                <Table>
                  <TBody>
                    {d.items.map((i, n) => (
                      <TR key={n}>
                        <TD className="w-24">
                          <SeverityBadge severity={i.priority} />
                        </TD>
                        <TD className="w-28 text-xs">{titleCase(i.kind)}</TD>
                        <TD>
                          <div className="font-medium">{i.title}</div>
                          {i.detail ? <div className="text-xs text-muted-foreground">{i.detail}</div> : null}
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              ) : (
                <EmptyState title="No urgent actions today" />
              )}
            </div>
          )}
        </QueryState>
      </CardContent>
    </Card>
  );
}

// ====================================================================== page
export default function ReportsPage() {
  const { can } = useSession();
  const [type, setType] = useState("");
  const [page, setPage] = useState(1);
  const [gen, setGen] = useState(false);
  const [detail, setDetail] = useState<number | null>(null);
  const [emailFor, setEmailFor] = useState<Report | null>(null);
  const types = useApiQuery<TypesResp>("/reports/types");
  const list = useProjectQuery<ListResp>(`/reports?page=${page}&pageSize=20${type ? `&type=${type}` : ""}`);
  const dist = list.data?.distribution;

  return (
    <div>
      <PageHeader
        title="Reports"
        icon={ScrollText}
        description="Executive, weekly and specialist reports in PDF, Excel and CSV. Every metric is tagged verified, estimated or unavailable."
        actions={
          can("write") ? (
            <Button size="sm" onClick={() => setGen(true)}>
              <Plus /> Generate report
            </Button>
          ) : null
        }
      />
      {dist ? (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Mail className="h-3.5 w-3.5" /> Email: <StatusBadge status={dist.email ? "configured" : "not_configured"} />
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Cloud className="h-3.5 w-3.5" /> Google Drive: <StatusBadge status={dist.drive ? "configured" : "not_configured"} />
          </span>
          <span>Scheduled: weekly report Mondays 11:30, executive report on the 1st at 09:00 (Asia/Karachi).</span>
        </div>
      ) : null}

      <Tabs defaultValue="reports">
        <TabsList>
          <TabsTrigger value="reports">Reports</TabsTrigger>
          <TabsTrigger value="digest">Daily digest</TabsTrigger>
        </TabsList>
        <TabsContent value="reports">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Generated reports</CardTitle>
              <Select value={type} onChange={(e) => (setType(e.target.value), setPage(1))} className="w-64">
                <option value="">All types</option>
                {(types.data?.items ?? []).map((t) => (
                  <option key={t.type} value={t.type}>
                    {t.title}
                  </option>
                ))}
              </Select>
            </CardHeader>
            <CardContent>
              <QueryState query={list}>
                {(d) => (
                  <>
                    <Table>
                      <THead>
                        <TR>
                          <TH>Report</TH>
                          <TH>Period</TH>
                          <TH>Data</TH>
                          <TH>Created</TH>
                          <TH>Files</TH>
                          <TH />
                        </TR>
                      </THead>
                      <TBody>
                        {d.items.map((r) => {
                          const c = { verified: 0, estimated: 0, unavailable: 0 } as Record<DataStatus, number>;
                          for (const a of r.dataAvailability) c[a.status]++;
                          return (
                            <TR key={r.id} className="cursor-pointer" onClick={() => setDetail(r.id)}>
                              <TD>
                                <div className="font-medium">{r.typeLabel}</div>
                                <div className="text-xs text-muted-foreground">#{r.id}</div>
                              </TD>
                              <TD className="whitespace-nowrap text-xs">
                                {fmtDate(r.periodStart)} to {fmtDate(r.periodEnd)}
                              </TD>
                              <TD>
                                {r.status === "ready" ? (
                                  <div className="flex flex-wrap gap-1">
                                    {c.verified ? <Badge variant="success">{c.verified} verified</Badge> : null}
                                    {c.estimated ? <Badge variant="warning">{c.estimated} estimated</Badge> : null}
                                    {c.unavailable ? <Badge variant="muted">{c.unavailable} unavailable</Badge> : null}
                                  </div>
                                ) : (
                                  <StatusBadge status={r.status} />
                                )}
                              </TD>
                              <TD className="whitespace-nowrap text-xs">
                                {fmtDateTime(r.createdAt)}
                                <div className="text-muted-foreground">{r.generatedBy === "schedule" ? "Scheduler" : r.creatorName ?? "User"}</div>
                              </TD>
                              <TD>
                                <DownloadButtons r={r} />
                              </TD>
                              <TD onClick={(e) => e.stopPropagation()}>
                                {can("write") && r.status === "ready" ? (
                                  <Tooltip content={dist?.email ? "Email this report" : "SMTP not configured"}>
                                    <Button size="icon-sm" variant="ghost" onClick={() => setEmailFor(r)} aria-label="Email report">
                                      <Mail />
                                    </Button>
                                  </Tooltip>
                                ) : null}
                              </TD>
                            </TR>
                          );
                        })}
                      </TBody>
                    </Table>
                    {!d.items.length ? (
                      <EmptyState icon={ScrollText} title="No reports yet" description="Generate a report, or wait for the scheduled weekly and monthly reports." action={can("write") ? <Button size="sm" onClick={() => setGen(true)}>Generate report</Button> : undefined} className="mt-4" />
                    ) : null}
                    <Pagination page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} />
                  </>
                )}
              </QueryState>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="digest">
          <DigestPreview />
        </TabsContent>
      </Tabs>

      <GenerateDialog open={gen} onOpenChange={setGen} onCreated={(r) => setDetail(r.id)} />
      <ReportSheet id={detail} onClose={() => setDetail(null)} distribution={dist} onEmail={setEmailFor} />
      <EmailDialog report={emailFor} onClose={() => setEmailFor(null)} configured={!!dist?.email} />
    </div>
  );
}
