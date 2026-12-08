/**
 * Minimal 5-field cron parser used to compute "next run" times in a given IANA timezone.
 * node-cron does the actual scheduling; this only exists to show upcoming runs in the UI.
 */
interface CronFields {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

function expand(field: string, min: number, max: number, names?: Record<string, number>): Set<number> {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const m = part.trim().toLowerCase();
    if (!m) continue;
    const [rangePart, stepPart] = m.split("/");
    const step = stepPart ? parseInt(stepPart, 10) : 1;
    let lo = min;
    let hi = max;
    if (rangePart !== "*") {
      const [a, b] = rangePart.split("-");
      const parse = (v: string) => (names && names[v] !== undefined ? names[v] : parseInt(v, 10));
      lo = parse(a);
      hi = b !== undefined ? parse(b) : stepPart ? max : lo;
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(step) || step <= 0) throw new Error(`Invalid cron field: ${field}`);
    for (let v = lo; v <= hi; v += step) out.add(v === 7 && max === 6 ? 0 : v);
  }
  return out;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

export function parseCron(expr: string): CronFields {
  const parts = expr.trim().split(/\s+/);
  if (parts.length === 6) parts.shift(); // ignore seconds field
  if (parts.length !== 5) throw new Error(`Cron expression must have 5 fields: "${expr}"`);
  const [mi, h, dom, mo, dow] = parts;
  return {
    minute: expand(mi, 0, 59),
    hour: expand(h, 0, 23),
    dom: expand(dom, 1, 31),
    month: expand(mo, 1, 12, MONTHS),
    dow: expand(dow, 0, 7, DAYS),
    domAny: dom === "*",
    dowAny: dow === "*",
  };
}

export function isValidCron(expr: string): boolean {
  try {
    parseCron(expr);
    return true;
  } catch {
    return false;
  }
}

function partsInTz(d: Date, tz: string) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short" });
  const map: Record<string, string> = {};
  for (const p of fmt.formatToParts(d)) map[p.type] = p.value;
  return {
    minute: parseInt(map.minute, 10),
    hour: parseInt(map.hour, 10) % 24,
    dom: parseInt(map.day, 10),
    month: parseInt(map.month, 10),
    dow: DAYS[map.weekday.toLowerCase().slice(0, 3) as keyof typeof DAYS],
  };
}

/** Next matching minute strictly after `from`, or null if none within ~400 days. */
export function nextCronRun(expr: string, tz: string, from: Date = new Date()): Date | null {
  const f = parseCron(expr);
  const start = new Date(Math.floor(from.getTime() / 60000) * 60000 + 60000);
  const limit = start.getTime() + 400 * 86400000;
  for (let t = start.getTime(); t < limit; t += 60000) {
    const d = new Date(t);
    const p = partsInTz(d, tz);
    if (!f.minute.has(p.minute) || !f.hour.has(p.hour) || !f.month.has(p.month)) {
      // jump to next hour boundary when the hour does not match to speed up scanning
      if (!f.hour.has(p.hour)) t += (59 - p.minute) * 60000;
      continue;
    }
    const domOk = f.dom.has(p.dom);
    const dowOk = f.dow.has(p.dow);
    const dayOk = f.domAny && f.dowAny ? true : f.domAny ? dowOk : f.dowAny ? domOk : domOk || dowOk;
    if (dayOk) return d;
  }
  return null;
}

export function describeCron(expr: string): string {
  try {
    const [mi, h, dom, , dow] = expr.trim().split(/\s+/);
    const time = /^\d+$/.test(h) && /^\d+$/.test(mi) ? `${h.padStart(2, "0")}:${mi.padStart(2, "0")}` : null;
    if (dom === "*" && dow === "*" && time) return `Daily at ${time}`;
    if (dom === "*" && /^\d$/.test(dow) && time) return `Every ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][Number(dow)]} at ${time}`;
    if (/^\d+$/.test(dom) && dow === "*" && time) return `Monthly on day ${dom} at ${time}`;
    return expr;
  } catch {
    return expr;
  }
}
