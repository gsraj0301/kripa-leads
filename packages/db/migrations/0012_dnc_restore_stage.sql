ALTER TABLE do_not_contact_requests ADD COLUMN previous_stage_key TEXT NOT NULL DEFAULT 'not_contacted';
ALTER TABLE do_not_contact_requests ADD COLUMN previous_stage_changed_at TEXT NOT NULL DEFAULT '';
