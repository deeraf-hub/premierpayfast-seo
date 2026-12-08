"use client";

import { AlertTriangle, Check, Copy, Package, Pencil, ShieldCheck, Sparkles, Wand2, X } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { EmptyState, KeyValue, PageHeader, QueryState, SourceBadge, StatCard, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, Table, TBody, TD, TH, THead, TR, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Tooltip } from "@/components/ui/tooltip";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { cn, fmtDateTime, fmtNum, shortUrl, titleCase } from "@/lib/utils";

// ====================================================================== types
interface StrategyKeyword {
  keyword: string;
  volume: number | null;
  volumeLabel: string;
  difficulty: number | null;
  intent: string | null;
  opportunityScore: number | null;
  currentPosition: number | null;
}
interface Strategy {
  generatedAt?: string;
  pageUrl?: string;
  positioning?: string;
  keywords?: { primary: StrategyKeyword | null; secondary: StrategyKeyword[]; longTail: StrategyKeyword[] };
  onPage?: {
    metaTitle: string;
    metaTitleLength: number;
    metaDescription: string;
    metaDescriptionLength: number;
    h1: string;
    current: { title: string | null; metaDescription: string | null; h1: string[]; source: string; crawledAt: string | null } | null;
  };
  contentStructure?: Array<{ order: number; heading: string; level: string; guidance: string | null }>;
  faqs?: Array<{ question: string; answerDraft: string; answerSource: string; note: string }>;
  internalLinks?: Array<{ fromUrl: string; fromTitle: string | null; toUrl: string; suggestedAnchor: string; pageVerified: boolean; note: string }>;
  structuredData?: unknown[];
  ctas?: Array<{ label: string; path: string; purpose: string; url: string }>;
  supportingBlogTopics?: Array<{ title: string; targetKeyword: string | null }>;
  claimPolicy?: string;
  dataGaps?: string[];
  notes?: string;
  ai?: { used: boolean; reason?: string; provider?: string; model?: string; flaggedClaims?: Array<{ sentence: string; types: string[] }>; metaNotes?: string[]; label?: string };
  verifiedSource?: { text: string; providedAt: string; type: string };
  reviews?: Array<{ status: string; by: number | null; at: string; note: string | null }>;
}
interface ProductDto {
  id: number;
  productKey: string;
  productName: string;
  pageUrl: string | null;
  status: string;
  statusLabel: string;
  generatedBy: string;
  generatedByLabel: string;
  aiGenerated: boolean;
  isGenerated: boolean;
  strategy: Strategy;
  verifiedClaims: Array<{ type?: string; text?: string; claim?: string; source?: string }>;
  approvedBy: number | null;
  approvedAt: string | null;
  updatedAt: string;
  keywordStats?: { total?: number; withVolume?: number; tracked?: number; ranking?: number } | null;
  openIssues?: number | null;
  themes?: string[];
}
interface ProductListItem extends Omit<ProductDto, "strategy"> {
  summary: { primaryKeyword: string | null; metaTitle: string | null; dataGaps: string[] } | null;
}
interface ProductList {
  items: ProductListItem[];
  aiAvailable: boolean;
  dataSource: { source: string; lastSyncAt: string | null };
}

