-- Premier PayFast SEO Intelligence - initial schema
-- Portable SQL for SQLite and PostgreSQL. {{PK}} is replaced per dialect.
-- Booleans are INTEGER 0/1, JSON is stored as TEXT, timestamps are ISO-8601 TEXT.

CREATE TABLE IF NOT EXISTS projects (
  id {{PK}},
  name TEXT NOT NULL,
  domain TEXT NOT NULL,
  base_url TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Karachi',
  brand_terms TEXT NOT NULL DEFAULT '[]',
  settings TEXT NOT NULL DEFAULT '{}',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id {{PK}},
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer',
  team TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id {{PK}},
  user_id INTEGER,
  project_id INTEGER,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  details TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);

CREATE TABLE IF NOT EXISTS integrations (
  id {{PK}},
  project_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  config_encrypted TEXT,
  config_public TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'not_configured',
  last_tested_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, provider)
);

CREATE TABLE IF NOT EXISTS api_usage (
  id {{PK}},
  project_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  date TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  units INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  UNIQUE(project_id, provider, date)
);

-- Tracks the freshness and origin (live / demo / none) of each module's data.
CREATE TABLE IF NOT EXISTS data_sources (
  id {{PK}},
  project_id INTEGER NOT NULL,
  module TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'none',
  last_sync_at TEXT,
  last_error TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  UNIQUE(project_id, module)
);

