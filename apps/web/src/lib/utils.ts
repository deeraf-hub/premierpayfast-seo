import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const TZ = "Asia/Karachi";

const nf = new Intl.NumberFormat("en-US");
const nfCompact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/** Formats a number; null/undefined render as an em dash (data unavailable, never 0). */
export function fmtNum(v: number | null | undefined, opts?: { compact?: boolean; digits?: number }): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  if (opts?.compact && Math.abs(v) >= 10000) return nfCompact.format(v);
  if (opts?.digits !== undefined) return v.toLocaleString("en-US", { maximumFractionDigits: opts.digits, minimumFractionDigits: opts.digits });
  return nf.format(Math.round(v * 100) / 100);
}

/** Ratio 0..1 → "12.3%". */
export function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return `${(v * 100).toFixed(digits)}%`;
}

/** Already-a-percentage number → "+12.3%". */
export function fmtDelta(v: number | null | undefined, suffix = "%"): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return `${v > 0 ? "+" : ""}${v}${suffix}`;
}

export function fmtDate(v: string | null | undefined, withTime = false): string {
  if (!v) return "—";
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleString("en-GB", {
    timeZone: v.length === 10 ? "UTC" : TZ,
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
  });
}

export function fmtDateTime(v: string | null | undefined): string {
  return fmtDate(v, true);
}

export function fmtRelative(v: string | null | undefined): string {
  if (!v) return "never";
  const d = new Date(v).getTime();
  if (Number.isNaN(d)) return v;
  const diff = (Date.now() - d) / 1000;
  const future = diff < 0;
  const s = Math.abs(diff);
  const unit = s < 60 ? [Math.round(s), "s"] : s < 3600 ? [Math.round(s / 60), "min"] : s < 86400 ? [Math.round(s / 3600), "h"] : [Math.round(s / 86400), "d"];
  return future ? `in ${unit[0]} ${unit[1]}` : `${unit[0]} ${unit[1]} ago`;
}

export function fmtDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

export function titleCase(s: string | null | undefined): string {
  if (!s) return "";
  return s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function shortUrl(url: string | null | undefined, base?: string): string {
  if (!url) return "—";
  try {
    const u = new URL(url);
    if (base && url.startsWith(base)) return u.pathname + u.search || "/";
    return u.host + (u.pathname === "/" ? "" : u.pathname);
  } catch {
    return url;
  }
}

export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}