// ====================================================================== helpers
/** Renders text with every [VERIFY…] marker highlighted. */
function Verify({ text, className }: { text: string | null | undefined; className?: string }) {
  if (!text) return <span className="text-muted-foreground">—</span>;
  const parts = text.split(/(\[VERIFY[^\]]*\])/gi);
  return (
    <span className={className}>
      {parts.map((p, i) =>
        /^\[VERIFY/i.test(p) ? (
          <mark key={i} className="rounded px-1 text-[0.95em]" style={{ background: "color-mix(in srgb, var(--delta-down) 18%, transparent)", color: "inherit" }}>
            {p}
          </mark>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </span>
  );
}

function countVerify(v: unknown): number {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? "");
  return (s.match(/\[VERIFY/gi) ?? []).length;
}

function LengthBadge({ len, min, max }: { len: number; min: number; max: number }) {
  const ok = len >= min && len <= max;
  return (
    <Badge variant={ok ? "success" : "warning"} className="tabular">
      {len} chars · target {min}-{max}
    </Badge>
  );
}

function JsonLd({ value }: { value: unknown }) {
  const text = JSON.stringify(value, null, 2);
  return (
    <div className="relative">
      <Button
        size="icon-sm"
        variant="ghost"
        className="absolute right-2 top-2"
        aria-label="Copy JSON-LD"
        onClick={() => {
          void navigator.clipboard.writeText(`<script type="application/ld+json">\n${text}\n</script>`);
        }}
      >
        <Copy />
      </Button>
      <pre className="max-h-[420px] overflow-auto rounded-md border bg-muted/40 p-3 text-[11px] leading-relaxed">
        <Verify text={text} />
      </pre>
    </div>
  );
}

function KeywordRows({ items, label }: { items: StrategyKeyword[]; label: string }) {
  if (!items.length) return null;
  return (
    <>
      <TR>
        <TD colSpan={6} className="bg-muted/40 py-1 text-[10px] font-semibold uppercase text-muted-foreground">
          {label}
        </TD>
      </TR>
      {items.map((k) => (
        <TR key={`${label}-${k.keyword}`}>
          <TD className="text-xs font-medium">{k.keyword}</TD>
          <TD className="text-right tabular text-xs">
            {k.volume === null ? (
              <Tooltip content="Search volume unavailable (DataForSEO not connected or no data).">
                <span className="text-muted-foreground">—</span>
              </Tooltip>
            ) : (
              <Tooltip content={`DataForSEO: ${k.volumeLabel}`}>
                <span>{fmtNum(k.volume)}</span>
              </Tooltip>
            )}
          </TD>
          <TD className="text-right tabular text-xs">{k.difficulty === null ? "—" : k.difficulty}</TD>
          <TD className="text-xs">{k.intent ? titleCase(k.intent) : "—"}</TD>
          <TD className="text-right tabular text-xs">{k.opportunityScore === null ? "—" : Math.round(k.opportunityScore)}</TD>
          <TD className="text-right tabular text-xs">{k.currentPosition === null ? "—" : k.currentPosition}</TD>
        </TR>
      ))}
    </>
  );
}

// ====================================================================== dialogs
function GenerateDialog({ product, open, onOpenChange, aiAvailable, prior }: { product: string; open: boolean; onOpenChange: (o: boolean) => void; aiAvailable: boolean; prior?: string }) {
  const [content, setContent] = useState("");
  const [useAi, setUseAi] = useState(false);
  useEffect(() => {
    if (open) {
      setContent(prior ?? "");
      setUseAi(false);
    }
  }, [open, prior]);
  const gen = useProjectMutation<{ verifiedContent?: string; useAi: boolean }, ProductDto>("post", `/products/${product}/generate`, {
    success: (r) => (r.strategy.ai?.reason ? `Strategy generated (rule-based). ${r.strategy.ai.reason}` : "Strategy generated as a draft"),
    onSuccess: () => onOpenChange(false),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>Generate SEO strategy</DialogTitle>
          <DialogDescription>
            Builds a draft from this product&apos;s keywords, crawl data and any verified page copy you paste. Regenerating resets the status to draft. Nothing is published to the website.
          </DialogDescription>
        </DialogHeader>
        <Field label="Verified page content (optional)" help="Paste the live product page text or copy approved by the product team. Only facts found here are used unmarked; everything else gets a [VERIFY] marker.">
          <Textarea rows={10} value={content} onChange={(e) => setContent(e.target.value)} placeholder="Paste verified product copy…" />
        </Field>
        <label className={cn("flex items-center gap-2 text-sm", !aiAvailable && "opacity-60")}>
          <Switch checked={useAi} onCheckedChange={setUseAi} disabled={!aiAvailable} />
          Use AI to draft headings, FAQs and topics
          {!aiAvailable ? <span className="text-xs text-muted-foreground">(no AI provider configured)</span> : <span className="text-xs text-muted-foreground">(claims are checked against verified content)</span>}
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={gen.isPending} onClick={() => gen.mutate({ verifiedContent: content.trim() ? content : undefined, useAi })}>
            <Wand2 /> Generate draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditDialog({ dto, open, onOpenChange, onWarnings }: { dto: ProductDto; open: boolean; onOpenChange: (o: boolean) => void; onWarnings: (w: string[]) => void }) {
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [h1, setH1] = useState("");
  const [pageUrl, setPageUrl] = useState("");
  const [notes, setNotes] = useState("");
  useEffect(() => {
    if (!open) return;
    setTitle(dto.strategy.onPage?.metaTitle ?? "");
    setDesc(dto.strategy.onPage?.metaDescription ?? "");
    setH1(dto.strategy.onPage?.h1 ?? "");
    setPageUrl(dto.pageUrl ?? "");
    setNotes(dto.strategy.notes ?? "");
  }, [open, dto]);
  const save = useProjectMutation<Record<string, unknown>, ProductDto & { warnings: string[] }>("patch", `/products/${dto.productKey}`, {
    success: (r) => (r.warnings.length ? `Saved with ${r.warnings.length} warning(s)` : "Saved"),
    onSuccess: (r) => {
      onWarnings(r.warnings);
      onOpenChange(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>Edit {dto.productName} strategy</DialogTitle>
          <DialogDescription>Edits are checked for unverified claims (licences, fees, volumes…). Editing an approved strategy does not publish anything; the website is changed manually.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Field label="Page URL">
            <Input value={pageUrl} onChange={(e) => setPageUrl(e.target.value)} />
          </Field>
          <Field label="Meta title" help={<LengthBadge len={title.length} min={30} max={60} />}>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Meta description" help={<LengthBadge len={desc.length} min={120} max={155} />}>
            <Textarea rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} />
          </Field>
          <Field label="H1">
            <Input value={h1} onChange={(e) => setH1(e.target.value)} />
          </Field>
          <Field label="Notes">
            <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate({ pageUrl: pageUrl.trim() || null, onPage: { metaTitle: title, metaDescription: desc, h1 }, notes })}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReviewDialog({ dto, status, onClose }: { dto: ProductDto; status: "approved" | "rejected" | "draft" | null; onClose: () => void }) {
  const [note, setNote] = useState("");
  useEffect(() => setNote(""), [status]);
  const review = useProjectMutation<{ status: string; note: string }, ProductDto>("post", `/products/${dto.productKey}/status`, {
    success: (r) => `${r.productName}: ${r.statusLabel}`,
    onSuccess: onClose,
  });
  const verifyLeft = countVerify(dto.strategy);
  return (
    <Dialog open={status !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{status === "approved" ? "Approve strategy" : status === "rejected" ? "Reject strategy" : "Return to draft"}</DialogTitle>
          <DialogDescription>
            {status === "approved"
              ? "Approval records that a manager reviewed this strategy. It does not publish anything; changes to premierpayfast.com are made manually."
              : "Add a note for whoever revises the strategy."}
          </DialogDescription>
        </DialogHeader>
        {status === "approved" && verifyLeft > 0 ? (
          <p className="flex items-start gap-2 rounded-md border p-3 text-xs" style={{ borderColor: "var(--delta-down)" }}>
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--delta-down)" }} />
            {verifyLeft} [VERIFY] marker(s) remain. Each must be replaced with verified information before anything goes live.
          </p>
        ) : null}
        <Field label="Note">
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={status === "rejected" ? "destructive" : "default"} loading={review.isPending} onClick={() => status && review.mutate({ status, note })}>
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ====================================================================== product panel
function ProductPanel({ productKey, aiAvailable }: { productKey: string; aiAvailable: boolean }) {
  const { can } = useSession();
  const q = useProjectQuery<ProductDto>(`/products/${productKey}`);
  const [genOpen, setGenOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [review, setReview] = useState<"approved" | "rejected" | "draft" | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  useEffect(() => setWarnings([]), [productKey]);
  return (
    <QueryState query={q}>
      {(dto) => {
        const s = dto.strategy;
        const verifyCount = countVerify(s);
        const flagged = s.ai?.flaggedClaims ?? [];
        return (
          <div className="space-y-4">
            <Card>
              <CardContent className="flex flex-wrap items-center gap-3 pt-5">
                <div className="mr-auto min-w-[240px]">
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-semibold">{dto.productName}</h2>
                    <StatusBadge status={dto.status} label={dto.statusLabel} />
                    {dto.isGenerated ? <SourceBadge source={dto.aiGenerated ? "ai" : "rule_based"} /> : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {dto.pageUrl ? (
                      <a href={dto.pageUrl} target="_blank" rel="noreferrer" className="underline">
                        {shortUrl(dto.pageUrl)}
                      </a>
                    ) : (
                      "No page URL"
                    )}
                    {dto.isGenerated ? ` · ${dto.generatedByLabel} · updated ${fmtDateTime(dto.updatedAt)}` : ""}
                    {dto.approvedAt ? ` · approved ${fmtDateTime(dto.approvedAt)}` : ""}
                  </p>
                </div>
                {can("write") ? (
                  <>
                    <Button size="sm" variant={dto.isGenerated ? "outline" : "default"} onClick={() => setGenOpen(true)}>
                      <Wand2 /> {dto.isGenerated ? "Regenerate" : "Generate strategy"}
                    </Button>
                    {dto.isGenerated ? (
                      <Button size="sm" variant="outline" onClick={() => setEditOpen(true)}>
                        <Pencil /> Edit
                      </Button>
                    ) : null}
                  </>
                ) : null}
                {can("manage") && dto.isGenerated ? (
                  <>
                    {dto.status !== "approved" ? (
                      <Button size="sm" onClick={() => setReview("approved")}>
                        <Check /> Approve
                      </Button>
                    ) : null}
                    {dto.status !== "rejected" ? (
                      <Button size="sm" variant="outline" onClick={() => setReview("rejected")}>
                        <X /> Reject
                      </Button>
                    ) : null}
                    {dto.status !== "draft" ? (
                      <Button size="sm" variant="ghost" onClick={() => setReview("draft")}>
                        Back to draft
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </CardContent>
            </Card>

            {!dto.isGenerated ? (
              <EmptyState icon={Package} title="No strategy yet" description="Generate a draft strategy. Paste verified page copy for the best result; AI is optional." />
            ) : (
              <>
                <div className="space-y-2">
                  <p className="flex items-center gap-2 text-xs text-muted-foreground">
                    <ShieldCheck className="h-4 w-4" /> Manual publish only: approving records a review; nothing is pushed to premierpayfast.com.
                  </p>
                  {warnings.length ? (
                    <WarningBox title="Edit warnings" items={warnings} />
                  ) : null}
                  {verifyCount || flagged.length ? (
                    <WarningBox
                      title={`Claim check: ${verifyCount} [VERIFY] marker(s)${flagged.length ? `, ${flagged.length} AI sentence(s) flagged` : ""}`}
                      items={[s.claimPolicy ?? "", ...flagged.map((f) => `${f.types.join(", ")}: "${f.sentence}"`), ...(s.ai?.metaNotes ?? [])].filter(Boolean)}
                    />
                  ) : null}
                  {s.ai?.label ? <p className="text-xs text-muted-foreground">{s.ai.label}</p> : null}
                  {s.ai?.reason ? <p className="text-xs text-muted-foreground">AI: {s.ai.reason}</p> : null}
                  {s.dataGaps?.length ? <WarningBox title="Data gaps" items={s.dataGaps} muted /> : null}
                </div>

                <div className="grid gap-4 lg:grid-cols-2">
                  <Card>
                    <CardHeader>
                      <CardTitle>On-page</CardTitle>
                      <CardDescription>Recommended tags. Current values are from the latest crawl, if any.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3 text-sm">
                      <div>
                        <div className="mb-1 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                          Meta title {s.onPage ? <LengthBadge len={s.onPage.metaTitle.length} min={30} max={60} /> : null}
                        </div>
                        <Verify text={s.onPage?.metaTitle} />
                      </div>
                      <div>
                        <div className="mb-1 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                          Meta description {s.onPage ? <LengthBadge len={s.onPage.metaDescription.length} min={120} max={155} /> : null}
                        </div>
                        <Verify text={s.onPage?.metaDescription} />
                      </div>
                      <div>
                        <div className="mb-1 text-xs font-medium text-muted-foreground">H1</div>
                        <Verify text={s.onPage?.h1} />
                      </div>
                      {s.positioning ? (
                        <div>
                          <div className="mb-1 text-xs font-medium text-muted-foreground">Positioning (AI draft)</div>
                          <Verify text={s.positioning} />
                        </div>
                      ) : null}
                      {s.onPage?.current ? (
                        <div className="rounded-md border bg-muted/30 p-2 text-xs">
                          <div className="mb-1 font-medium">Current page ({s.onPage.current.source})</div>
                          <KeyValue
                            items={[
                              ["Title", s.onPage.current.title ?? "—"],
                              ["Description", s.onPage.current.metaDescription ?? "—"],
                              ["H1", s.onPage.current.h1.length ? s.onPage.current.h1.join(" / ") : "—"],
                            ]}
                          />
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground">Current tags unavailable: the product page has not been crawled.</p>
                      )}
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle>Keywords</CardTitle>
                      <CardDescription>From this product&apos;s keyword list. Volume and difficulty from DataForSEO; — means unavailable.</CardDescription>
                    </CardHeader>
                    <CardContent>
                      {!s.keywords?.primary && !s.keywords?.secondary.length ? (
                        <p className="text-xs text-muted-foreground">No keywords are assigned to this product.</p>
                      ) : (
                        <Table>
                          <THead>
                            <TR>
                              <TH>Keyword</TH>
                              <TH className="text-right">Volume</TH>
                              <TH className="text-right">KD</TH>
                              <TH>Intent</TH>
                              <TH className="text-right">Score</TH>
                              <TH className="text-right">Pos.</TH>
                            </TR>
                          </THead>
                          <TBody>
                            <KeywordRows label="Primary" items={s.keywords?.primary ? [s.keywords.primary] : []} />
                            <KeywordRows label="Secondary" items={s.keywords?.secondary ?? []} />
                            <KeywordRows label="Long tail" items={s.keywords?.longTail ?? []} />
                          </TBody>
                        </Table>
                      )}
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle>Content structure</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ol className="space-y-2 text-sm">
                        {(s.contentStructure ?? []).map((c) => (
                          <li key={c.order} className="flex gap-2">
                            <Badge variant="outline" className="h-5 shrink-0 px-1 text-[10px]">
                              {c.level}
                            </Badge>
                            <div>
                              <Verify text={c.heading} className="font-medium" />
                              {c.guidance ? (
                                <div className="text-xs text-muted-foreground">
                                  <Verify text={c.guidance} />
                                </div>
                              ) : null}
                            </div>
                          </li>
                        ))}
                      </ol>
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle>FAQs</CardTitle>
                      <CardDescription>Answers come from verified content or stay as [VERIFY] placeholders.</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {(s.faqs ?? []).map((f) => (
                        <div key={f.question} className="text-sm">
                          <div className="font-medium">{f.question}</div>
                          <Verify text={f.answerDraft} className="text-xs" />
                          <div className="mt-0.5 flex items-center gap-2 text-[10px] text-muted-foreground">
                            <SourceBadge source={f.answerSource === "verified_content" ? "verified" : f.answerSource === "ai_draft" ? "ai" : "unavailable"} />
                            {f.note}
                          </div>
                        </div>
                      ))}
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle>Calls to action</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <Table>
                        <THead>
                          <TR>
                            <TH>Label</TH>
                            <TH>Purpose</TH>
                            <TH>Link</TH>
                          </TR>
                        </THead>
                        <TBody>
                          {(s.ctas ?? []).map((c) => (
                            <TR key={c.label}>
                              <TD className="text-xs font-medium">{c.label}</TD>
                              <TD className="text-xs text-muted-foreground">{c.purpose}</TD>
                              <TD className="text-xs">{c.path}</TD>
                            </TR>
                          ))}
                        </TBody>
                      </Table>
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle>Supporting blog topics</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ul className="space-y-1.5 text-sm">
                        {(s.supportingBlogTopics ?? []).map((t) => (
                          <li key={t.title}>
                            <Verify text={t.title} />
                            {t.targetKeyword ? <span className="ml-2 text-xs text-muted-foreground">→ {t.targetKeyword}</span> : null}
                          </li>
                        ))}
                      </ul>
                    </CardContent>
                  </Card>
                </div>

                <Card>
                  <CardHeader>
                    <CardTitle>Internal links</CardTitle>
                    <CardDescription>Suggested links into this product page. Unverified source pages must be confirmed before linking.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {(s.internalLinks ?? []).length === 0 ? (
                      <p className="text-xs text-muted-foreground">No candidate source pages (no crawl data).</p>
                    ) : (
                      <Table>
                        <THead>
                          <TR>
                            <TH>From page</TH>
                            <TH>Anchor text</TH>
                            <TH>Source page</TH>
                          </TR>
                        </THead>
                        <TBody>
                          {(s.internalLinks ?? []).map((l) => (
                            <TR key={l.fromUrl}>
                              <TD className="max-w-[320px] truncate text-xs" title={l.fromUrl}>
                                {l.fromTitle ?? shortUrl(l.fromUrl)}
                                <div className="text-[10px] text-muted-foreground">{shortUrl(l.fromUrl)}</div>
                              </TD>
                              <TD className="text-xs">{l.suggestedAnchor}</TD>
                              <TD>
                                <Tooltip content={l.note}>
                                  <Badge variant={l.pageVerified ? "success" : "warning"}>{l.pageVerified ? "Seen in crawl" : "Unconfirmed"}</Badge>
                                </Tooltip>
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
                    <CardTitle>Structured data (JSON-LD)</CardTitle>
                    <CardDescription>Highlighted [VERIFY] markers must be replaced with approved values before the markup is added to the page.</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {(s.structuredData ?? []).map((sd, i) => (
                      <JsonLd key={i} value={sd} />
                    ))}
                  </CardContent>
                </Card>

                {dto.verifiedClaims.length || s.verifiedSource ? (
                  <Card>
                    <CardHeader>
                      <CardTitle>Verified source</CardTitle>
                      <CardDescription>{s.verifiedSource ? `Pasted page copy (${fmtNum(s.verifiedSource.text.length)} chars) on ${fmtDateTime(s.verifiedSource.providedAt)}.` : "From crawl data."}</CardDescription>
                    </CardHeader>
                    <CardContent>
                      {dto.verifiedClaims.length ? (
                        <ul className="space-y-1 text-xs">
                          {dto.verifiedClaims.slice(0, 20).map((c, i) => (
                            <li key={i}>
                              <Badge variant="muted" className="mr-1">
                                {c.type ?? "claim"}
                              </Badge>
                              {c.text ?? c.claim ?? ""}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-muted-foreground">No specific claims (licences, fees, volumes) were found in the verified content.</p>
                      )}
                    </CardContent>
                  </Card>
                ) : null}

                {s.reviews?.length ? (
                  <Card>
                    <CardHeader>
                      <CardTitle>Review history</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ul className="space-y-1 text-xs">
                        {[...s.reviews].reverse().map((r, i) => (
                          <li key={i}>
                            <StatusBadge status={r.status} /> {fmtDateTime(r.at)}
                            {r.note ? <span className="text-muted-foreground"> · {r.note}</span> : null}
                          </li>
                        ))}
                      </ul>
                    </CardContent>
                  </Card>
                ) : null}
              </>
            )}

            <GenerateDialog product={productKey} open={genOpen} onOpenChange={setGenOpen} aiAvailable={aiAvailable} prior={s.verifiedSource?.text} />
            {dto.isGenerated ? <EditDialog dto={dto} open={editOpen} onOpenChange={setEditOpen} onWarnings={setWarnings} /> : null}
            <ReviewDialog dto={dto} status={review} onClose={() => setReview(null)} />
          </div>
        );
      }}
    </QueryState>
  );
}

function WarningBox({ title, items, muted }: { title: string; items: string[]; muted?: boolean }) {
  return (
    <div className="rounded-md border p-3 text-xs" style={muted ? undefined : { borderColor: "var(--delta-down)" }}>
      <div className="mb-1 flex items-center gap-2 font-medium">
        <AlertTriangle className="h-4 w-4" style={muted ? undefined : { color: "var(--delta-down)" }} /> {title}
      </div>
      <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
        {items.map((w, i) => (
          <li key={i}>
            <Verify text={w} />
          </li>
        ))}
      </ul>
    </div>
  );
}

// ====================================================================== page
export default function Page() {
  const q = useProjectQuery<ProductList>("/products");
  const [tab, setTab] = useState("");
  const items = q.data?.items ?? [];
  useEffect(() => {
    if (!tab && items.length) setTab(items[0].productKey);
  }, [tab, items]);
  const generated = items.filter((i) => i.isGenerated).length;
  const approved = items.filter((i) => i.status === "approved").length;
  const gaps = items.reduce((s, i) => s + (i.summary?.dataGaps.length ?? 0), 0);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Product SEO"
        icon={Package}
        description={
          <span className="flex flex-wrap items-center gap-2">
            Per-product strategies for OneCheckout, PayPOS, PayLink, 1Bill and RaastPay. Drafts need manager approval; publishing is manual.
            {q.data ? <SourceBadge source={q.data.dataSource.source} /> : null}
          </span>
        }
      />
      <div className="grid gap-4 md:grid-cols-4">
        <StatCard label="Products" value={fmtNum(items.length)} loading={q.isLoading} />
        <StatCard label="Strategies generated" value={fmtNum(generated)} loading={q.isLoading} />
        <StatCard label="Approved" value={fmtNum(approved)} loading={q.isLoading} sub="Reviewed by a manager" />
        <StatCard label="Open data gaps" value={fmtNum(gaps)} loading={q.isLoading} sub="Across generated strategies" icon={Sparkles} />
      </div>
      <QueryState query={q}>
        {(d) =>
          d.items.length === 0 ? (
            <EmptyState icon={Package} title="No products configured" />
          ) : (
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList>
                {d.items.map((i) => (
                  <TabsTrigger key={i.productKey} value={i.productKey} className="gap-2">
                    {i.productName}
                    <span className={cn("h-2 w-2 rounded-full", i.status === "approved" ? "bg-[var(--delta-up)]" : i.isGenerated ? "bg-muted-foreground" : "bg-border")} aria-hidden />
                  </TabsTrigger>
                ))}
              </TabsList>
              {d.items.map((i) => (
                <TabsContent key={i.productKey} value={i.productKey}>
                  {tab === i.productKey ? <ProductPanel productKey={i.productKey} aiAvailable={d.aiAvailable} /> : null}
                </TabsContent>
              ))}
            </Tabs>
          )
        }
      </QueryState>
    </div>
  );
}
