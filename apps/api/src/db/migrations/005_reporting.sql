-- Fork D: backlinks, performance and reports extensions.
-- Portable ALTER TABLE ... ADD COLUMN statements (SQLite and PostgreSQL).

-- Link opportunities: outreach workflow metadata.
ALTER TABLE link_opportunities ADD COLUMN url TEXT;
ALTER TABLE link_opportunities ADD COLUMN target_page TEXT;
ALTER TABLE link_opportunities ADD COLUMN outreach_subject TEXT;
ALTER TABLE link_opportunities ADD COLUMN draft_provider TEXT;
ALTER TABLE link_opportunities ADD COLUMN approved_at TEXT;
ALTER TABLE link_opportunities ADD COLUMN contacted_at TEXT;
ALTER TABLE link_opportunities ADD COLUMN closed_at TEXT;
ALTER TABLE link_opportunities ADD COLUMN created_by INTEGER;
ALTER TABLE link_opportunities ADD COLUMN notes TEXT;
ALTER TABLE link_opportunities ADD COLUMN metrics TEXT NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_link_opportunities_project ON link_opportunities(project_id, status);

CREATE INDEX IF NOT EXISTS idx_backlinks_project ON backlinks(project_id, status);
CREATE INDEX IF NOT EXISTS idx_backlink_snapshots_project ON backlink_snapshots(project_id, check_date);

-- Reports: generation status and error.
ALTER TABLE reports ADD COLUMN status TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE reports ADD COLUMN error TEXT;
CREATE INDEX IF NOT EXISTS idx_reports_project ON reports(project_id, created_at);
