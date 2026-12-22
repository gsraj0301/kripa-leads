-- Add `mode` column to runs so a run can be tagged demo or full.
-- Demo tier runs within the Workers Free subrequest cap (50 external per Workflow instance);
-- full tier requires Workers Paid.
ALTER TABLE runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'full';
