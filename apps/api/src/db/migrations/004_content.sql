-- Content intelligence: edit history and review trail for generated content.
-- Every create, edit and status change of a content item writes one row, so reviewers can
-- see exactly what was generated, what humans changed and who approved it.

CREATE TABLE IF NOT EXISTS content_versions (
  id {{PK}},
  project_id INTEGER NOT NULL,
  content_item_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  meta TEXT NOT NULL DEFAULT '{}',
  note TEXT,
  user_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_content_versions_item ON content_versions(content_item_id, version);