-- ---------------------------------------------------------------- crawler
CREATE TABLE IF NOT EXISTS crawls (
  id {{PK}},
  project_id INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  mode TEXT NOT NULL DEFAULT 'full',
  started_at TEXT,
  finished_at TEXT,
  pages_crawled INTEGER NOT NULL DEFAULT 0,
  urls_discovered INTEGER NOT NULL DEFAULT 0,
  issues_count INTEGER NOT NULL DEFAULT 0,
  health_score REAL,
  score_breakdown TEXT,
  summary TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  triggered_by TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_crawls_project ON crawls(project_id, created_at);

CREATE TABLE IF NOT EXISTS pages (
  id {{PK}},
  crawl_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  normalized_url TEXT NOT NULL,
  final_url TEXT,
  status_code INTEGER,
  redirect_chain TEXT,
  content_type TEXT,
  title TEXT,
  title_length INTEGER NOT NULL DEFAULT 0,
  title_count INTEGER NOT NULL DEFAULT 0,
  meta_description TEXT,
  meta_description_length INTEGER NOT NULL DEFAULT 0,
  meta_description_count INTEGER NOT NULL DEFAULT 0,
  canonical TEXT,
  canonical_count INTEGER NOT NULL DEFAULT 0,
  meta_robots TEXT,
  x_robots_tag TEXT,
  h1 TEXT NOT NULL DEFAULT '[]',
  h2 TEXT NOT NULL DEFAULT '[]',
  heading_outline TEXT NOT NULL DEFAULT '[]',
  word_count INTEGER NOT NULL DEFAULT 0,
  text_hash TEXT,
  images_total INTEGER NOT NULL DEFAULT 0,
  images_missing_alt TEXT NOT NULL DEFAULT '[]',
  images_large TEXT NOT NULL DEFAULT '[]',
  internal_links TEXT NOT NULL DEFAULT '[]',
  external_links TEXT NOT NULL DEFAULT '[]',
  inlinks_count INTEGER NOT NULL DEFAULT 0,
  depth INTEGER NOT NULL DEFAULT 0,
  response_ms INTEGER,
  bytes INTEGER,
  json_ld TEXT NOT NULL DEFAULT '[]',
  hreflang TEXT NOT NULL DEFAULT '[]',
  viewport TEXT,
  lang TEXT,
  og_tags TEXT NOT NULL DEFAULT '{}',
  is_indexable INTEGER NOT NULL DEFAULT 1,
  indexability_reason TEXT,
  in_sitemap INTEGER NOT NULL DEFAULT 0,
  found_via TEXT,
  spelling TEXT NOT NULL DEFAULT '[]',
  flags TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pages_crawl ON pages(crawl_id);
CREATE INDEX IF NOT EXISTS idx_pages_project_url ON pages(project_id, normalized_url);

CREATE TABLE IF NOT EXISTS links (
  id {{PK}},
  crawl_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  from_url TEXT NOT NULL,
  to_url TEXT NOT NULL,
  anchor TEXT,
  rel TEXT,
  is_internal INTEGER NOT NULL DEFAULT 1,
  status_code INTEGER,
  final_url TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_links_crawl ON links(crawl_id);
CREATE INDEX IF NOT EXISTS idx_links_to ON links(crawl_id, to_url);

CREATE TABLE IF NOT EXISTS issues (
  id {{PK}},
  project_id INTEGER NOT NULL,
  crawl_id INTEGER,
  issue_type TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL,
  url TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '{}',
  impact TEXT,
  recommendation TEXT,
  effort TEXT,
  suggested_fix TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  fingerprint TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  resolved_at TEXT,
  task_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_issues_project ON issues(project_id, status, severity);

-- ---------------------------------------------------------------- keywords & ranks
CREATE TABLE IF NOT EXISTS keyword_clusters (
  id {{PK}},
  project_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  product TEXT,
  description TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, name)
);

CREATE TABLE IF NOT EXISTS keywords (
  id {{PK}},
  project_id INTEGER NOT NULL,
  keyword TEXT NOT NULL,
  intent TEXT,
  volume INTEGER,
  difficulty REAL,
  cpc REAL,
  competition REAL,
  volume_source TEXT,
  cluster_id INTEGER,
  product TEXT,
  target_url TEXT,
  recommended_url TEXT,
  business_relevance INTEGER,
  opportunity_score REAL,
  priority TEXT,
  is_tracked INTEGER NOT NULL DEFAULT 0,
  is_branded INTEGER NOT NULL DEFAULT 0,
  is_seed INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  notes TEXT,
  current_position REAL,
  current_url TEXT,
  previous_position REAL,
  gsc_clicks INTEGER,
  gsc_impressions INTEGER,
  gsc_ctr REAL,
  gsc_position REAL,
  location_code INTEGER NOT NULL DEFAULT 2586,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, keyword)
);
CREATE INDEX IF NOT EXISTS idx_keywords_project ON keywords(project_id, is_tracked);

CREATE TABLE IF NOT EXISTS rank_snapshots (
  id {{PK}},
  project_id INTEGER NOT NULL,
  keyword_id INTEGER NOT NULL,
  checked_at TEXT NOT NULL,
  check_date TEXT NOT NULL,
  position REAL,
  url TEXT,
  source TEXT NOT NULL,
  device TEXT NOT NULL DEFAULT 'desktop',
  location TEXT NOT NULL DEFAULT 'Pakistan',
  serp_features TEXT NOT NULL DEFAULT '[]',
  competitors TEXT NOT NULL DEFAULT '[]',
  UNIQUE(keyword_id, check_date, source, device)
);
CREATE INDEX IF NOT EXISTS idx_rank_snapshots_kw ON rank_snapshots(keyword_id, check_date);

-- ---------------------------------------------------------------- competitors
CREATE TABLE IF NOT EXISTS competitors (
  id {{PK}},
  project_id INTEGER NOT NULL,
  domain TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'commercial',
  notes TEXT,
  metrics TEXT NOT NULL DEFAULT '{}',
  metrics_source TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  last_analyzed_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, domain)
);

CREATE TABLE IF NOT EXISTS competitor_keywords (
  id {{PK}},
  project_id INTEGER NOT NULL,
  competitor_id INTEGER NOT NULL,
  keyword TEXT NOT NULL,
  position REAL,
  url TEXT,
  volume INTEGER,
  our_position REAL,
  our_url TEXT,
  gap_type TEXT,
  source TEXT NOT NULL DEFAULT 'dataforseo',
  checked_at TEXT NOT NULL,
  UNIQUE(competitor_id, keyword)
);

-- ---------------------------------------------------------------- Google Search Console
CREATE TABLE IF NOT EXISTS gsc_daily (
  id {{PK}},
  project_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  dimension_type TEXT NOT NULL,
  key1 TEXT NOT NULL DEFAULT '',
  key2 TEXT NOT NULL DEFAULT '',
  clicks INTEGER NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  ctr REAL NOT NULL DEFAULT 0,
  position REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'live',
  UNIQUE(project_id, date, dimension_type, key1, key2)
);
CREATE INDEX IF NOT EXISTS idx_gsc_daily_lookup ON gsc_daily(project_id, dimension_type, date);

CREATE TABLE IF NOT EXISTS gsc_sitemaps (
  id {{PK}},
  project_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  last_submitted TEXT,
  last_downloaded TEXT,
  is_pending INTEGER NOT NULL DEFAULT 0,
  warnings INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  type TEXT,
  contents TEXT NOT NULL DEFAULT '[]',
  synced_at TEXT NOT NULL,
  UNIQUE(project_id, path)
);

CREATE TABLE IF NOT EXISTS gsc_url_inspections (
  id {{PK}},
  project_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  verdict TEXT,
  coverage_state TEXT,
  indexing_state TEXT,
  robots_state TEXT,
  last_crawl_time TEXT,
  google_canonical TEXT,
  user_canonical TEXT,
  mobile_verdict TEXT,
  rich_results TEXT,
  raw TEXT,
  inspected_at TEXT NOT NULL,
  UNIQUE(project_id, url)
);

-- ---------------------------------------------------------------- Google Analytics 4
CREATE TABLE IF NOT EXISTS ga4_daily (
  id {{PK}},
  project_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  dimension_type TEXT NOT NULL,
  key1 TEXT NOT NULL DEFAULT '',
  key2 TEXT NOT NULL DEFAULT '',
  sessions INTEGER NOT NULL DEFAULT 0,
  active_users INTEGER NOT NULL DEFAULT 0,
  new_users INTEGER NOT NULL DEFAULT 0,
  engaged_sessions INTEGER NOT NULL DEFAULT 0,
  engagement_rate REAL NOT NULL DEFAULT 0,
  avg_engagement_time REAL NOT NULL DEFAULT 0,
  key_events INTEGER NOT NULL DEFAULT 0,
  event_count INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'live',
  UNIQUE(project_id, date, dimension_type, key1, key2)
);
CREATE INDEX IF NOT EXISTS idx_ga4_daily_lookup ON ga4_daily(project_id, dimension_type, date);

CREATE TABLE IF NOT EXISTS ga4_event_mappings (
  id {{PK}},
  project_id INTEGER NOT NULL,
  event_name TEXT NOT NULL,
  business_objective TEXT NOT NULL,
  label TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, event_name)
);

