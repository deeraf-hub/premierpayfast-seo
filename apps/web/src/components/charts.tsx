"use client";

// Chart building blocks. Colours come from the validated reference palette in globals.css
// (series slots assigned in fixed order; status colours reserved for state and paired with labels).
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip as RTooltip, XAxis, YAxis } from "recharts";
import { cn, fmtNum } from "@/lib/utils";

export const SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--series-5)", "var(--series-6)", "var(--series-7)", "var(--series-8)"];

export const SEVERITY_COLOR: Record<string, string> = {
  critical: "var(--status-critical)",
  high: "var(--status-serious)",
  medium: "var(--status-warning)",
  low: "var(--series-1)",
};

// ------------------------------------------------------------------ Health score gauge
export function scoreColor(score: number): string {
  if (score >= 80) return "var(--status-good)";
  if (score >= 60) return "var(--status-warning)";
  if (score >= 40) return "var(--status-serious)";
  return "var(--status-critical)";
}

export function ScoreGauge({ score, size = 148, label, sub }: { score: number | null; size?: number; label?: string; sub?: string }) {
  const stroke = 12;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const arc = 0.75; // 270° gauge
  const value = score === null ? 0 : Math.max(0, Math.min(100, score));
  return (
    <div className="relative" style={{ width: size, height: size }} role="img" aria-label={`Health score ${score ?? "unavailable"} out of 100`}>
      <svg width={size} height={size} className="-rotate-[225deg]">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="hsl(var(--muted))" strokeWidth={stroke} strokeDasharray={`${c * arc} ${c}`} strokeLinecap="round" />
        {score !== null ? (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={scoreColor(value)}
            strokeWidth={stroke}
            strokeDasharray={`${c * arc * (value / 100)} ${c}`}
            strokeLinecap="round"
            style={{ transition: "stroke-dasharray 600ms ease" }}
          />
        ) : null}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-3xl font-semibold tracking-tight">{score ?? "—"}</span>
        <span className="text-[11px] text-muted-foreground">{label ?? "/ 100"}</span>
        {sub ? <span className="mt-0.5 text-[11px] font-medium">{sub}</span> : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Tooltip
function ChartTooltip({ active, payload, label, format }: { active?: boolean; payload?: Array<{ name: string; value: number; color: string }>; label?: string; format?: (v: number) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <div className="mb-1 font-medium">{label}</div>
      {payload.map((p) => (
        <div key={p.name} className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full" style={{ background: p.color }} />
          <span className="text-muted-foreground">{p.name}</span>
          <span className="ml-auto pl-3 font-medium tabular">{format ? format(p.value) : fmtNum(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

export interface SeriesDef {
  key: string;
  label: string;
  /** Index into the categorical palette (fixed order — never by rank). */
  slot?: number;
}

function Legend({ series }: { series: SeriesDef[] }) {
  if (series.length < 2) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
      {series.map((s, i) => (
        <span key={s.key} className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-3 rounded" style={{ background: SERIES[s.slot ?? i] }} />
          {s.label}
        </span>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Time series (single axis)
export function TimeSeriesChart({
  data,
  xKey = "date",
  series,
  height = 240,
  area = true,
  format,
  reversed,
}: {
  data: Array<Record<string, unknown>>;
  xKey?: string;
  series: SeriesDef[];
  height?: number;
  area?: boolean;
  format?: (v: number) => string;
  /** Use for rank/position charts where lower is better. */
  reversed?: boolean;
}) {
  const common = (
    <>
      <CartesianGrid vertical={false} strokeDasharray="0" />
      <XAxis dataKey={xKey} tickLine={false} axisLine={false} minTickGap={24} tickFormatter={(v: string) => (typeof v === "string" && v.length === 10 ? v.slice(5) : v)} />
      <YAxis tickLine={false} axisLine={false} width={44} reversed={reversed} tickFormatter={(v: number) => (format ? format(v) : fmtNum(v, { compact: true }))} />
      <RTooltip content={<ChartTooltip format={format} />} cursor={{ stroke: "var(--chart-axis)", strokeWidth: 1 }} />
    </>
  );
  return (
    <div>
      <Legend series={series} />
      <ResponsiveContainer width="100%" height={height}>
        {area ? (
          <AreaChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <defs>
              {series.map((s, i) => (
                <linearGradient key={s.key} id={`grad-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={SERIES[s.slot ?? i]} stopOpacity={0.22} />
                  <stop offset="100%" stopColor={SERIES[s.slot ?? i]} stopOpacity={0} />
                </linearGradient>
              ))}
            </defs>
            {common}
            {series.map((s, i) => (
              <Area key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={SERIES[s.slot ?? i]} strokeWidth={2} fill={`url(#grad-${s.key})`} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--chart-surface)" }} />
            ))}
          </AreaChart>
        ) : (
          <LineChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            {common}
            {series.map((s, i) => (
              <Line key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={SERIES[s.slot ?? i]} strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--chart-surface)" }} connectNulls />
            ))}
          </LineChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

// ------------------------------------------------------------------ Vertical bars
export function BarsChart({ data, xKey, series, height = 220, format, stacked }: { data: Array<Record<string, unknown>>; xKey: string; series: SeriesDef[]; height?: number; format?: (v: number) => string; stacked?: boolean }) {
  return (
    <div>
      <Legend series={series} />
      <ResponsiveContainer width="100%" height={height}>
        <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barGap={2}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey={xKey} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 11 }} />
          <YAxis tickLine={false} axisLine={false} width={40} allowDecimals={false} tickFormatter={(v: number) => (format ? format(v) : fmtNum(v, { compact: true }))} />
          <RTooltip content={<ChartTooltip format={format} />} cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }} />
          {series.map((s, i) => (
            <Bar key={s.key} dataKey={s.key} name={s.label} fill={SERIES[s.slot ?? i]} radius={stacked ? 0 : [4, 4, 0, 0]} stackId={stacked ? "a" : undefined} maxBarSize={36} stroke="var(--chart-surface)" strokeWidth={stacked ? 1 : 0} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ------------------------------------------------------------------ Horizontal bar list (HTML)
export function BarList({
  items,
  format,
  className,
  max,
}: {
  items: Array<{ label: React.ReactNode; value: number; color?: string; hint?: React.ReactNode; key?: string | number }>;
  format?: (v: number) => string;
  className?: string;
  max?: number;
}) {
  const top = max ?? Math.max(1, ...items.map((i) => i.value));
  return (
    <div className={cn("space-y-2.5", className)}>
      {items.map((it, idx) => (
        <div key={it.key ?? idx} className="group" title={typeof it.label === "string" ? `${it.label}: ${format ? format(it.value) : fmtNum(it.value)}` : undefined}>
          <div className="mb-1 flex items-center justify-between gap-3 text-xs">
            <span className="min-w-0 truncate">{it.label}</span>
            <span className="shrink-0 font-medium tabular">
              {format ? format(it.value) : fmtNum(it.value)}
              {it.hint ? <span className="ml-1.5 font-normal text-muted-foreground">{it.hint}</span> : null}
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-muted">
            <div className="h-full rounded-full transition-all group-hover:opacity-80" style={{ width: `${Math.max(2, (it.value / top) * 100)}%`, background: it.color ?? SERIES[0] }} />
          </div>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Segmented bar (severity mix)
export function SegmentBar({ segments, className }: { segments: Array<{ label: string; value: number; color: string }>; className?: string }) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  return (
    <div className={className}>
      <div className="flex h-2.5 w-full gap-[2px] overflow-hidden rounded-full bg-muted">
        {total > 0
          ? segments
              .filter((s) => s.value > 0)
              .map((s) => <div key={s.label} title={`${s.label}: ${s.value}`} style={{ width: `${(s.value / total) * 100}%`, background: s.color }} />)
          : null}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        {segments.map((s) => (
          <span key={s.label} className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm" style={{ background: s.color }} />
            {s.label} <span className="font-medium text-foreground tabular">{s.value}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
