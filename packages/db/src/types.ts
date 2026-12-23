export interface SettingsRow {
  id: number;
  config_json: string;
  config_version: number;
  approved: number;
  provisional: number;
  provisional_reason: string | null;
  updated_at: string;
  updated_by: string;
}

export interface RunRow {
  id: string;
  area_text: string;
  resolved_place_id: string | null;
  resolved_label: string | null;
  segment_ids_json: string;
  include_previously_delivered: number;
  mode: string;
  plan_json: string;
  segments_snapshot_json: string;
  scoring_snapshot_json: string;
  scoring_config_version: number;
  status: string;
  counts_json: string;
  queued_at: string | null;
  queue_next_attempt_at: string | null;
  queue_required_credits: number | null;
  queue_attempts: number;
  queue_last_error: string | null;
  paused_until: string | null;
  pause_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProspectRow {
  id: string;
  run_id: string;
  segment_id: string;
  source: string;
  source_id: string | null;
  category: string | null;
  company_key: string;
  name: string;
  website: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  postcode: string | null;
  latitude: number | null;
  longitude: number | null;
  fit_score: number | null;
  fit_band: string | null;
  contactability_score: number | null;
  contactability_band: string | null;
  tags_json: string;
  facts_json: string;
  raw_json: string;
  score_explain_json: string;
  needs_manual_contact_research: number;
  provenance_json: string;
  enrichment_json: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface DeliveryRow {
  company_key: string;
  name: string;
  domain: string | null;
  first_run_id: string;
  first_delivered_at: string;
  last_delivered_at: string;
  export_count: number;
}

export interface EventRow {
  id: string;
  run_id: string | null;
  prospect_id: string | null;
  event_type: string;
  payload_json: string;
  actor_email: string | null;
  grid_id: string | null;
  created_at: string;
}

export interface ExportRow {
  id: string;
  run_id: string;
  row_count: number;
  filename: string;
  filters_json: string;
  actor_email: string;
  created_at: string;
}

export interface DailyBudgetLedgerRow {
  day: string;
  used: number;
  updated_at: string;
}

export interface RunBudgetHoldRow {
  run_id: string;
  day: string;
  amount: number;
  created_at: string;
  updated_at: string;
}

export interface QualificationGridRow {
  id: string;
  name: string;
  description: string;
  segment_ids_json: string;
  status: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface QualificationGridReviewerRow {
  grid_id: string;
  email: string;
  added_by: string | null;
  added_at: string;
}

export interface QualificationGridProspectRow {
  id: string;
  grid_id: string;
  prospect_id: string;
  run_id: string;
  segment_id: string;
  company_key: string;
  active_company_key: string | null;
  name: string;
  website: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  stage_key: string;
  stage_changed_at: string;
  attempts_count: number;
  last_attempt_at: string | null;
  last_contact_at: string | null;
  service_interest_json: string;
  follow_up_date: string | null;
  hidden: number;
  hidden_reason: string | null;
  revision: number;
  added_by: string | null;
  added_at: string;
  updated_by: string | null;
  updated_at: string;
  removed_at: string | null;
  removed_by: string | null;
}

export interface QualificationGridAttemptRow {
  id: string;
  grid_id: string;
  grid_lead_id: string;
  prospect_id: string;
  company_key: string;
  attempt_date: string;
  channel: string;
  outcome_key: string;
  note: string | null;
  actor_email: string | null;
  voided_at: string | null;
  void_reason: string | null;
  created_at: string;
}

export interface ProspectSnoozeRow {
  id: string;
  company_key: string;
  starts_at: string;
  snooze_until: string;
  source_grid_lead_id: string | null;
  source_attempt_id: string | null;
  created_by: string | null;
  created_at: string;
  lifted_at: string | null;
  lifted_by: string | null;
}

export interface DoNotContactRequestRow {
  id: string;
  company_key: string;
  grid_lead_id: string;
  grid_id: string;
  prospect_id: string;
  attempt_id: string;
  attempt_date: string;
  status: string;
  requested_at: string;
  requested_by: string | null;
  resolved_at: string | null;
  resolved_by: string | null;
  resolution_note: string | null;
  previous_stage_key: string;
  previous_stage_changed_at: string;
}
