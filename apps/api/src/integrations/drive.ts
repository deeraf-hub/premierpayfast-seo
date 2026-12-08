import fs from "node:fs";
import path from "node:path";
import { google } from "googleapis";
import type { Db } from "../db/index.js";
import { retry } from "../core/http.js";
import { buildGoogleAuth } from "./google.js";
import type { IntegrationConfig } from "./store.js";

const SCOPES = ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/spreadsheets"];

async function driveClient(db: Db, projectId: number, cfg: IntegrationConfig) {
  const auth = await buildGoogleAuth(db, projectId, cfg, SCOPES);
  return google.drive({ version: "v3", auth: auth as never });
}

const MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".csv": "text/csv",
  ".json": "application/json",
};

/** Uploads a local file into the configured Drive folder; returns the web link. */
export async function uploadToDrive(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  filePath: string,
  name?: string,
): Promise<{ id: string; webViewLink: string | null }> {
  const drive = await driveClient(db, projectId, cfg);
  const ext = path.extname(filePath).toLowerCase();
  const res = await retry(() =>
    drive.files.create({
      requestBody: { name: name ?? path.basename(filePath), parents: [String(cfg.folder_id)] },
      media: { mimeType: MIME[ext] ?? "application/octet-stream", body: fs.createReadStream(filePath) },
      fields: "id, webViewLink",
      supportsAllDrives: true,
    }),
  );
  return { id: res.data.id ?? "", webViewLink: res.data.webViewLink ?? null };
}

/** Creates a Google Sheet from tabular rows (first row = header). */
export async function createSheet(
  db: Db,
  projectId: number,
  cfg: IntegrationConfig,
  title: string,
  rows: (string | number | null)[][],
): Promise<{ id: string; url: string }> {
  const auth = await buildGoogleAuth(db, projectId, cfg, SCOPES);
  const sheets = google.sheets({ version: "v4", auth: auth as never });
  const created = await retry(() => sheets.spreadsheets.create({ requestBody: { properties: { title } } }));
  const id = created.data.spreadsheetId ?? "";
  await retry(() =>
    sheets.spreadsheets.values.update({
      spreadsheetId: id,
      range: "A1",
      valueInputOption: "RAW",
      requestBody: { values: rows },
    }),
  );
  if (cfg.folder_id) {
    const drive = await driveClient(db, projectId, cfg);
    await retry(() => drive.files.update({ fileId: id, addParents: String(cfg.folder_id), supportsAllDrives: true }));
  }
  return { id, url: created.data.spreadsheetUrl ?? `https://docs.google.com/spreadsheets/d/${id}` };
}

export async function testDrive(db: Db, projectId: number, cfg: IntegrationConfig) {
  const drive = await driveClient(db, projectId, cfg);
  const res = await retry(() =>
    drive.files.get({ fileId: String(cfg.folder_id), fields: "id, name, mimeType", supportsAllDrives: true }),
  );
  return { ok: true, message: `Folder accessible: ${res.data.name ?? res.data.id}` };
}
