CREATE TABLE IF NOT EXISTS qualification_grids (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  segment_ids_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qualification_grids_status ON qualification_grids(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS qualification_grid_reviewers (
  grid_id TEXT NOT NULL REFERENCES qualification_grids(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  added_by TEXT,
  added_at TEXT NOT NULL,
  PRIMARY KEY (grid_id, email)
);
CREATE INDEX IF NOT EXISTS idx_qualification_grid_reviewers_email ON qualification_grid_reviewers(email);

CREATE TABLE IF NOT EXISTS qualification_grid_prospects (
  id TEXT PRIMARY KEY,
  grid_id TEXT NOT NULL REFERENCES qualification_grids(id) ON DELETE CASCADE,
  prospect_id TEXT NOT NULL REFERENCES prospects(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  segment_id TEXT NOT NULL,
  company_key TEXT NOT NULL,
  active_company_key TEXT UNIQUE,
  name TEXT NOT NULL,
  website TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  city TEXT,
  state TEXT,
  stage_key TEXT NOT NULL,
  stage_changed_at TEXT NOT NULL,
  attempts_count INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TEXT,
  last_contact_at TEXT,
  service_interest_json TEXT NOT NULL DEFAULT '[]',
  follow_up_date TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  hidden_reason TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  added_by TEXT,
  added_at TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  removed_at TEXT,
  removed_by TEXT,
  UNIQUE (grid_id, prospect_id)
);
CREATE INDEX IF NOT EXISTS idx_grid_prospects_grid ON qualification_grid_prospects(grid_id, removed_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_grid_prospects_company ON qualification_grid_prospects(company_key, grid_id);
CREATE INDEX IF NOT EXISTS idx_grid_prospects_prospect ON qualification_grid_prospects(prospect_id);
CREATE INDEX IF NOT EXISTS idx_grid_prospects_prospect_company ON qualification_grid_prospects(grid_id, company_key);

CREATE TABLE IF NOT EXISTS qualification_grid_attempts (
  id TEXT PRIMARY KEY,
  grid_id TEXT NOT NULL,
  grid_lead_id TEXT NOT NULL REFERENCES qualification_grid_prospects(id) ON DELETE CASCADE,
  prospect_id TEXT NOT NULL,
  company_key TEXT NOT NULL,
  attempt_date TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('call', 'email')),
  outcome_key TEXT NOT NULL,
  note TEXT,
  actor_email TEXT,
  voided_at TEXT,
  void_reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_grid_attempts_lead ON qualification_grid_attempts(grid_lead_id, attempt_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_grid_attempts_company ON qualification_grid_attempts(company_key, attempt_date DESC);
CREATE INDEX IF NOT EXISTS idx_grid_attempts_period ON qualification_grid_attempts(attempt_date, channel, voided_at);
CREATE INDEX IF NOT EXISTS idx_grid_attempts_prospect ON qualification_grid_attempts(prospect_id);

CREATE TABLE IF NOT EXISTS prospect_snoozes (
  id TEXT PRIMARY KEY,
  company_key TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  snooze_until TEXT NOT NULL,
  source_grid_lead_id TEXT,
  source_attempt_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  lifted_at TEXT,
  lifted_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_prospect_snoozes_company ON prospect_snoozes(company_key, snooze_until DESC);

CREATE TABLE IF NOT EXISTS do_not_contact_requests (
  id TEXT PRIMARY KEY,
  company_key TEXT NOT NULL,
  grid_lead_id TEXT NOT NULL,
  grid_id TEXT NOT NULL,
  prospect_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  attempt_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'dismissed')),
  requested_at TEXT NOT NULL,
  requested_by TEXT,
  resolved_at TEXT,
  resolved_by TEXT,
  resolution_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_dnc_requests_status ON do_not_contact_requests(status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_dnc_requests_company ON do_not_contact_requests(company_key, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dnc_requests_pending_company
  ON do_not_contact_requests(company_key) WHERE status = 'pending';

ALTER TABLE events ADD COLUMN grid_id TEXT;
CREATE INDEX IF NOT EXISTS idx_events_grid ON events(grid_id, created_at DESC);
