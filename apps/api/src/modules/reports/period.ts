/** Date-period helpers for reports. All dates are YYYY-MM-DD strings (calendar dates in the project timezone). */

export interface Period {
  start: string;
  end: string;
}

const DAY = 86400000;

export function parseDate(d: string): Date {
  return new Date(`${d}T00:00:00Z`);
}

export function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(d: string, n: number): string {
  return fmtDate(new Date(parseDate(d).getTime() + n * DAY));
}

export function daysBetween(start: string, end: string): number {
  return Math.round((parseDate(end).getTime() - parseDate(start).getTime()) / DAY) + 1;
}

export function todayInTz(tz: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** The equally long period immediately before `p`. */
export function previousPeriod(p: Period): Period {
  const len = daysBetween(p.start, p.end);
  const end = addDays(p.start, -1);
  return { start: addDays(end, -(len - 1)), end };
}

/** Full calendar month before the month containing `today`. */
export function previousMonth(today: string): Period {
  const d = parseDate(today);
  const firstThis = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  const lastPrev = new Date(firstThis.getTime() - DAY);
  const firstPrev = new Date(Date.UTC(lastPrev.getUTCFullYear(), lastPrev.getUTCMonth(), 1));
  return { start: fmtDate(firstPrev), end: fmtDate(lastPrev) };
}

/** The calendar month before `p` when `p` is a full month; otherwise the equally long previous period. */
export function previousComparable(p: Period): Period {
  const s = parseDate(p.start);
  const e = parseDate(p.end);
  const isFullMonth =
    s.getUTCDate() === 1 &&
    s.getUTCMonth() === e.getUTCMonth() &&
    s.getUTCFullYear() === e.getUTCFullYear() &&
    new Date(e.getTime() + DAY).getUTCDate() === 1;
  if (isFullMonth) return previousMonth(p.start);
  return previousPeriod(p);
}

/** Previous full ISO week (Monday to Sunday) before the week containing `today`. */
export function previousWeek(today: string): Period {
  const d = parseDate(today);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  const mondayThis = addDays(today, -dow);
  const start = addDays(mondayThis, -7);
  return { start, end: addDays(start, 6) };
}

export function lastNDays(today: string, n: number, lagDays = 0): Period {
  const end = addDays(today, -lagDays);
  return { start: addDays(end, -(n - 1)), end };
}

export type ReportType =
  | "executive"
  | "weekly_seo"
  | "technical_audit"
  | "keywords_rankings"
  | "content_calendar"
  | "backlinks"
  | "performance";

/** Default period per report type. */
export function defaultPeriod(type: ReportType, today: string): Period {
  switch (type) {
    case "executive":
      return previousMonth(today);
    case "weekly_seo":
      return previousWeek(today);
    case "content_calendar":
      return { start: today, end: addDays(today, 89) };
    default:
      return lastNDays(today, 28, 0);
  }
}

export function pctChange(curr: number | null | undefined, prev: number | null | undefined): number | null {
  if (curr === null || curr === undefined || prev === null || prev === undefined || prev === 0) return null;
  return Math.round(((curr - prev) / Math.abs(prev)) * 1000) / 10;
}
