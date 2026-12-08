import type { Db } from "../../db/index.js";
import { dateInTz, insert, nowIso, parseJson } from "../../db/helpers.js";
import type { ProjectRow } from "../../core/request.js";
import { setDataSource } from "../../core/datasources.js";
import { FINANCIAL_GUARDRAILS, generate, isAiAvailable } from "../../integrations/ai.js";
import type { JobContext } from "../automation/scheduler.js";
import { projectProducts } from "../content/service.js";
import { addDays, buildPlan, type PlannedItem, type PlannerKeyword } from "./planner.js";

export interface CalendarRow {
  id: number;
  project_id: number;
  publish_date: string;
  title: string;
  target_keyword: string | null;
  intent: string | null;
  product: string | null;
  format: string;
  outline: string | null;
  priority: string;
  assignee_id: number | null;
  assignee_team: string | null;
  review_status: string;
  publish_status: string;
  content_item_id: number | null;
  notes: string | null;
  generated_by: string;
  created_at: string;
  updated_at: string;
}

export function calendarToDto(r: CalendarRow & { assignee_name?: string | null; content_status?: string | null }) {
  const outline = parseJson<string[] | null>(r.outline, null);
  return {
    id: r.id,
    publishDate: r.publish_date,
    title: r.title,
    targetKeyword: r.target_keyword,
    intent: r.intent,
    product: r.product,
    format: r.format,
    outline: Array.isArray(outline) ? outline : r.outline ? [r.outline] : [],
    priority: r.priority,
    assigneeId: r.assignee_id,
    assigneeName: r.assignee_name ?? null,
    assigneeTeam: r.assignee_team,
    reviewStatus: r.review_status,
    publishStatus: r.publish_status,
    contentItemId: r.content_item_id,
    contentStatus: r.content_status ?? null,
    notes: r.notes,
    generatedBy: r.generated_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function loadPlannerKeywords(db: Db, projectId: number): Promise<PlannerKeyword[]> {
  const rows = await db.all<Record<string, unknown>>(
    "SELECT k.keyword, k.intent, k.product, k.business_relevance, k.opportunity_score, k.volume, c.name AS cluster_name FROM keywords k LEFT JOIN keyword_clusters c ON c.id = k.cluster_id WHERE k.project_id = ? AND k.is_branded = 0",
    [projectId],
  );
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return rows.map((r) => ({ keyword: String(r.keyword), intent: (r.intent as string) ?? null, product: (r.product as string) ?? null, cluster: (r.cluster_name as string) ?? null, relevance: n(r.business_relevance), opportunity: n(r.opportunity_score), volume: n(r.volume) }));
}

export async function coveredKeywords(db: Db, projectId: number, fromDate: string): Promise<Set<string>> {
  const a = await db.all<{ k: string }>("SELECT LOWER(target_keyword) AS k FROM content_items WHERE project_id = ? AND target_keyword IS NOT NULL AND status NOT IN ('archived','rejected') AND type IN ('article_draft','content_brief','outline')", [projectId]);
  const b = await db.all<{ k: string }>("SELECT LOWER(target_keyword) AS k FROM calendar_items WHERE project_id = ? AND target_keyword IS NOT NULL AND publish_status <> 'cancelled' AND publish_date >= ?", [projectId, fromDate]);
  return new Set([...a, ...b].map((r) => r.k));
}

export interface GenerateOptions {
  startDate: string;
  days: number;
  perWeek: number;
  products?: string[];
  replaceExisting?: boolean;
  useAi?: boolean;
}

async function aiPolish(db: Db, projectId: number, items: PlannedItem[]): Promise<{ applied: number; provider: string } | null> {
  const res = await generate<{ items?: Array<{ index: number; title?: string; outline?: string[] }> }>(db, projectId, {
    system: `${FINANCIAL_GUARDRAILS}\nYou improve editorial calendar titles and outlines. Return JSON {"items":[{"index":number,"title":string,"outline":string[]}]}. Keep each item's target keyword in the title. No invented facts or numbers.`,
    prompt: JSON.stringify(items.map((i, index) => ({ index, title: i.title, targetKeyword: i.targetKeyword, intent: i.intent, format: i.format, product: i.product, outline: i.outline }))),
    json: true,
    temperature: 0.6,
  });
  let applied = 0;
  for (const s of res.data?.items ?? []) {
    const it = items[s.index];
    if (!it) continue;
    if (typeof s.title === "string" && s.title.trim().length > 5) it.title = s.title.trim().slice(0, 300);
    if (Array.isArray(s.outline) && s.outline.length) it.outline = s.outline.filter((x) => typeof x === "string").slice(0, 12);
    applied++;
  }
  return { applied, provider: `${res.provider}:${res.model}` };
}

export async function generatePlan(db: Db, project: ProjectRow, opts: GenerateOptions): Promise<{ created: number; removed: number; items: PlannedItem[]; generatedBy: string; warnings: string[]; range: { from: string; to: string } }> {
  const to = addDays(opts.startDate, opts.days - 1);
  const warnings: string[] = [];
  let removed = 0;
  if (opts.replaceExisting) {
    const res = await db.run(
      "DELETE FROM calendar_items WHERE project_id = ? AND publish_date >= ? AND publish_date <= ? AND generated_by IN ('rule_based','ai','planner') AND review_status = 'not_started' AND publish_status = 'planned' AND content_item_id IS NULL",
      [project.id, opts.startDate, to],
    );
    removed = res.changes;
  }
  const keywords = await loadPlannerKeywords(db, project.id);
  if (!keywords.length) warnings.push("No keywords in the keyword list; topics come from product themes only.");
  if (keywords.every((k) => k.volume === null)) warnings.push("Search volumes are unavailable; prioritisation uses business relevance only.");
  const items = buildPlan({ startDate: opts.startDate, days: opts.days, perWeek: opts.perWeek, keywords, products: projectProducts(project), exclude: await coveredKeywords(db, project.id, opts.startDate), productFilter: opts.products });

  let generatedBy = "rule_based";
  if (opts.useAi && items.length) {
    if (await isAiAvailable(db, project.id)) {
      try {
        const r = await aiPolish(db, project.id, items);
        if (r && r.applied) generatedBy = "ai";
      } catch (err) {
        warnings.push(`AI title/outline polishing failed (${err instanceof Error ? err.message : String(err)}); rule-based titles were kept.`);
      }
    } else warnings.push("No AI provider configured; rule-based titles and outlines were used.");
  }

  const now = nowIso();
  for (const it of items) {
    await insert(db, "calendar_items", {
      project_id: project.id,
      publish_date: it.publishDate,
      title: it.title,
      target_keyword: it.targetKeyword,
      intent: it.intent,
      product: it.product,
      format: it.format,
      outline: JSON.stringify(it.outline),
      priority: it.priority,
      assignee_team: it.assigneeTeam,
      review_status: "not_started",
      publish_status: "planned",
      notes: it.notes,
      generated_by: generatedBy,
      created_at: now,
      updated_at: now,
    });
  }
  await setDataSource(db, project.id, "calendar", "live", { lastPlan: { from: opts.startDate, to, items: items.length, generatedBy } });
  return { created: items.length, removed, items, generatedBy, warnings, range: { from: opts.startDate, to } };
}

/** Monthly job: propose next month's items as drafts for human review. Never approves anything. */
export async function runMonthlyPlan(ctx: JobContext): Promise<Record<string, unknown>> {
  const { db, project } = ctx;
  const tz = project.timezone || "Asia/Karachi";
  const today = dateInTz(new Date(), tz);
  const [y, m] = today.split("-").map(Number);
  const nextStart = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  const nextNext = m >= 11 ? `${y + 1}-${String(m === 11 ? 1 : 2).padStart(2, "0")}-01` : `${y}-${String(m + 2).padStart(2, "0")}-01`;
  const days = Math.round((Date.parse(`${nextNext}T00:00:00Z`) - Date.parse(`${nextStart}T00:00:00Z`)) / 86400000);
  const existing = await db.get<{ c: number }>("SELECT COUNT(*) AS c FROM calendar_items WHERE project_id = ? AND publish_date >= ? AND publish_date < ? AND publish_status <> 'cancelled'", [project.id, nextStart, nextNext]);
  if (Number(existing?.c ?? 0) > 0) {
    ctx.step("plan", "skipped", `${existing?.c} items already planned for ${nextStart.slice(0, 7)}`);
    return { skipped: true, reason: "month_already_planned", month: nextStart.slice(0, 7), existing: Number(existing?.c) };
  }
  const settings = parseJson<{ calendar?: { perWeek?: number } }>(project.settings, {});
  const res = await generatePlan(db, project, { startDate: nextStart, days, perWeek: settings.calendar?.perWeek ?? 2, useAi: await isAiAvailable(db, project.id) });
  ctx.step("plan", "ok", `${res.created} draft items proposed for ${nextStart.slice(0, 7)} (${res.generatedBy}); all await human review`);
  for (const w of res.warnings) ctx.log(w);
  return { month: nextStart.slice(0, 7), created: res.created, generatedBy: res.generatedBy, warnings: res.warnings };
}

// ---------------------------------------------------------------- exports

export const EXPORT_COLUMNS: Array<{ key: keyof ReturnType<typeof calendarToDto>; label: string; width: number }> = [
  { key: "publishDate", label: "Publish date", width: 12 },
  { key: "title", label: "Title", width: 50 },
  { key: "targetKeyword", label: "Target keyword", width: 30 },
  { key: "intent", label: "Intent", width: 14 },
  { key: "product", label: "Product", width: 13 },
  { key: "format", label: "Format", width: 18 },
  { key: "priority", label: "Priority", width: 10 },
  { key: "assigneeTeam", label: "Team", width: 12 },
  { key: "assigneeName", label: "Assignee", width: 18 },
  { key: "reviewStatus", label: "Review status", width: 16 },
  { key: "publishStatus", label: "Publish status", width: 14 },
  { key: "outline", label: "Outline", width: 60 },
  { key: "notes", label: "Notes", width: 50 },
];

function cell(v: unknown): string {
  if (Array.isArray(v)) return v.join(" | ");
  return v === null || v === undefined ? "" : String(v);
}

export function toCsv(items: ReturnType<typeof calendarToDto>[]): string {
  const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
  return "﻿" + [EXPORT_COLUMNS.map((c) => esc(c.label)).join(","), ...items.map((i) => EXPORT_COLUMNS.map((c) => esc(cell(i[c.key]))).join(","))].join("\r\n");
}

export async function toXlsx(items: ReturnType<typeof calendarToDto>[], title: string): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Premier PayFast SEO Intelligence";
  wb.created = new Date();
  const ws = wb.addWorksheet("Content calendar", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = EXPORT_COLUMNS.map((c) => ({ header: c.label, key: String(c.key), width: c.width }));
  for (const i of items) ws.addRow(Object.fromEntries(EXPORT_COLUMNS.map((c) => [c.key, cell(i[c.key])])));
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0B3D91" } };
  ws.autoFilter = { from: "A1", to: { row: 1, column: EXPORT_COLUMNS.length } };
  ws.eachRow((row, n) => {
    if (n > 1) row.alignment = { vertical: "top", wrapText: true };
  });
  const about = wb.addWorksheet("About");
  about.addRow([title]);
  about.addRow([`Exported ${new Date().toISOString()}`]);
  about.addRow(["Planned items are proposals. Every item needs human review and approval before publishing."]);
  about.addRow(["Search volumes are shown only where a data source provided them."]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function toPdf(items: ReturnType<typeof calendarToDto>[], title: string, subtitle: string): Promise<Buffer> {
  const PDFDocument = (await import("pdfkit")).default;
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 36 });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  doc.fontSize(16).fillColor("#0B3D91").text(title);
  doc.fontSize(9).fillColor("#555").text(subtitle).moveDown(0.5);
  const cols = [
    { label: "Date", w: 60, get: (i: (typeof items)[number]) => i.publishDate },
    { label: "Title", w: 230, get: (i: (typeof items)[number]) => i.title },
    { label: "Keyword", w: 140, get: (i: (typeof items)[number]) => i.targetKeyword ?? "" },
    { label: "Product", w: 70, get: (i: (typeof items)[number]) => i.product ?? "general" },
    { label: "Format", w: 80, get: (i: (typeof items)[number]) => i.format },
    { label: "Priority", w: 50, get: (i: (typeof items)[number]) => i.priority },
    { label: "Review", w: 70, get: (i: (typeof items)[number]) => i.reviewStatus },
    { label: "Publish", w: 60, get: (i: (typeof items)[number]) => i.publishStatus },
  ];
  const left = doc.page.margins.left;
  const header = () => {
    let x = left;
    const y = doc.y;
    doc.fontSize(8).fillColor("#000").font("Helvetica-Bold");
    for (const c of cols) {
      doc.text(c.label, x, y, { width: c.w - 4 });
      x += c.w;
    }
    doc.font("Helvetica").moveDown(0.3);
    doc.moveTo(left, doc.y).lineTo(left + cols.reduce((s, c) => s + c.w, 0), doc.y).strokeColor("#999").stroke();
    doc.moveDown(0.2);
  };
  header();
  for (const it of items) {
    const heights = cols.map((c) => doc.heightOfString(c.get(it), { width: c.w - 4 }));
    const h = Math.max(...heights) + 4;
    if (doc.y + h > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      header();
    }
    const y = doc.y;
    let x = left;
    doc.fontSize(8).fillColor("#222");
    for (const c of cols) {
      doc.text(c.get(it), x, y, { width: c.w - 4 });
      x += c.w;
    }
    doc.x = left;
    doc.y = y + h;
  }
  if (!items.length) doc.fontSize(10).text("No calendar items in this range.");
  doc.moveDown().fontSize(7).fillColor("#777").text("Planned items are proposals that require human review. Search volumes are shown only where a data source provided them.", left);
  doc.end();
  return done;
}
