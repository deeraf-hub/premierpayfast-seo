import fs from "node:fs";
import PDFDocument from "pdfkit";
import ExcelJS from "exceljs";
import type { Cell, DataStatus, Metric, ReportSnapshot, Section, Table } from "./snapshot.js";

const BRAND = "Premier PayFast SEO Intelligence";
const COLORS = { primary: "#0B5FFF", dark: "#111827", muted: "#6B7280", border: "#E5E7EB", header: "#F3F4F6" };
const STATUS_COLOR: Record<DataStatus, string> = { verified: "#047857", estimated: "#B45309", unavailable: "#9CA3AF" };
const STATUS_LABEL: Record<DataStatus, string> = { verified: "Verified", estimated: "Estimated", unavailable: "Unavailable" };

/** pdfkit's built-in Helvetica uses WinAnsi encoding: replace characters it cannot render. */
export function pdfSafe(v: unknown): string {
  return String(v ?? "")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/[→➔]/g, "->")
    .replace(/₨/g, "Rs")
    .replace(/[^\x09\x0A\x0D\x20-\x7E -ÿ]/g, "?");
}

export function formatCell(v: Cell, unit?: string): string {
  if (v === null || v === undefined || v === "") return "-";
  if (typeof v === "number") {
    const s = Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
    return unit ? `${s} ${unit}` : s;
  }
  return String(v);
}

function changeText(m: Metric): string {
  if (m.change === null || m.change === undefined) return m.previous !== undefined && m.previous !== null ? "" : "";
  return `${m.change > 0 ? "+" : ""}${m.change}%`;
}