-- ---------------------------------------------------------------- product SEO
CREATE TABLE IF NOT EXISTS product_strategies (
  id {{PK}},
  project_id INTEGER NOT NULL,
  product_key TEXT NOT NULL,
  product_name TEXT NOT NULL,
  page_url TEXT,
  strategy TEXT NOT NULL DEFAULT '{}',
  verified_claims TEXT NOT NULL DEFAULT '[]',
  generated_by TEXT NOT NULL DEFAULT 'research',
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, product_key)
);

-- ---------------------------------------------------------------- content
CREATE TABLE IF NOT EXISTS content_items (
  id {{PK}},
  project_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  target_keyword TEXT,
  intent TEXT,
  audience TEXT,
  product TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  body TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  provider TEXT,
  created_by INTEGER,
  approved_by INTEGER,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_content_items_project ON content_items(project_id, type, status);

CREATE TABLE IF NOT EXISTS calendar_items (
  id {{PK}},
  project_id INTEGER NOT NULL,
  publish_date TEXT NOT NULL,
  title TEXT NOT NULL,
  target_keyword TEXT,
  intent TEXT,
  product TEXT,
  format TEXT NOT NULL DEFAULT 'blog',
  outline TEXT,
  priority TEXT NOT NULL DEFAULT 'medium',
  assignee_id INTEGER,
  assignee_team TEXT,
  review_status TEXT NOT NULL DEFAULT 'not_started',
  publish_status TEXT NOT NULL DEFAULT 'planned',
  content_item_id INTEGER,
  notes TEXT,
  generated_by TEXT NOT NULL DEFAULT 'planner',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calendar_items_project ON calendar_items(project_id, publish_date);

-- ---------------------------------------------------------------- backlinks
CREATE TABLE IF NOT EXISTS backlink_snapshots (
  id {{PK}},
  project_id INTEGER NOT NULL,
  target TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  check_date TEXT NOT NULL,
  total_backlinks INTEGER,
  referring_domains INTEGER,
  new_backlinks INTEGER,
  lost_backlinks INTEGER,
  broken_backlinks INTEGER,
  dofollow INTEGER,
  domain_rank REAL,
  anchors TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL,
  UNIQUE(project_id, target, check_date, source)
);

CREATE TABLE IF NOT EXISTS backlinks (
  id {{PK}},
  project_id INTEGER NOT NULL,
  source_url TEXT NOT NULL,
  source_domain TEXT NOT NULL,
  target_url TEXT NOT NULL,
  anchor TEXT,
  domain_rank REAL,
  is_dofollow INTEGER NOT NULL DEFAULT 1,
  first_seen TEXT,
  last_seen TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  source TEXT NOT NULL DEFAULT 'dataforseo',
  UNIQUE(project_id, source_url, target_url)
);

CREATE TABLE IF NOT EXISTS link_opportunities (
  id {{PK}},
  project_id INTEGER NOT NULL,
  domain TEXT NOT NULL,
  name TEXT,
  type TEXT NOT NULL,
  rationale TEXT,
  contact_hint TEXT,
  status TEXT NOT NULL DEFAULT 'identified',
  outreach_draft TEXT,
  approved_by INTEGER,
  source TEXT NOT NULL DEFAULT 'research',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- performance
CREATE TABLE IF NOT EXISTS performance_runs (
  id {{PK}},
  project_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  strategy TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  performance_score REAL,
  accessibility_score REAL,
  best_practices_score REAL,
  seo_score REAL,
  lcp_ms REAL,
  fcp_ms REAL,
  cls REAL,
  tbt_ms REAL,
  speed_index_ms REAL,
  tti_ms REAL,
  field_data TEXT,
  opportunities TEXT NOT NULL DEFAULT '[]',
  diagnostics TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'psi',
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_performance_runs_project ON performance_runs(project_id, url, strategy, checked_at);

-- ---------------------------------------------------------------- AI search visibility
CREATE TABLE IF NOT EXISTS ai_questions (
  id {{PK}},
  project_id INTEGER NOT NULL,
  question TEXT NOT NULL,
  category TEXT,
  product TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_visibility_checks (
  id {{PK}},
  project_id INTEGER NOT NULL,
  question_id INTEGER NOT NULL,
  engine TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  brand_mentioned INTEGER NOT NULL DEFAULT 0,
  brand_cited INTEGER NOT NULL DEFAULT 0,
  cited_urls TEXT NOT NULL DEFAULT '[]',
  competitors_mentioned TEXT NOT NULL DEFAULT '[]',
  response_excerpt TEXT,
  method TEXT NOT NULL DEFAULT 'sampled',
  notes TEXT
);

CREATE TABLE IF NOT EXISTS ai_entity_checks (
  id {{PK}},
  project_id INTEGER NOT NULL,
  check_key TEXT NOT NULL,
  label TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  evidence TEXT NOT NULL DEFAULT '{}',
  checked_at TEXT NOT NULL,
  UNIQUE(project_id, check_key)
);

-- ---------------------------------------------------------------- assistant
CREATE TABLE IF NOT EXISTS assistant_messages (
  id {{PK}},
  project_id INTEGER NOT NULL,
  user_id INTEGER,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '[]',
  mode TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assistant_conv ON assistant_messages(project_id, conversation_id, created_at);

-- ---------------------------------------------------------------- tasks
CREATE TABLE IF NOT EXISTS tasks (
  id {{PK}},
  project_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  priority TEXT NOT NULL DEFAULT 'medium',
  due_date TEXT,
  assignee_id INTEGER,
  team TEXT,
  status TEXT NOT NULL DEFAULT 'todo',
  approval_status TEXT NOT NULL DEFAULT 'not_required',
  source_type TEXT NOT NULL DEFAULT 'manual',
  source_id TEXT,
  evidence TEXT NOT NULL DEFAULT '{}',
  recommended_fix TEXT,
  url TEXT,
  created_by INTEGER,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_source ON tasks(project_id, source_type, source_id);

CREATE TABLE IF NOT EXISTS task_comments (
  id {{PK}},
  task_id INTEGER NOT NULL,
  user_id INTEGER,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_history (
  id {{PK}},
  task_id INTEGER NOT NULL,
  user_id INTEGER,
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  created_at TEXT NOT NULL
);

-- ---------------------------------------------------------------- automation
CREATE TABLE IF NOT EXISTS jobs (
  id {{PK}},
  project_id INTEGER NOT NULL,
  job_key TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  schedule_cron TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Karachi',
  is_enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_status TEXT,
  next_run_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, job_key)
);

CREATE TABLE IF NOT EXISTS job_runs (
  id {{PK}},
  project_id INTEGER NOT NULL,
  job_key TEXT NOT NULL,
  trigger TEXT NOT NULL DEFAULT 'schedule',
  status TEXT NOT NULL DEFAULT 'running',
  attempt INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  log TEXT NOT NULL DEFAULT '',
  steps TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  stats TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_job_runs_project ON job_runs(project_id, job_key, started_at);

CREATE TABLE IF NOT EXISTS notifications (
  id {{PK}},
  project_id INTEGER NOT NULL,
  channel TEXT NOT NULL,
  recipient TEXT,
  subject TEXT NOT NULL,
  body TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

-- ---------------------------------------------------------------- reports & recommendations
CREATE TABLE IF NOT EXISTS reports (
  id {{PK}},
  project_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  period_start TEXT,
  period_end TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  files TEXT NOT NULL DEFAULT '{}',
  created_by INTEGER,
  generated_by TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recommendations (
  id {{PK}},
  project_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  module TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT,
  evidence TEXT NOT NULL DEFAULT '{}',
  priority TEXT NOT NULL DEFAULT 'medium',
  expected_impact TEXT,
  confidence TEXT NOT NULL DEFAULT 'verified',
  status TEXT NOT NULL DEFAULT 'open',
  fingerprint TEXT NOT NULL,
  task_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_id, fingerprint)
);
CREATE INDEX IF NOT EXISTS idx_recommendations_project ON recommendations(project_id, status, priority);
