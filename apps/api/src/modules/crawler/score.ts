/**
 * Transparent 0–100 technical SEO health score.
 *
 * Method (documented in the UI as well):
 *  - Issues are grouped into six categories with fixed weights that sum to 100.
 *  - Inside a category every open issue costs `severityWeight × affectedRatio`,
 *    where affectedRatio = pages affected by that issue type ÷ pages crawled
 *    (site-level issues count as affecting every page).
 *  - A category's penalty is capped at 100 %, so a category can at most lose its weight.
 *  - Score = Σ weight × (1 − penalty).
 *
 * The same numbers are stored in `crawls.score_breakdown` so the dashboard can show
 * exactly where points were lost.
 */
import { CATEGORY_LABELS, ISSUE_CATALOG, type IssueCategory, type Severity } from "./catalog.js";

export const CATEGORY_WEIGHTS: Record<IssueCategory, number> = {
  indexability: 25,
  on_page: 20,
  content: 15,
  links: 15,
  technical: 15,
  structured_mobile: 10,
};

export const SEVERITY_WEIGHTS: Record<Severity, number> = {
  critical: 60,
  high: 35,
  medium: 15,
  low: 5,
};

export interface ScoreInputIssue {
  issue_type: string;
  category: IssueCategory;
  severity: Severity;
  url: string | null;
}

export interface CategoryScore {
  category: IssueCategory;
  label: string;
  weight: number;
  penaltyPct: number;
  points: number;
  issues: number;
  byType: Array<{ type: string; severity: Severity; count: number; affectedRatio: number; penalty: number }>;
}

export interface ScoreBreakdown {
  score: number;
  pagesCrawled: number;
  categories: CategoryScore[];
  bySeverity: Record<Severity, number>;
  method: string;
}

export function computeHealthScore(issues: ScoreInputIssue[], pagesCrawled: number): ScoreBreakdown {
  const pages = Math.max(1, pagesCrawled);
  const bySeverity: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  type Entry = { severity: Severity; urls: Set<string>; count: number };
  const grouped = new Map<IssueCategory, Map<string, Entry>>();
  const rank = (s: Severity) => ["critical", "high", "medium", "low"].indexOf(s);

  for (const issue of issues) {
    bySeverity[issue.severity] = (bySeverity[issue.severity] ?? 0) + 1;
    const cat: Map<string, Entry> = grouped.get(issue.category) ?? new Map<string, Entry>();
    grouped.set(issue.category, cat);
    const entry: Entry = cat.get(issue.issue_type) ?? { severity: issue.severity, urls: new Set<string>(), count: 0 };
    entry.count += 1;
    entry.urls.add(issue.url ?? "__site__");
    // An issue type can carry different severities per URL; score it at its worst.
    if (rank(issue.severity) < rank(entry.severity)) entry.severity = issue.severity;
    cat.set(issue.issue_type, entry);
  }

  const categories: CategoryScore[] = [];
  let score = 0;
  for (const category of Object.keys(CATEGORY_WEIGHTS) as IssueCategory[]) {
    const weight = CATEGORY_WEIGHTS[category];
    const types: Map<string, Entry> = grouped.get(category) ?? new Map<string, Entry>();
    let penalty = 0;
    const byType: CategoryScore["byType"] = [];
    let issueCount = 0;
    for (const [type, entry] of types) {
      const def = ISSUE_CATALOG[type];
      const siteLevel = def?.siteLevel || entry.urls.has("__site__");
      const affectedRatio = siteLevel ? 1 : Math.min(1, entry.urls.size / pages);
      const p = SEVERITY_WEIGHTS[entry.severity] * affectedRatio;
      penalty += p;
      issueCount += entry.count;
      byType.push({ type, severity: entry.severity, count: entry.count, affectedRatio: round(affectedRatio, 3), penalty: round(p, 2) });
    }
    const penaltyPct = Math.min(100, penalty);
    const points = weight * (1 - penaltyPct / 100);
    score += points;
    byType.sort((a, b) => b.penalty - a.penalty);
    categories.push({
      category,
      label: CATEGORY_LABELS[category],
      weight,
      penaltyPct: round(penaltyPct, 1),
      points: round(points, 1),
      issues: issueCount,
      byType,
    });
  }

  return {
    score: Math.round(Math.max(0, Math.min(100, score))),
    pagesCrawled,
    categories,
    bySeverity,
    method:
      "Score = Σ category weight × (1 − penalty). Penalty per issue type = severity weight (critical 60, high 35, medium 15, low 5) × share of crawled pages affected; site-level issues affect all pages. Category penalty capped at 100%.",
  };
}

export function scoreGrade(score: number): { grade: string; label: string } {
  if (score >= 90) return { grade: "A", label: "Excellent" };
  if (score >= 75) return { grade: "B", label: "Good" };
  if (score >= 60) return { grade: "C", label: "Needs work" };
  if (score >= 40) return { grade: "D", label: "Poor" };
  return { grade: "E", label: "Critical" };
}

function round(n: number, d: number): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}