// ------------------------------------------------------------------ PDF
export async function renderPdf(snap: ReportSnapshot, filePath: string): Promise<void> {
  const doc = new PDFDocument({ size: "A4", margins: { top: 64, bottom: 56, left: 48, right: 48 }, bufferPages: true, info: { Title: `${snap.title} - ${snap.project.name}`, Author: BRAND } });
  const stream = fs.createWriteStream(filePath);
  doc.pipe(stream);
  const left = doc.page.margins.left;
  const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const bottomLimit = () => doc.page.height - doc.page.margins.bottom;
  const ensure = (h: number) => {
    if (doc.y + h > bottomLimit()) doc.addPage();
  };

  // Cover block
  doc.rect(0, 0, doc.page.width, 140).fill(COLORS.primary);
  doc.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(11).text(BRAND.toUpperCase(), left, 36, { width, characterSpacing: 1 });
  doc.font("Helvetica-Bold").fontSize(22).text(pdfSafe(snap.title), left, 56, { width });
  doc.font("Helvetica").fontSize(11).text(pdfSafe(`${snap.project.name} (${snap.project.domain})  |  Period ${snap.period.start} to ${snap.period.end}  |  Compared with ${snap.comparisonPeriod.start} to ${snap.comparisonPeriod.end}`), left, 92, { width });
  doc.fontSize(9).text(pdfSafe(`Generated ${snap.generatedAt.replace("T", " ").slice(0, 16)} UTC  |  Timezone ${snap.project.timezone}`), left, 114, { width });
  doc.fillColor(COLORS.dark);
  doc.y = 160;

  // Data availability
  sectionTitle("Data availability");
  drawTable({ title: "", columns: ["Section", "Status", "Source", "Note"], rows: snap.dataAvailability.map((d) => [d.section, STATUS_LABEL[d.status], d.source, d.note]) }, [120, 70, 120, width - 310], { statusCol: 1 });
  doc.moveDown(0.3);
  doc.font("Helvetica").fontSize(8).fillColor(COLORS.muted);
  for (const d of snap.disclaimers) doc.text(pdfSafe(`- ${d}`), left, doc.y, { width });
  doc.fillColor(COLORS.dark);

  for (const s of snap.sections) renderSection(s);

  // Footer with page numbers
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const y = doc.page.height - 36;
    doc.font("Helvetica").fontSize(8).fillColor(COLORS.muted);
    doc.text(pdfSafe(`${BRAND}  |  ${snap.project.name}  |  Confidential - internal use`), left, y, { width: width - 80, lineBreak: false });
    doc.text(`Page ${i + 1} of ${range.count}`, left + width - 80, y, { width: 80, align: "right", lineBreak: false });
  }
  doc.end();
  await new Promise<void>((resolve, reject) => {
    stream.on("finish", () => resolve());
    stream.on("error", reject);
  });

  function sectionTitle(t: string) {
    ensure(48);
    doc.moveDown(0.6);
    doc.font("Helvetica-Bold").fontSize(14).fillColor(COLORS.dark).text(pdfSafe(t), left, doc.y, { width });
    const y = doc.y + 2;
    doc.moveTo(left, y).lineTo(left + width, y).lineWidth(1).strokeColor(COLORS.primary).stroke();
    doc.y = y + 6;
  }

  function renderSection(s: Section) {
    sectionTitle(s.title);
    doc.font("Helvetica").fontSize(8.5).fillColor(STATUS_COLOR[s.status]).text(pdfSafe(`${STATUS_LABEL[s.status]}  |  Source: ${s.source}${s.period ? `  |  ${s.period}` : ""}`), left, doc.y, { width });
    if (s.note) doc.fillColor(COLORS.muted).text(pdfSafe(s.note), left, doc.y + 2, { width });
    doc.fillColor(COLORS.dark);
    doc.moveDown(0.4);
    if (s.metrics.length) {
      // Score highlight for the health score
      const health = s.metrics.find((m) => m.label.startsWith("Health score") || m.label === "Website health score");
      if (health && typeof health.value === "number") {
        ensure(60);
        const y = doc.y;
        doc.roundedRect(left, y, 120, 50, 6).fill(COLORS.header);
        doc.fillColor(COLORS.primary).font("Helvetica-Bold").fontSize(24).text(String(health.value), left, y + 8, { width: 120, align: "center" });
        doc.fillColor(COLORS.muted).font("Helvetica").fontSize(8).text(pdfSafe(`/100 ${health.note ?? ""}`), left, y + 36, { width: 120, align: "center" });
        doc.fillColor(COLORS.dark);
        doc.y = y + 58;
      }
      drawTable(
        { title: "", columns: ["Metric", "Value", "Previous", "Change", "Status", "Source"], rows: s.metrics.map((m) => [m.label + (m.note ? ` (${m.note})` : ""), formatCell(m.value, m.unit), m.previous === undefined ? "" : formatCell(m.previous ?? null, m.unit), changeText(m), STATUS_LABEL[m.status], m.source]) },
        [width - 330, 70, 60, 45, 60, 95],
        { statusCol: 4 },
      );
    }
    for (const t of s.tables) {
      if (!t.rows.length) continue;
      ensure(40);
      doc.moveDown(0.3);
      doc.font("Helvetica-Bold").fontSize(10).fillColor(COLORS.dark).text(pdfSafe(t.title), left, doc.y, { width });
      if (t.note) doc.font("Helvetica").fontSize(8).fillColor(COLORS.muted).text(pdfSafe(t.note), left, doc.y, { width });
      doc.moveDown(0.2);
      drawTable(t, autoWidths(t, width));
    }
  }

  function autoWidths(t: Table, total: number): number[] {
    const lens = t.columns.map((c, i) => {
      const sample = t.rows.slice(0, 40).map((r) => formatCell(r[i] ?? null).length);
      return Math.max(c.length, Math.min(60, Math.max(0, ...sample)));
    });
    const weights = lens.map((l) => Math.max(4, Math.min(l, 45)));
    const sum = weights.reduce((a, b) => a + b, 0);
    return weights.map((w) => (w / sum) * total);
  }

  function drawTable(t: Table, widths: number[], opts: { statusCol?: number } = {}) {
    const fontSize = t.columns.length > 7 ? 7 : 8;
    const pad = 3;
    const rowHeight = (cells: string[], bold = false) => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(fontSize);
      return Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: widths[i] - pad * 2 }))) + pad * 2;
    };
    const drawRow = (cells: string[], header: boolean, shade: boolean) => {
      const h = rowHeight(cells, header);
      if (doc.y + h > bottomLimit()) {
        doc.addPage();
        if (!header) drawRow(t.columns.map(pdfSafe), true, false);
      }
      const y = doc.y;
      if (header || shade) doc.rect(left, y, widths.reduce((a, b) => a + b, 0), h).fill(header ? COLORS.header : "#FAFAFA");
      let x = left;
      cells.forEach((c, i) => {
        const color = !header && opts.statusCol === i ? STATUS_COLOR[(Object.keys(STATUS_LABEL) as DataStatus[]).find((k) => STATUS_LABEL[k] === c) ?? "verified"] : COLORS.dark;
        doc.fillColor(color).font(header ? "Helvetica-Bold" : "Helvetica").fontSize(fontSize).text(c, x + pad, y + pad, { width: widths[i] - pad * 2 });
        x += widths[i];
      });
      doc.moveTo(left, y + h).lineTo(left + widths.reduce((a, b) => a + b, 0), y + h).lineWidth(0.5).strokeColor(COLORS.border).stroke();
      doc.y = y + h;
      doc.fillColor(COLORS.dark);
    };
    drawRow(t.columns.map(pdfSafe), true, false);
    t.rows.forEach((r, idx) => drawRow(t.columns.map((_, i) => pdfSafe(formatCell(r[i] ?? null)).slice(0, 600)), false, idx % 2 === 1));
    doc.x = left;
    doc.moveDown(0.3);
  }
}

