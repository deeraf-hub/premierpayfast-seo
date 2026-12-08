import nodemailer from "nodemailer";
import type { Db } from "../db/index.js";
import { insert, nowIso } from "../db/helpers.js";
import { getIntegrationConfig, type IntegrationConfig } from "./store.js";

function transport(cfg: IntegrationConfig) {
  return nodemailer.createTransport({
    host: String(cfg.host),
    port: Number(cfg.port ?? 587),
    secure: cfg.secure === true,
    auth: { user: String(cfg.user), pass: String(cfg.password) },
  });
}

export function parseRecipients(value: unknown): string[] {
  if (!value) return [];
  return String(value)
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => /.+@.+\..+/.test(s));
}

export async function testSmtp(cfg: IntegrationConfig) {
  const t = transport(cfg);
  await t.verify();
  return { ok: true, message: `SMTP connection verified for ${cfg.user}.` };
}

export interface MailOptions {
  to?: string[];
  subject: string;
  html: string;
  text?: string;
  attachments?: Array<{ filename: string; path?: string; content?: Buffer }>;
}

/**
 * Sends an email through the configured SMTP integration. Logs the attempt in
 * `notifications`. Returns false (without throwing) when SMTP is not configured.
 */
export async function sendMail(db: Db, projectId: number, mail: MailOptions): Promise<boolean> {
  const cfg = await getIntegrationConfig(db, projectId, "smtp");
  const recipients = mail.to?.length ? mail.to : parseRecipients(cfg?.recipients);
  const id = await insert(db, "notifications", {
    project_id: projectId,
    channel: "email",
    recipient: recipients.join(", "),
    subject: mail.subject,
    body: mail.text ?? mail.html.replace(/<[^>]+>/g, " ").slice(0, 5000),
    status: "queued",
    created_at: nowIso(),
  });
  if (!cfg?.host || !cfg.user || !cfg.password || recipients.length === 0) {
    await db.run("UPDATE notifications SET status = 'skipped', error = ? WHERE id = ?", [
      !cfg?.host ? "SMTP not configured" : "No recipients configured",
      id,
    ]);
    return false;
  }
  try {
    await transport(cfg).sendMail({
      from: String(cfg.from ?? cfg.user),
      to: recipients,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      attachments: mail.attachments,
    });
    await db.run("UPDATE notifications SET status = 'sent', sent_at = ? WHERE id = ?", [nowIso(), id]);
    return true;
  } catch (err) {
    await db.run("UPDATE notifications SET status = 'failed', error = ? WHERE id = ?", [(err as Error).message, id]);
    return false;
  }
}
