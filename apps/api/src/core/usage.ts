import { config } from "../config.js";
import type { Db } from "../db/index.js";
import { dateInTz, parseJson, upsert } from "../db/helpers.js";
import { budgetExceeded } from "./errors.js";

export type PaidProvider = "dataforseo" | "gemini" | "psi" | "gsc" | "ga4" | "openai" | "anthropic";

export interface Budgets {
  dataforseo: number;
  gemini: number;
  [k: string]: number;
}

export async function getBudgets(db: Db, projectId: number): Promise<Budgets> {
  const row = await db.get<{ settings: string }>("SELECT settings FROM projects WHERE id = ?", [projectId]);
  const settings = parseJson<{ budgets?: Partial<Budgets> }>(row?.settings, {});
  return {
    dataforseo: settings.budgets?.dataforseo ?? config.BUDGET_DATAFORSEO_USD,
    gemini: settings.budgets?.gemini ?? config.BUDGET_GEMINI_USD,
    ...(settings.budgets ?? {}),
  } as Budgets;
}

export async function recordUsage(
  db: Db,
  projectId: number,
  provider: PaidProvider | string,
  calls = 1,
  units = 0,
  costUsd = 0,
): Promise<void> {
  const date = dateInTz(new Date(), "UTC");
  const existing = await db.get<{ calls: number; units: number; cost_usd: number }>(
    "SELECT calls, units, cost_usd FROM api_usage WHERE project_id = ? AND provider = ? AND date = ?",
    [projectId, provider, date],
  );
  await upsert(
    db,
    "api_usage",
    {
      project_id: projectId,
      provider,
      date,
      calls: (existing?.calls ?? 0) + calls,
      units: (existing?.units ?? 0) + units,
      cost_usd: Number(existing?.cost_usd ?? 0) + costUsd,
    },
    ["project_id", "provider", "date"],
  );
}

export async function getMonthlySpend(db: Db, projectId: number, provider: string): Promise<number> {
  const monthPrefix = dateInTz(new Date(), "UTC").slice(0, 7);
  const row = await db.get<{ s: number }>(
    "SELECT COALESCE(SUM(cost_usd), 0) AS s FROM api_usage WHERE project_id = ? AND provider = ? AND date LIKE ?",
    [projectId, provider, `${monthPrefix}-%`],
  );
  return Number(row?.s ?? 0);
}

/** Throws when the month-to-date spend has reached the configured cap. */
export async function assertBudget(db: Db, projectId: number, provider: "dataforseo" | "gemini"): Promise<void> {
  const budgets = await getBudgets(db, projectId);
  const limit = budgets[provider];
  if (!limit || limit <= 0) return;
  const spent = await getMonthlySpend(db, projectId, provider);
  if (spent >= limit) throw budgetExceeded(provider);
}

export async function usageSummary(db: Db, projectId: number) {
  const monthPrefix = dateInTz(new Date(), "UTC").slice(0, 7);
  const rows = await db.all<{ provider: string; calls: number; units: number; cost: number }>(
    `SELECT provider, SUM(calls) AS calls, SUM(units) AS units, SUM(cost_usd) AS cost
     FROM api_usage WHERE project_id = ? AND date LIKE ? GROUP BY provider`,
    [projectId, `${monthPrefix}-%`],
  );
  const budgets = await getBudgets(db, projectId);
  return rows.map((r) => ({
    provider: r.provider,
    calls: Number(r.calls),
    units: Number(r.units),
    costUsd: Number(r.cost),
    budgetUsd: budgets[r.provider] ?? null,
  }));
}