// ------------------------------------------------------------------ Excel
function sheetName(name: string, used: Set<string>): string {
  let base = name.replace(/[\\/?*[\]:]/g, " ").slice(0, 28).trim() || "Sheet";
  let n = base;
  let i = 2;
  while (used.has(n.toLowerCase())) n = `${base.slice(0, 26)} ${i++}`;
  used.add(n.toLowerCase());
  return n;
}

export async function renderXlsx(snap: ReportSnapshot, filePath: string): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = BRAND;
  wb.created = new Date(snap.generatedAt);
  const used = new Set<string>();
  const headerFill: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0B5FFF" } };
  const styleHeader = (row: ExcelJS.Row) => {
    row.font = { bold: true, color: { argb: "FFFFFFFF" } };
    row.eachCell((c) => (c.fill = headerFill));
  };
  const statusFont = (s: DataStatus): Partial<ExcelJS.Font> => ({ color: { argb: "FF" + STATUS_COLOR[s].slice(1) }, bold: true });

  const ov = wb.addWorksheet(sheetName("Overview", used));
  ov.columns = [{ width: 34 }, { width: 16 }, { width: 34 }, { width: 70 }];
  ov.addRow([BRAND]).font = { bold: true, size: 14, color: { argb: "FF0B5FFF" } };
  ov.addRow([snap.title]).font = { bold: true, size: 12 };
  ov.addRow(["Project", `${snap.project.name} (${snap.project.domain})`]);
  ov.addRow(["Period", `${snap.period.start} to ${snap.period.end}`]);
  ov.addRow(["Comparison period", `${snap.comparisonPeriod.start} to ${snap.comparisonPeriod.end}`]);
  ov.addRow(["Generated (UTC)", snap.generatedAt]);
  ov.addRow([]);
  styleHeader(ov.addRow(["Section", "Data status", "Source", "Note"]));
  for (const d of snap.dataAvailability) {
    const r = ov.addRow([d.section, STATUS_LABEL[d.status], d.source, d.note ?? ""]);
    r.getCell(2).font = statusFont(d.status);
    r.getCell(4).alignment = { wrapText: true, vertical: "top" };
  }
  ov.addRow([]);
  for (const d of snap.disclaimers) ov.addRow([d]);

  for (const s of snap.sections) {
    const ws = wb.addWorksheet(sheetName(s.title, used));
    ws.addRow([s.title]).font = { bold: true, size: 13 };
    const st = ws.addRow([`Status: ${STATUS_LABEL[s.status]}`, `Source: ${s.source}`, s.period ?? ""]);
    st.getCell(1).font = statusFont(s.status);
    if (s.note) ws.addRow([s.note]).getCell(1).alignment = { wrapText: false };
    ws.addRow([]);
    const widths: number[] = [];
    const track = (vals: unknown[]) => vals.forEach((v, i) => (widths[i] = Math.min(60, Math.max(widths[i] ?? 10, String(v ?? "").length + 2))));
    if (s.metrics.length) {
      const cols = ["Metric", "Value", "Previous", "Change %", "Status", "Source", "Note"];
      styleHeader(ws.addRow(cols));
      track(cols);
      for (const m of s.metrics) {
        const vals = [m.label, m.value ?? null, m.previous ?? null, m.change ?? null, STATUS_LABEL[m.status], m.source, m.note ?? ""];
        const r = ws.addRow(vals);
        r.getCell(5).font = statusFont(m.status);
        track(vals);
      }
      ws.addRow([]);
    }
    for (const t of s.tables) {
      ws.addRow([t.title]).font = { bold: true };
      if (t.note) ws.addRow([t.note]);
      styleHeader(ws.addRow(t.columns));
      track(t.columns);
      for (const row of t.rows) {
        ws.addRow(row);
        track(row);
      }
      ws.addRow([]);
    }
    widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  }
  await wb.xlsx.writeFile(filePath);
}

// ------------------------------------------------------------------ CSV
const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

/** One CSV with every metric plus every table row, keyed by section and table. */
export function renderCsv(snap: ReportSnapshot): string {
  const lines: string[] = [];
  lines.push(["section", "table", "metric_or_row", "value", "previous", "change_pct", "data_status", "source", "period", "note"].join(","));
  for (const s of snap.sections) {
    for (const m of s.metrics) {
      lines.push([s.title, "Metrics", m.label, m.value, m.previous ?? "", m.change ?? "", m.status, m.source, s.period ?? "", m.note ?? ""].map(esc).join(","));
    }
    for (const t of s.tables) {
      for (const r of t.rows) {
        const label = t.columns.map((c, i) => `${c}: ${r[i] ?? ""}`).join(" | ");
        lines.push([s.title, t.title, label, "", "", "", s.status, s.source, s.period ?? "", ""].map(esc).join(","));
      }
    }
    if (!s.metrics.length && !s.tables.length) lines.push([s.title, "", "", "", "", "", s.status, s.source, s.period ?? "", s.note ?? ""].map(esc).join(","));
  }
  return "﻿" + lines.join("\r\n");
}
