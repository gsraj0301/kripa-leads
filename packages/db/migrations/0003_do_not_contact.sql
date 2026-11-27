-- Kripa Leads: do-not-contact suppression list, checked at export.
-- Retention: honour deletion requests within 30 days; expires_at is nullable.
CREATE TABLE IF NOT EXISTS do_not_contact (
  company_key TEXT PRIMARY KEY,
  reason TEXT,
  requested_at TEXT NOT NULL,
  requested_by TEXT,
  expires_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_dnc_requested_at ON do_not_contact (requested_at);
CREATE INDEX IF NOT EXISTS idx_dnc_expires_at ON do_not_contact (expires_at);
