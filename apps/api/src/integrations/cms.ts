import { fetchWithTimeout, HttpError } from "../core/http.js";
import { forbidden } from "../core/errors.js";
import type { IntegrationConfig } from "./store.js";

/**
 * WordPress REST API client. The platform operates in read-only mode; writes are
 * only possible when `write_enabled` is true AND the change has gone through the
 * approval workflow (see modules/tasks). Even then, payment functionality is
 * never touched: only SEO fields (title, excerpt/meta, slug, content) of pages/posts.
 */
function headers(cfg: IntegrationConfig): Record<string, string> {
  const token = Buffer.from(`${cfg.username}:${cfg.application_password}`).toString("base64");
  return { Authorization: `Basic ${token}`, "Content-Type": "application/json", Accept: "application/json" };
}

function base(cfg: IntegrationConfig): string {
  return String(cfg.base_url).replace(/\/$/, "") + "/wp-json/wp/v2";
}

export interface WpContent {
  id: number;
  type: "page" | "post";
  link: string;
  slug: string;
  title: string;
  excerpt: string;
  modified: string;
  status: string;
  yoastTitle?: string;
  yoastDescription?: string;
}

async function getJson<T>(cfg: IntegrationConfig, url: string): Promise<T> {
  const r = await fetchWithTimeout(url, { headers: headers(cfg), timeoutMs: 30000 });
  const text = await r.text();
  if (!r.ok) throw new HttpError(r.status, `WordPress HTTP ${r.status}`, text.slice(0, 500));
  return JSON.parse(text) as T;
}

type AnyRec = Record<string, any>;

function mapItem(type: "page" | "post", it: AnyRec): WpContent {
  return {
    id: it.id,
    type,
    link: it.link,
    slug: it.slug,
    title: it.title?.rendered ?? "",
    excerpt: (it.excerpt?.rendered ?? "").replace(/<[^>]+>/g, "").trim(),
    modified: it.modified,
    status: it.status,
    yoastTitle: it.yoast_head_json?.title,
    yoastDescription: it.yoast_head_json?.description,
  };
}

export async function listContent(cfg: IntegrationConfig, type: "page" | "post" = "page", perPage = 100): Promise<WpContent[]> {
  const out: WpContent[] = [];
  for (let page = 1; page <= 10; page++) {
    const items = await getJson<AnyRec[]>(cfg, `${base(cfg)}/${type}s?per_page=${perPage}&page=${page}&context=edit`);
    out.push(...items.map((it) => mapItem(type, it)));
    if (items.length < perPage) break;
  }
  return out;
}

export async function findByUrl(cfg: IntegrationConfig, url: string): Promise<WpContent | null> {
  const slug = new URL(url).pathname.split("/").filter(Boolean).pop();
  if (!slug) return null;
  for (const type of ["page", "post"] as const) {
    const items = await getJson<AnyRec[]>(cfg, `${base(cfg)}/${type}s?slug=${encodeURIComponent(slug)}&context=edit`);
    if (items[0]) return mapItem(type, items[0]);
  }
  return null;
}

export interface SeoFieldChange {
  title?: string;
  excerpt?: string;
  slug?: string;
}

/**
 * Applies an approved change. Guarded by the write flag; callers must have
 * completed approval and created a backup snapshot (returned from findByUrl).
 */
export async function applySeoChange(cfg: IntegrationConfig, item: WpContent, change: SeoFieldChange): Promise<WpContent> {
  if (cfg.write_enabled !== true) {
    throw forbidden("CMS write access is disabled. Enable 'Allow approved changes' on the Integrations page after review.");
  }
  const r = await fetchWithTimeout(`${base(cfg)}/${item.type}s/${item.id}`, {
    method: "POST",
    headers: headers(cfg),
    body: JSON.stringify(change),
    timeoutMs: 30000,
  });
  const text = await r.text();
  if (!r.ok) throw new HttpError(r.status, `WordPress HTTP ${r.status}`, text.slice(0, 500));
  return mapItem(item.type, JSON.parse(text));
}

export async function testCms(cfg: IntegrationConfig) {
  const items = await getJson<AnyRec[]>(cfg, `${base(cfg)}/pages?per_page=1&context=edit`);
  return {
    ok: true,
    message: `Connected to WordPress REST API (${items.length ? "pages readable" : "no pages"}). Write access: ${
      cfg.write_enabled === true ? "ENABLED" : "disabled (read-only)"
    }.`,
  };
}
