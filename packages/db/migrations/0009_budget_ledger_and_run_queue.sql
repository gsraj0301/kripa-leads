-- Kripa Leads: UTC-day Geoapify budget ledger, per-run holds, and automatic retry queue.
CREATE TABLE IF NOT EXISTS daily_budget_ledger (
  day TEXT PRIMARY KEY,
  used INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS run_budget_holds (
  run_id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_run_budget_holds_day ON run_budget_holds(day);

-- Planned runs reserve worst-case credits. Actual spend reduces the hold; the
-- remaining hold is released when the run finishes or fails.
ALTER TABLE runs ADD COLUMN queued_at TEXT;
ALTER TABLE runs ADD COLUMN queue_next_attempt_at TEXT;
ALTER TABLE runs ADD COLUMN queue_required_credits INTEGER;
ALTER TABLE runs ADD COLUMN queue_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN queue_last_error TEXT;
ALTER TABLE runs ADD COLUMN paused_until TEXT;
ALTER TABLE runs ADD COLUMN pause_reason TEXT;
