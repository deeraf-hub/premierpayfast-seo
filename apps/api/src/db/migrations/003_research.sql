-- 003: keyword research, rank tracking, competitor intelligence and product SEO additions.

-- Where each keyword field came from, so the UI can label data honestly.
ALTER TABLE keywords ADD COLUMN intent_source TEXT;
ALTER TABLE keywords ADD COLUMN position_source TEXT;
ALTER TABLE keywords ADD COLUMN last_enriched_at TEXT;
ALTER TABLE keywords ADD COLUMN last_rank_check_at TEXT;

-- Competitor domains must be verified by a person before paid analysis runs.
ALTER TABLE competitors ADD COLUMN verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE competitors ADD COLUMN verified_at TEXT;
ALTER TABLE competitors ADD COLUMN verified_by INTEGER;
ALTER TABLE competitors ADD COLUMN serp_overlap INTEGER;

-- Product strategy approval trail.
ALTER TABLE product_strategies ADD COLUMN approved_by INTEGER;
ALTER TABLE product_strategies ADD COLUMN approved_at TEXT;

-- History of domain-level metrics (our domain and competitors) from DataForSEO.
CREATE TABLE IF NOT EXISTS domain_snapshots (
  id {{PK}},
  project_id INTEGER NOT NULL,
  domain TEXT NOT NULL,
  competitor_id INTEGER,
  is_own INTEGER NOT NULL DEFAULT 0,
  metrics TEXT NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT 'dataforseo',
  checked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_domain_snapshots ON domain_snapshots(project_id, domain, checked_at);

-- Our own ranked keywords from DataForSEO (used for gap analysis).
CREATE TABLE IF NOT EXISTS own_ranked_keywords (
  id {{PK}},
  project_id INTEGER NOT NULL,
  keyword TEXT NOT NULL,
  position REAL,
  url TEXT,
  volume INTEGER,
  source TEXT NOT NULL DEFAULT 'dataforseo',
  checked_at TEXT NOT NULL,
  UNIQUE(project_id, keyword)
);
