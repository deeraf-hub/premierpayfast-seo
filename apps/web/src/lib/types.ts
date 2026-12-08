// Shared DTO types mirroring the API responses.

export type Role = "admin" | "manager" | "seo" | "content" | "developer" | "designer" | "viewer";
export type Severity = "critical" | "high" | "medium" | "low";
export type SourceKind = "live" | "demo" | "none" | "partial";

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
  team: string | null;
  mustChangePassword?: boolean;
  lastLoginAt?: string | null;
  isActive?: boolean;
}

export interface Project {
  id: number;
  name: string;
  domain: string;
  baseUrl: string;
  timezone: string;
  brandTerms: string[];
  settings: Record<string, unknown>;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DataSourceState {
  module: string;
  source: SourceKind;
  lastSyncAt: string | null;
  lastError: string | null;
  meta: Record<string, unknown>;
}

export interface Issue {
  id: number;
  project_id: number;
  crawl_id: number | null;
  issue_type: string;
  category: string;
  severity: Severity;
  url: string | null;
  title: string;
  description: string;
  evidence: Record<string, unknown>;
  impact: string | null;
  recommendation: string | null;
  effort: string | null;
  suggested_fix: string | null;
  status: "open" | "in_progress" | "resolved" | "ignored";
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
  task_id: number | null;
}

export interface Task {
  id: number;
  projectId: number;
  title: string;
  description: string | null;
  priority: Severity;
  dueDate: string | null;
  assigneeId: number | null;
  assigneeName: string | null;
  team: string | null;
  status: "todo" | "in_progress" | "review" | "approved" | "done" | "rejected";
  approvalStatus: "not_required" | "pending" | "approved" | "rejected";
  sourceType: string | null;
  sourceId: string | number | null;
  evidence: Record<string, unknown>;
  recommendedFix: string | null;
  url: string | null;
  createdBy: number | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  commentsCount: number;
}

export interface Recommendation {
  id: number;
  source: string;
  module: string;
  title: string;
  detail: string | null;
  evidence: Record<string, unknown>;
  priority: Severity;
  expected_impact: string | null;
  confidence: string;
  status: string;
  task_id?: number | null;
  created_at?: string;
  updated_at?: string;
}

export interface JobRun {
  id: number;
  project_id: number;
  job_key: string;
  trigger: string;
  status: "running" | "success" | "failed" | "skipped" | string;
  attempt?: number;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  error: string | null;
  log?: string;
  steps?: Array<{ name: string; status: string; detail?: string; at?: string }>;
  stats: Record<string, unknown>;
}

export interface Job {
  id: number;
  key: string;
  name: string;
  description: string;
  cron: string;
  humanSchedule: string;
  timezone: string;
  isEnabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  nextRunAt: string | null;
  group: string;
  providers: string[];
  retries: number;
  hasHandler: boolean;
  isRunning: boolean;
  lastRun: JobRun | null;
}

export interface ProviderField {
  key: string;
  label: string;
  type: "text" | "password" | "textarea" | "select" | "url" | "number" | "checkbox";
  required?: boolean;
  isPublic?: boolean;
  help?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  default?: string | number | boolean;
}

export interface ProviderDef {
  key: string;
  name: string;
  category: string;
  description: string;
  docsUrl: string;
  fields: ProviderField[];
  usedBy: string[];
  maturity: "full" | "partial" | "stored";
  setupSteps: string[];
}

export interface IntegrationState {
  provider: string;
  status: "not_configured" | "configured" | "connected" | "error" | "env";
  lastTestedAt: string | null;
  lastError: string | null;
  updatedAt: string | null;
  display: Record<string, unknown>;
  definition: ProviderDef;
}

/** Common "data unavailable" envelope returned by modules without data. */
export interface Unavailable {
  available: false;
  reason: string;
}
