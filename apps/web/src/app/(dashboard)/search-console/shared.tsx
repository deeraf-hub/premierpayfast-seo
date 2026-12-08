"use client";

// Helpers shared by the Search Console and Analytics pages.
import { RefreshCw } from "lucide-react";
import { Freshness, SourceBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/primitives";
import { useProjectMutation } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import { fmtDate } from "@/lib/utils";

export interface FreshnessInfo {
  lastSyncAt: string | null;
  latestDataDate?: string | null;
  source: string;
  lastError: string | null;
  note?: string;
}

export interface Unavailable {
  available: false;
  reason: string;
  freshness?: FreshnessInfo;
}

export interface Period {
  startDate: string;
  endDate: string;
}

export interface SyncState {
  running: { startedAt: string; trigger: string } | null;
  lastResult: { finishedAt: string; ok: boolean; error?: string } | null;
}

export interface ModuleStatus {
  configured: boolean;
  property: string | null;
  hasData: boolean;
  available: boolean;
  reason: string | null;
  dataSource: { source: string; lastSyncAt: string | null; lastError: string | null };
  sync: SyncState;
}

export function isUnavailable(x: unknown): x is Unavailable {
  return !!x && typeof x === "object" && (x as { available?: unknown }).available === false;
}

export const RANGE_OPTIONS_GSC = [
  { days: 7, label: "Last 7 days" },
  { days: 28, label: "Last 28 days" },
  { days: 90, label: "Last 90 days" },
  { days: 486, label: "Last 16 months" },
];

export const RANGE_OPTIONS_GA4 = [
  { days: 7, label: "Last 7 days" },
  { days: 28, label: "Last 28 days" },
  { days: 90, label: "Last 90 days" },
  { days: 395, label: "Last 13 months" },
];

export function RangeSelect({ value, onChange, options }: { value: number; onChange: (d: number) => void; options: Array<{ days: number; label: string }> }) {
  return (
    <Select className="w-40" value={String(value)} onChange={(e) => onChange(Number(e.target.value))} aria-label="Date range">
      {options.map((o) => (
        <option key={o.days} value={o.days}>
          {o.label}
        </option>
      ))}
    </Select>
  );
}

export function PeriodLabel({ period, previous }: { period?: Period | null; previous?: Period | null }) {
  if (!period) return null;
  return (
    <span className="text-[11px] text-muted-foreground">
      {fmtDate(period.startDate)} – {fmtDate(period.endDate)}
      {previous ? ` · compared with ${fmtDate(previous.startDate)} – ${fmtDate(previous.endDate)}` : ""}
    </span>
  );
}

/** Sync-now button for writers. `module` is "gsc" or "ga4". */
export function SyncButton({ module, status }: { module: "gsc" | "ga4"; status: ModuleStatus | undefined }) {
  const { can } = useSession();
  const sync = useProjectMutation<Record<string, unknown>>("post", `/${module}/sync`, { success: "Sync started. Data appears when it finishes." });
  if (!can("write")) return null;
  const running = !!status?.sync.running;
  return (
    <Button size="sm" onClick={() => sync.mutate({})} loading={sync.isPending || running} disabled={!status?.configured || running} title={!status?.configured ? "Connect the integration first" : undefined}>
      <RefreshCw /> {running ? "Syncing…" : "Sync now"}
    </Button>
  );
}

export function FreshnessLine({ status }: { status: ModuleStatus | undefined }) {
  if (!status) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <SourceBadge source={status.hasData ? status.dataSource.source || "live" : "none"} />
      {status.property ? <span className="text-[11px] text-muted-foreground">Property: {status.property}</span> : null}
      <Freshness at={status.dataSource.lastSyncAt} label="Last sync" />
      {status.sync.lastResult && !status.sync.lastResult.ok ? <span className="text-[11px] text-destructive">Last sync failed: {status.sync.lastResult.error}</span> : null}
    </div>
  );
}
