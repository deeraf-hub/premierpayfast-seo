/**
 * Core Web Vitals thresholds and classification helpers.
 *
 * Field data (CrUX, real Chrome users, 75th percentile over 28 days) is what
 * Google uses for the page experience signal. Lab data (Lighthouse, one
 * simulated load) is diagnostic only. The two are never mixed: a page "passes"
 * Core Web Vitals only on field data.
 */

export type Rating = "good" | "needs_improvement" | "poor" | "unavailable";

export interface Threshold {
  key: string;
  label: string;
  unit: "ms" | "score";
  good: number;
  poor: number;
  /** Whether the metric is one of the three Core Web Vitals. */
  coreVital: boolean;
  kind: "field" | "lab" | "both";
}

export const THRESHOLDS: Record<string, Threshold> = {
  lcp: { key: "lcp", label: "Largest Contentful Paint", unit: "ms", good: 2500, poor: 4000, coreVital: true, kind: "both" },
  inp: { key: "inp", label: "Interaction to Next Paint", unit: "ms", good: 200, poor: 500, coreVital: true, kind: "field" },
  cls: { key: "cls", label: "Cumulative Layout Shift", unit: "score", good: 0.1, poor: 0.25, coreVital: true, kind: "both" },
  fcp: { key: "fcp", label: "First Contentful Paint", unit: "ms", good: 1800, poor: 3000, coreVital: false, kind: "both" },
  ttfb: { key: "ttfb", label: "Time to First Byte", unit: "ms", good: 800, poor: 1800, coreVital: false, kind: "field" },
  tbt: { key: "tbt", label: "Total Blocking Time (lab only)", unit: "ms", good: 200, poor: 600, coreVital: false, kind: "lab" },
  si: { key: "si", label: "Speed Index (lab only)", unit: "ms", good: 3400, poor: 5800, coreVital: false, kind: "lab" },
};

/** Classify a value against the thresholds (inclusive of the "good" bound, like Google). */
export function classify(metric: keyof typeof THRESHOLDS | string, value: number | null | undefined): Rating {
  const t = THRESHOLDS[metric];
  if (!t || value === null || value === undefined || !Number.isFinite(value)) return "unavailable";
  if (value <= t.good) return "good";
  if (value <= t.poor) return "needs_improvement";
  return "poor";
}

/** Maps CrUX categories (FAST / AVERAGE / SLOW) to ratings. */
export function cruxCategoryToRating(category: string | null | undefined): Rating {
  switch ((category ?? "").toUpperCase()) {
    case "FAST":
      return "good";
    case "AVERAGE":
      return "needs_improvement";
    case "SLOW":
      return "poor";
    default:
      return "unavailable";
  }
}

/** CrUX reports CLS multiplied by 100 (e.g. 5 = 0.05). */
export function normalizeFieldValue(metric: string, percentile: number | null | undefined): number | null {
  if (percentile === null || percentile === undefined || !Number.isFinite(percentile)) return null;
  return metric === "cls" ? percentile / 100 : percentile;
}

export function scoreRating(score: number | null | undefined): Rating {
  if (score === null || score === undefined) return "unavailable";
  if (score >= 90) return "good";
  if (score >= 50) return "needs_improvement";
  return "poor";
}

export interface FieldMetricInput {
  percentile: number;
  category?: string;
}

export interface FieldInput {
  available?: boolean;
  scope?: "url" | "origin" | null;
  overallCategory?: string | null;
  lcp?: FieldMetricInput;
  inp?: FieldMetricInput;
  cls?: FieldMetricInput;
  fcp?: FieldMetricInput;
  ttfb?: FieldMetricInput;
}

export interface LabInput {
  lcpMs: number | null;
  fcpMs: number | null;
  cls: number | null;
  tbtMs: number | null;
  speedIndexMs: number | null;
}

export interface MetricAssessment {
  key: string;
  label: string;
  unit: "ms" | "score";
  coreVital: boolean;
  lab: { value: number | null; rating: Rating } | null;
  field: { value: number | null; rating: Rating } | null;
}

export interface CwvAssessment {
  /** "pass" / "fail" on field data only; "unavailable" when CrUX has no data for the page or origin. */
  fieldStatus: "pass" | "fail" | "unavailable";
  fieldScope: "url" | "origin" | null;
  /** Indicative lab status (LCP + CLS + TBT as INP proxy). Never presented as the CWV assessment. */
  labStatus: "good" | "needs_improvement" | "poor" | "unavailable";
  metrics: MetricAssessment[];
}

function worst(ratings: Rating[]): Rating {
  const known = ratings.filter((r) => r !== "unavailable");
  if (!known.length) return "unavailable";
  if (known.includes("poor")) return "poor";
  if (known.includes("needs_improvement")) return "needs_improvement";
  return "good";
}

export function assessCwv(lab: LabInput | null, field: FieldInput | null): CwvAssessment {
  const fieldAvailable = !!field && field.available !== false && !!(field.lcp || field.inp || field.cls);
  const fv = (k: "lcp" | "inp" | "cls" | "fcp" | "ttfb") => {
    if (!fieldAvailable || !field?.[k]) return null;
    const value = normalizeFieldValue(k, field[k]!.percentile);
    return { value, rating: classify(k, value) };
  };
  const lv = (k: string, value: number | null | undefined) => (lab ? { value: value ?? null, rating: classify(k, value) } : null);

  const metrics: MetricAssessment[] = [
    { ...pick("lcp"), lab: lv("lcp", lab?.lcpMs), field: fv("lcp") },
    { ...pick("inp"), lab: null, field: fv("inp") },
    { ...pick("cls"), lab: lv("cls", lab?.cls), field: fv("cls") },
    { ...pick("fcp"), lab: lv("fcp", lab?.fcpMs), field: fv("fcp") },
    { ...pick("ttfb"), lab: null, field: fv("ttfb") },
    { ...pick("tbt"), lab: lv("tbt", lab?.tbtMs), field: null },
    { ...pick("si"), lab: lv("si", lab?.speedIndexMs), field: null },
  ];

  let fieldStatus: CwvAssessment["fieldStatus"] = "unavailable";
  if (fieldAvailable) {
    // Google: a page passes when the 75th percentile of LCP, INP and CLS are all "good".
    // A metric without enough data does not fail the assessment.
    const core = ["lcp", "inp", "cls"].map((k) => metrics.find((m) => m.key === k)!.field?.rating ?? "unavailable");
    const known = core.filter((r) => r !== "unavailable");
    fieldStatus = known.length === 0 ? "unavailable" : known.every((r) => r === "good") ? "pass" : "fail";
  }
  const labStatus = lab
    ? (worst([classify("lcp", lab.lcpMs), classify("cls", lab.cls), classify("tbt", lab.tbtMs)]) as CwvAssessment["labStatus"])
    : "unavailable";
  return { fieldStatus, fieldScope: fieldAvailable ? (field?.scope ?? null) : null, labStatus, metrics };
}

function pick(key: string) {
  const t = THRESHOLDS[key];
  return { key: t.key, label: t.label, unit: t.unit, coreVital: t.coreVital };
}
