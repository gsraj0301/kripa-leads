import {
  QUALIFICATION_INITIAL_STAGE,
  QUALIFICATION_SNOOZE_OUTCOME,
  addMonthsIso,
  isAttemptOutcome,
  isPositiveOutcome,
  isValidDateOnly,
  outcomeKind,
  qualificationOutcome,
  type DoNotContactRequest,
  type DoNotContactResolution,
  type GlobalQualificationFilter,
  type Grid,
  type GridAttempt,
  type GridAttemptCreate,
  type GridBulkAdd,
  type GridBulkAddResponse,
  type GridCandidate,
  type GridCandidatesResponse,
  type GridDuplicateConflict,
  type GridLead,
  type GridLeadDelete,
  type GridLeadUpdate,
  type GridMove,
  type QualificationConfig,
  type QualificationReport,
  type QualificationReportRow,
  type Segment,
} from "@kripa/shared";
import type {
  DoNotContactRequestRow,
  EventRow,
  ProspectRow,
  QualificationGridAttemptRow,
  QualificationGridProspectRow,
  QualificationGridRow,
  QualificationGridReviewerRow,
} from "../types";
import { getSnoozedUntilByKey, getSuppressedKeys } from "./do-not-contact";
import { jsonText, newId, nowIso, parseJson } from "../util";

export const GRID_ADD_CAP = 500;
export const REPORT_DEFINITION =
  "Called companies are unique company keys with at least one call attempt in the selected period (email attempts are excluded). Interested companies have at least one call result of Interested or Qualified opportunity in the period. Voided attempts from dismissed opt-out requests are excluded. Fit band and business type use the most recently called prospect record for each company; missing fit scores are shown as Unscored.";

function outcomeLabel(config: QualificationConfig, key: string): string {
  return qualificationOutcome(config, key)?.label ?? key.replace(/_/g, " ");
}

function percent(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function mapGrid(
  row: QualificationGridRow & {
    lead_count: number;
    active_lead_count: number;
    pending_dnc_count: number;
  },
  reviewers: string[],
): Grid {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    segmentIds: parseJson<string[]>(row.segment_ids_json, []),
    reviewerEmails: reviewers,
    status: row.status === "archived" ? "archived" : "active",
    leadCount: row.lead_count ?? 0,
    activeLeadCount: row.active_lead_count ?? 0,
    hiddenLeadCount: Math.max(0, (row.lead_count ?? 0) - (row.active_lead_count ?? 0)),
    pendingDoNotContactCount: row.pending_dnc_count ?? 0,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listGrids(db: D1Database, now = nowIso()): Promise<Grid[]> {
  const rows = await db
    .prepare(
      `SELECT g.*,
        (SELECT COUNT(*) FROM qualification_grid_prospects p
          WHERE p.grid_id = g.id AND p.removed_at IS NULL) AS lead_count,
        (SELECT COUNT(*) FROM qualification_grid_prospects p
          WHERE p.grid_id = g.id AND p.removed_at IS NULL AND p.hidden = 0
            AND NOT EXISTS (
              SELECT 1 FROM prospect_snoozes s
              WHERE s.company_key = p.company_key AND s.lifted_at IS NULL AND s.snooze_until > ?
            )) AS active_lead_count,
        (SELECT COUNT(DISTINCT p.company_key) FROM qualification_grid_prospects p
          JOIN do_not_contact_requests r ON r.company_key = p.company_key AND r.status = 'pending'
          WHERE p.grid_id = g.id AND p.removed_at IS NULL) AS pending_dnc_count
       FROM qualification_grids g
       ORDER BY CASE g.status WHEN 'active' THEN 0 ELSE 1 END, g.updated_at DESC, g.name ASC`,
    )
    .bind(now)
    .all<QualificationGridRow & {
      lead_count: number;
      active_lead_count: number;
      pending_dnc_count: number;
    }>();
  const reviewers = await db
    .prepare("SELECT * FROM qualification_grid_reviewers ORDER BY email ASC")
    .all<QualificationGridReviewerRow>();
  const byGrid = new Map<string, string[]>();
  for (const row of reviewers.results) {
    const list = byGrid.get(row.grid_id) ?? [];
    list.push(row.email);
    byGrid.set(row.grid_id, list);
  }
  return rows.results.map((row) => mapGrid(row, byGrid.get(row.id) ?? []));
}

export async function getGrid(
  db: D1Database,
  gridId: string,
  now = nowIso(),
): Promise<Grid | null> {
  const grids = await listGrids(db, now);
  return grids.find((grid) => grid.id === gridId) ?? null;
}

export async function createGrid(
  db: D1Database,
  input: {
    name: string;
    description: string;
    segmentIds: string[];
    reviewerEmails: string[];
  },
  actorEmail: string,
): Promise<Grid> {
  const id = `grid_${newId()}`;
  const now = nowIso();
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO qualification_grids
          (id, name, description, segment_ids_json, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .bind(
        id,
        input.name,
        input.description,
        jsonText([...new Set(input.segmentIds)]),
        actorEmail,
        now,
        now,
      ),
  ];
  for (const email of [...new Set(input.reviewerEmails.map((value) => value.toLowerCase()))]) {
    statements.push(
      db
        .prepare(
          `INSERT INTO qualification_grid_reviewers (grid_id, email, added_by, added_at)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(id, email, actorEmail, now),
    );
  }
  await db.batch(statements);
  const grid = await getGrid(db, id, now);
  if (!grid) throw new Error("Grid was not created.");
  return grid;
}

export async function getGridActivationConflicts(
  db: D1Database,
  gridId: string,
): Promise<GridDuplicateConflict[]> {
  const rows = await db
    .prepare(
      `SELECT p.prospect_id, p.name, other.grid_id AS other_grid_id, g.name AS other_grid_name,
              other.id AS other_lead_id, other.revision AS other_revision,
              other.updated_at AS other_updated_at, other.stage_key AS other_stage_key
       FROM qualification_grid_prospects p
       JOIN qualification_grid_prospects other
         ON other.company_key = p.company_key AND other.grid_id != p.grid_id
        AND other.removed_at IS NULL AND other.active_company_key IS NOT NULL
       JOIN qualification_grids g ON g.id = other.grid_id AND g.status = 'active'
       WHERE p.grid_id = ? AND p.removed_at IS NULL`,
    )
    .bind(gridId)
    .all<{
      prospect_id: string;
      name: string;
      other_grid_id: string;
      other_grid_name: string;
      other_lead_id: string;
      other_revision: number;
      other_updated_at: string;
      other_stage_key: string;
    }>();
  return rows.results.map((row) => ({
    prospectId: row.prospect_id,
    name: row.name,
    otherGridId: row.other_grid_id,
    otherGridName: row.other_grid_name,
    otherLeadId: row.other_lead_id,
    otherRevision: row.other_revision,
    otherUpdatedAt: row.other_updated_at,
    latestStageLabel: row.other_stage_key.replace(/_/g, " "),
    latestStageKey: row.other_stage_key,
  }));
}

export async function updateGrid(
  db: D1Database,
  gridId: string,
  input: {
    name: string;
    description: string;
    segmentIds: string[];
    reviewerEmails: string[];
    status: "active" | "archived";
  },
  actorEmail: string,
): Promise<Grid | null> {
  const current = await getGrid(db, gridId);
  if (!current) return null;
  const now = nowIso();
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE qualification_grids
         SET name = ?, description = ?, segment_ids_json = ?, status = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        input.name,
        input.description,
        jsonText([...new Set(input.segmentIds)]),
        input.status,
        now,
        gridId,
      ),
  ];
  if (current.status !== "archived" && input.status === "archived") {
    statements.push(
      db
        .prepare(
          `UPDATE qualification_grid_prospects
           SET active_company_key = NULL, updated_at = ?
           WHERE grid_id = ? AND active_company_key IS NOT NULL`,
        )
        .bind(now, gridId),
    );
  } else if (current.status === "archived" && input.status === "active") {
    statements.push(
      db
        .prepare(
          `UPDATE qualification_grid_prospects
           SET active_company_key = company_key, updated_at = ?
           WHERE grid_id = ? AND removed_at IS NULL AND active_company_key IS NULL`,
        )
        .bind(now, gridId),
    );
  }
  statements.push(
    db.prepare("DELETE FROM qualification_grid_reviewers WHERE grid_id = ?").bind(gridId),
  );
  for (const email of [...new Set(input.reviewerEmails.map((value) => value.toLowerCase()))]) {
    statements.push(
      db
        .prepare(
          `INSERT INTO qualification_grid_reviewers (grid_id, email, added_by, added_at)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(gridId, email, actorEmail, now),
    );
  }
  await db.batch(statements);
  return getGrid(db, gridId, now);
}

export async function isGridReviewer(
  db: D1Database,
  gridId: string,
  email: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS found FROM qualification_grid_reviewers r
       JOIN qualification_grids g ON g.id = r.grid_id AND g.status = 'active'
       WHERE r.grid_id = ? AND r.email = ? LIMIT 1`,
    )
    .bind(gridId, email.trim().toLowerCase())
    .first<{ found: number }>();
  return row?.found === 1;
}

function mapAttempt(
  row: QualificationGridAttemptRow,
  config: QualificationConfig,
): GridAttempt {
  const outcome = qualificationOutcome(config, row.outcome_key);
  return {
    id: row.id,
    gridId: row.grid_id,
    gridLeadId: row.grid_lead_id,
    prospectId: row.prospect_id,
    companyKey: row.company_key,
    attemptDate: row.attempt_date,
    attemptedAt: row.created_at,
    channel: row.channel === "email" ? "email" : "call",
    outcomeKey: row.outcome_key,
    outcomeLabel: outcome?.label ?? row.outcome_key.replace(/_/g, " "),
    outcomeKind: outcome?.kind ?? "neutral",
    note: row.note,
    actorEmail: row.actor_email,
    voidedAt: row.voided_at,
    voidReason: row.void_reason,
    createdAt: row.created_at,
  };
}

export async function listGridLeads(
  db: D1Database,
  gridId: string,
  config: QualificationConfig,
  now = nowIso(),
): Promise<GridLead[]> {
  type LeadRow = QualificationGridProspectRow & {
    fit_score: number | null;
    fit_band: string | null;
    contactability_band: string | null;
    run_area_text: string;
  };
  const rows = await db
    .prepare(
      `SELECT p.*, pr.fit_score, pr.fit_band, pr.contactability_band, r.area_text AS run_area_text
       FROM qualification_grid_prospects p
       JOIN prospects pr ON pr.id = p.prospect_id
       JOIN runs r ON r.id = p.run_id
       WHERE p.grid_id = ? AND p.removed_at IS NULL
       ORDER BY p.updated_at DESC, p.name ASC`,
    )
    .bind(gridId)
    .all<LeadRow>();
  if (rows.results.length === 0) return [];
  const leadIds = rows.results.map((row) => row.id);
  const attempts: QualificationGridAttemptRow[] = [];
  for (let start = 0; start < leadIds.length; start += 90) {
    const chunk = leadIds.slice(start, start + 90);
    const placeholders = chunk.map(() => "?").join(",");
    const result = await db
      .prepare(
        `SELECT * FROM qualification_grid_attempts
         WHERE grid_lead_id IN (${placeholders})
         ORDER BY attempt_date DESC, created_at DESC, id DESC`,
      )
      .bind(...chunk)
      .all<QualificationGridAttemptRow>();
    attempts.push(...result.results);
  }
  const attemptByLead = new Map<string, GridAttempt[]>();
  for (const row of attempts) {
    const mapped = mapAttempt(row, config);
    const list = attemptByLead.get(row.grid_lead_id) ?? [];
    list.push(mapped);
    attemptByLead.set(row.grid_lead_id, list);
  }
  const keys = rows.results.map((row) => row.company_key);
  const suppressed = await getSuppressedKeys(db, keys);
  const snoozed = await getSnoozedUntilByKey(db, keys, now);
  const pendingRows = await db
    .prepare(
      `SELECT DISTINCT company_key FROM do_not_contact_requests
       WHERE status = 'pending' AND company_key IN (${keys.map(() => "?").join(",")})`,
    )
    .bind(...keys)
    .all<{ company_key: string }>();
  const pending = new Set(pendingRows.results.map((row) => row.company_key));

  return rows.results.map((row) => {
    const snoozedUntil = snoozed.get(row.company_key) ?? null;
    const effectiveHidden = row.hidden === 1 || Boolean(snoozedUntil);
    const hiddenReason =
      row.hidden === 1 ? row.hidden_reason ?? "hidden" : snoozedUntil ? "snoozed" : null;
    const outcome = qualificationOutcome(config, row.stage_key);
    return {
      id: row.id,
      gridId: row.grid_id,
      prospectId: row.prospect_id,
      runId: row.run_id,
      segmentId: row.segment_id,
      companyKey: row.company_key,
      name: row.name,
      website: row.website,
      phone: row.phone,
      email: row.email,
      address: row.address,
      city: row.city,
      state: row.state,
      runAreaText: row.run_area_text,
      fitScore: row.fit_score,
      fitBand: row.fit_band as GridLead["fitBand"],
      contactabilityBand:
        row.contactability_band as GridLead["contactabilityBand"],
      stageKey: row.stage_key,
      stageLabel: outcome?.label ?? row.stage_key.replace(/_/g, " "),
      stageKind: outcome?.kind ?? "neutral",
      stageChangedAt: row.stage_changed_at,
      attemptsCount: row.attempts_count,
      lastAttemptAt: row.last_attempt_at,
      lastContactAt: row.last_contact_at,
      serviceInterestKeys: parseJson<string[]>(row.service_interest_json, []),
      followUpDate: row.follow_up_date,
      hidden: effectiveHidden,
      hiddenReason,
      snoozedUntil,
      suppressed: suppressed.has(row.company_key),
      pendingDoNotContact: pending.has(row.company_key),
      revision: row.revision,
      addedAt: row.added_at,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by,
      history: attemptByLead.get(row.id) ?? [],
    };
  });
}

export async function getGridLead(
  db: D1Database,
  gridId: string,
  leadId: string,
  config: QualificationConfig,
): Promise<GridLead | null> {
  const leads = await listGridLeads(db, gridId, config);
  return leads.find((lead) => lead.id === leadId) ?? null;
}

async function activeDuplicateForCompany(
  db: D1Database,
  gridId: string,
  companyKey: string,
): Promise<GridDuplicateConflict | null> {
  const row = await db
    .prepare(
      `SELECT p.prospect_id, p.name, p.grid_id AS other_grid_id, g.name AS other_grid_name,
              p.id AS other_lead_id, p.revision AS other_revision,
              p.updated_at AS other_updated_at, p.stage_key AS other_stage_key
       FROM qualification_grid_prospects p
       JOIN qualification_grids g ON g.id = p.grid_id
       WHERE p.company_key = ? AND p.grid_id != ? AND p.removed_at IS NULL
         AND p.active_company_key IS NOT NULL AND g.status = 'active'
       LIMIT 1`,
    )
    .bind(companyKey, gridId)
    .first<{
      prospect_id: string;
      name: string;
      other_grid_id: string;
      other_grid_name: string;
      other_lead_id: string;
      other_revision: number;
      other_updated_at: string;
      other_stage_key: string;
    }>();
  if (!row) return null;
  return {
    prospectId: row.prospect_id,
    name: row.name,
    otherGridId: row.other_grid_id,
    otherGridName: row.other_grid_name,
    otherLeadId: row.other_lead_id,
    otherRevision: row.other_revision,
    otherUpdatedAt: row.other_updated_at,
    latestStageLabel: row.other_stage_key.replace(/_/g, " "),
    latestStageKey: row.other_stage_key,
  };
}

interface CandidateInternal {
  candidate: GridCandidate;
  prospectId: string;
  gridExistingRemoved: boolean;
}

async function collectCandidates(
  db: D1Database,
  grid: Grid,
  filter: GlobalQualificationFilter,
  config: QualificationConfig,
  now = nowIso(),
): Promise<{ candidates: CandidateInternal[]; meta: GridCandidatesResponse["meta"] }> {
  if (filter.segmentId && !grid.segmentIds.includes(filter.segmentId)) {
    return {
      candidates: [],
      meta: {
        totalApproved: 0,
        eligible: 0,
        excludedExisting: 0,
        excludedSnoozed: 0,
        excludedSuppressed: 0,
        excludedDuplicate: 0,
      },
    };
  }
  const where: string[] = ["p.status = 'qualified'"];
  const binds: unknown[] = [];
  const segments = filter.segmentId ? [filter.segmentId] : grid.segmentIds;
  if (segments.length === 0) {
    return {
      candidates: [],
      meta: {
        totalApproved: 0,
        eligible: 0,
        excludedExisting: 0,
        excludedSnoozed: 0,
        excludedSuppressed: 0,
        excludedDuplicate: 0,
      },
    };
  }
  where.push(`p.segment_id IN (${segments.map(() => "?").join(",")})`);
  binds.push(...segments);
  if (filter.runId) {
    where.push("p.run_id = ?");
    binds.push(filter.runId);
  }
  if (filter.fitBand) {
    where.push("p.fit_band = ?");
    binds.push(filter.fitBand);
  }
  if (filter.minFitScore !== undefined) {
    where.push("p.fit_score >= ?");
    binds.push(filter.minFitScore);
  }
  if (filter.maxFitScore !== undefined) {
    where.push("p.fit_score <= ?");
    binds.push(filter.maxFitScore);
  }
  const rows = await db
    .prepare(
      `SELECT p.id, p.run_id, p.segment_id, p.company_key, p.name, p.website, p.city,
              p.fit_score, p.fit_band, p.status, r.area_text AS run_area_text,
              r.created_at AS run_created_at, p.created_at AS prospect_created_at
       FROM prospects p
       JOIN runs r ON r.id = p.run_id
       WHERE ${where.join(" AND ")}
       ORDER BY r.created_at DESC, p.created_at DESC, p.id DESC`,
    )
    .bind(...binds)
    .all<{
      id: string;
      run_id: string;
      segment_id: string;
      company_key: string;
      name: string;
      website: string | null;
      city: string | null;
      fit_score: number | null;
      fit_band: string | null;
      status: string;
      run_area_text: string;
    }>();
  const seenCompanies = new Set<string>();
  const deduped = rows.results.filter((row) => {
    if (seenCompanies.has(row.company_key)) return false;
    seenCompanies.add(row.company_key);
    return true;
  });
  if (deduped.length === 0) {
    return {
      candidates: [],
      meta: {
        totalApproved: 0,
        eligible: 0,
        excludedExisting: 0,
        excludedSnoozed: 0,
        excludedSuppressed: 0,
        excludedDuplicate: 0,
      },
    };
  }
  const existingRows = await db
    .prepare(
      `SELECT prospect_id, company_key, removed_at FROM qualification_grid_prospects WHERE grid_id = ?`,
    )
    .bind(grid.id)
    .all<{ prospect_id: string; company_key: string; removed_at: string | null }>();
  const existingProspect = new Map<string, { removed: boolean }>();
  const existingCompany = new Set<string>();
  const removedCompanyProspects = new Set<string>();
  for (const row of existingRows.results) {
    existingProspect.set(row.prospect_id, { removed: row.removed_at !== null });
    if (row.removed_at === null) existingCompany.add(row.company_key);
    else removedCompanyProspects.add(row.company_key);
  }
  const keys = deduped.map((row) => row.company_key);
  const suppressed = await getSuppressedKeys(db, keys);
  const snoozed = await getSnoozedUntilByKey(db, keys, now);
  const duplicateRows = await db
    .prepare(
      `SELECT p.company_key, p.prospect_id, p.name, p.grid_id AS other_grid_id,
              g.name AS other_grid_name, p.id AS other_lead_id, p.revision AS other_revision,
              p.updated_at AS other_updated_at, p.stage_key AS other_stage_key
       FROM qualification_grid_prospects p
       JOIN qualification_grids g ON g.id = p.grid_id
       WHERE p.company_key IN (${keys.map(() => "?").join(",")})
         AND p.grid_id != ? AND p.removed_at IS NULL
         AND p.active_company_key IS NOT NULL AND g.status = 'active'`,
    )
    .bind(...keys, grid.id)
    .all<{
      company_key: string;
      prospect_id: string;
      name: string;
      other_grid_id: string;
      other_grid_name: string;
      other_lead_id: string;
      other_revision: number;
      other_updated_at: string;
      other_stage_key: string;
    }>();
  const duplicateByCompany = new Map<string, GridDuplicateConflict>();
  for (const row of duplicateRows.results) {
    duplicateByCompany.set(row.company_key, {
      prospectId: row.prospect_id,
      name: row.name,
      otherGridId: row.other_grid_id,
      otherGridName: row.other_grid_name,
      otherLeadId: row.other_lead_id,
      otherRevision: row.other_revision,
      otherUpdatedAt: row.other_updated_at,
      latestStageLabel: qualificationOutcome(config, row.other_stage_key)?.label ?? row.other_stage_key,
      latestStageKey: row.other_stage_key,
    });
  }
  const meta = {
    totalApproved: deduped.length,
    eligible: 0,
    excludedExisting: 0,
    excludedSnoozed: 0,
    excludedSuppressed: 0,
    excludedDuplicate: 0,
  };
  const candidates: CandidateInternal[] = deduped.map((row) => {
    const existing = existingProspect.get(row.id);
    const existingActive = existing && !existing.removed;
    const existingCompanyActive = existingCompany.has(row.company_key);
    const duplicate = duplicateByCompany.get(row.company_key) ?? null;
    let excludedReason: string | null = null;
    if (existingActive || existingCompanyActive) {
      excludedReason = "Already in this grid";
      meta.excludedExisting += 1;
    } else if (duplicate) {
      excludedReason = `Already active in ${duplicate.otherGridName}`;
      meta.excludedDuplicate += 1;
    } else if (suppressed.has(row.company_key)) {
      excludedReason = "Do not contact suppression";
      meta.excludedSuppressed += 1;
    } else if (snoozed.has(row.company_key)) {
      excludedReason = `Snoozed until ${snoozed.get(row.company_key)}`;
      meta.excludedSnoozed += 1;
    } else {
      meta.eligible += 1;
    }
    const gridExistingRemoved = Boolean(
      existing?.removed || removedCompanyProspects.has(row.company_key),
    );
    return {
      prospectId: row.id,
      gridExistingRemoved,
      candidate: {
        prospectId: row.id,
        runId: row.run_id,
        runAreaText: row.run_area_text,
        segmentId: row.segment_id,
        companyKey: row.company_key,
        name: row.name,
        website: row.website,
        city: row.city,
        fitScore: row.fit_score,
        fitBand: row.fit_band as GridCandidate["fitBand"],
        status: row.status,
        eligible: excludedReason === null,
        excludedReason,
        duplicate,
        snoozedUntil: snoozed.get(row.company_key) ?? null,
      },
    };
  });
  return { candidates, meta };
}

export async function getGridCandidates(
  db: D1Database,
  grid: Grid,
  filter: GlobalQualificationFilter,
  config: QualificationConfig,
  now = nowIso(),
): Promise<GridCandidatesResponse> {
  const collected = await collectCandidates(db, grid, filter, config, now);
  return {
    meta: collected.meta,
    candidates: collected.candidates.map((item) => item.candidate),
  };
}

export async function bulkAddGridLeads(
  db: D1Database,
  grid: Grid,
  input: GridBulkAdd,
  config: QualificationConfig,
  actorEmail: string,
  now = nowIso(),
): Promise<GridBulkAddResponse> {
  if (grid.status !== "active") throw new Error("Archived grids are read-only.");
  const collected = await collectCandidates(db, grid, input, config, now);
  const requested = input.prospectIds ? new Set(input.prospectIds) : null;
  const ignored = new Set(input.ignoreIds ?? []);
  const selected = collected.candidates.filter((item) => {
    if (requested && !requested.has(item.prospectId)) return false;
    if (ignored.has(item.prospectId)) return false;
    return true;
  });
  const eligibleItems = selected.filter((item) => item.candidate.eligible);
  if (eligibleItems.length > GRID_ADD_CAP) {
    throw new Error(`Select at most ${GRID_ADD_CAP} approved prospects at a time.`);
  }
  let added = 0;
  let skippedExisting = 0;
  let skippedSnoozed = 0;
  let skippedSuppressed = 0;
  let skippedDuplicate = 0;
  const duplicates: GridDuplicateConflict[] = [];
  for (const item of selected) {
    const candidate = item.candidate;
    if (candidate.eligible) continue;
    if (candidate.duplicate) {
      skippedDuplicate += 1;
      duplicates.push(candidate.duplicate);
    } else if (candidate.excludedReason?.includes("Already in this grid")) {
      skippedExisting += 1;
    } else if (candidate.excludedReason?.includes("Snoozed")) {
      skippedSnoozed += 1;
    } else if (candidate.excludedReason?.includes("suppression")) {
      skippedSuppressed += 1;
    } else {
      skippedExisting += 1;
    }
  }
  if (eligibleItems.length === 0) {
    return {
      added: 0,
      skippedExisting,
      skippedSnoozed,
      skippedSuppressed,
      skippedDuplicate,
      duplicates,
      grid,
    };
  }
  const statements: D1PreparedStatement[] = eligibleItems.map((item) => {
    const c = item.candidate;
    const id = `lead_${newId()}`;
    return db
      .prepare(
        `INSERT INTO qualification_grid_prospects
          (id, grid_id, prospect_id, run_id, segment_id, company_key, active_company_key,
           name, website, phone, email, address, city, state, stage_key, stage_changed_at,
           attempts_count, service_interest_json, hidden, revision, added_by, added_at,
           updated_by, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', 0, 0, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM qualification_grids WHERE id = ? AND status = 'active'
         )
         ON CONFLICT(grid_id, prospect_id) DO UPDATE SET
           active_company_key = excluded.active_company_key,
           name = excluded.name,
           website = excluded.website,
           phone = excluded.phone,
           email = excluded.email,
           address = excluded.address,
           city = excluded.city,
           state = excluded.state,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at,
           revision = qualification_grid_prospects.revision + 1
         WHERE qualification_grid_prospects.removed_at IS NOT NULL`,
      )
      .bind(
        id,
        grid.id,
        c.prospectId,
        c.runId,
        c.segmentId,
        c.companyKey,
        c.companyKey,
        c.name,
        c.website,
        null,
        null,
        null,
        c.city,
        null,
        QUALIFICATION_INITIAL_STAGE,
        now,
        actorEmail,
        now,
        actorEmail,
        now,
        grid.id,
      );
  });
  const eventId = newId();
  statements.push(
    db
      .prepare(
        `INSERT INTO events
          (id, run_id, prospect_id, grid_id, event_type, payload_json, actor_email, created_at)
         VALUES (?, NULL, NULL, ?, 'grid_leads_added', ?, ?, ?)`,
      )
      .bind(
        eventId,
        grid.id,
        jsonText({
          gridId: grid.id,
          prospectIds: eligibleItems.map((item) => item.prospectId),
          count: eligibleItems.length,
        }),
        actorEmail,
        now,
      ),
  );
  try {
    const results = await db.batch(statements);
    added = eligibleItems.length;
    for (let index = 0; index < eligibleItems.length; index += 1) {
      if ((results[index]?.meta.changes ?? 0) === 0) {
        added -= 1;
        skippedExisting += 1;
      }
    }
  } catch (error) {
    if (error instanceof Error && /unique|constraint/i.test(error.message)) {
      throw new GridConflictError("A selected company is already active in another grid.", grid.id);
    }
    throw error;
  }
  const updated = await getGrid(db, grid.id, now);
  return {
    added,
    skippedExisting,
    skippedSnoozed,
    skippedSuppressed,
    skippedDuplicate,
    duplicates,
    grid: updated ?? grid,
  };
}

export class GridConflictError extends Error {
  constructor(
    message: string,
    public readonly gridId: string,
  ) {
    super(message);
    this.name = "GridConflictError";
  }
}

export async function moveGridLead(
  db: D1Database,
  sourceGrid: Grid,
  leadId: string,
  input: GridMove,
  actorEmail: string,
  now = nowIso(),
): Promise<GridLead | null> {
  const [row, target] = await Promise.all([
    db
      .prepare(
        `SELECT * FROM qualification_grid_prospects
         WHERE id = ? AND grid_id = ? AND removed_at IS NULL`,
      )
      .bind(leadId, sourceGrid.id)
      .first<QualificationGridProspectRow>(),
    getGrid(db, input.targetGridId, now),
  ]);
  if (!row) return null;
  if (!target || target.status !== "active") throw new Error("Target grid must be active.");
  if (target.id === sourceGrid.id) throw new Error("Choose a different target grid.");
  if (row.revision !== input.expectedRevision || row.updated_at !== input.expectedUpdatedAt) {
    throw new StaleGridLeadError();
  }
  const existing = await db
    .prepare(
      `SELECT id FROM qualification_grid_prospects
       WHERE grid_id = ? AND (prospect_id = ? OR company_key = ?) LIMIT 1`,
    )
    .bind(target.id, row.prospect_id, row.company_key)
    .first<{ id: string }>();
  if (existing) {
    throw new GridConflictError("This prospect already has a record in the target grid.", target.id);
  }
  const statements = [
    db
      .prepare(
        `UPDATE qualification_grid_prospects
         SET grid_id = ?, revision = revision + 1, updated_by = ?, updated_at = ?
         WHERE id = ? AND grid_id = ? AND revision = ? AND updated_at = ?`,
      )
      .bind(
        target.id,
        actorEmail,
        now,
        leadId,
        sourceGrid.id,
        input.expectedRevision,
        input.expectedUpdatedAt,
      ),
    db
      .prepare("UPDATE qualification_grid_attempts SET grid_id = ? WHERE grid_lead_id = ?")
      .bind(target.id, leadId),
  ];
  const results = await db.batch(statements);
  if ((results[0]?.meta.changes ?? 0) === 0) throw new StaleGridLeadError();
  await db
    .prepare(
      `INSERT INTO events
        (id, run_id, prospect_id, grid_id, event_type, payload_json, actor_email, created_at)
       VALUES (?, ?, ?, ?, 'grid_lead_moved', ?, ?, ?)`,
    )
    .bind(
      newId(),
      row.run_id,
      row.prospect_id,
      target.id,
      jsonText({
        gridLeadId: leadId,
        sourceGridId: sourceGrid.id,
        targetGridId: target.id,
        companyKey: row.company_key,
      }),
      actorEmail,
      now,
    )
    .run();
  return row as unknown as GridLead;
}

export class StaleGridLeadError extends Error {
  constructor() {
    super("This lead was updated by someone else. Refresh and try again.");
    this.name = "StaleGridLeadError";
  }
}

export async function updateGridLeadMeta(
  db: D1Database,
  gridId: string,
  leadId: string,
  input: GridLeadUpdate,
  actorEmail: string,
  now = nowIso(),
): Promise<boolean> {
  const current = await db
    .prepare(
      `SELECT * FROM qualification_grid_prospects
       WHERE id = ? AND grid_id = ? AND removed_at IS NULL`,
    )
    .bind(leadId, gridId)
    .first<QualificationGridProspectRow>();
  if (!current) return false;
  if (current.revision !== input.expectedRevision || current.updated_at !== input.expectedUpdatedAt) {
    throw new StaleGridLeadError();
  }
  const serviceKeys =
    input.serviceInterestKeys !== undefined
      ? [...new Set(input.serviceInterestKeys)]
      : parseJson<string[]>(current.service_interest_json, []);
  const followUpDate =
    input.followUpDate !== undefined ? input.followUpDate : current.follow_up_date;
  if (followUpDate !== null && !isValidDateOnly(followUpDate)) {
    throw new Error("followUpDate must be YYYY-MM-DD.");
  }
  const result = await db
    .prepare(
      `UPDATE qualification_grid_prospects
       SET service_interest_json = ?, follow_up_date = ?, revision = revision + 1,
           updated_by = ?, updated_at = ?
       WHERE id = ? AND grid_id = ? AND revision = ? AND updated_at = ? AND removed_at IS NULL`,
    )
    .bind(
      jsonText(serviceKeys),
      followUpDate,
      actorEmail,
      now,
      leadId,
      gridId,
      input.expectedRevision,
      input.expectedUpdatedAt,
    )
    .run();
  if ((result.meta.changes ?? 0) === 0) throw new StaleGridLeadError();
  await db
    .prepare(
      `INSERT INTO events
        (id, run_id, prospect_id, grid_id, event_type, payload_json, actor_email, created_at)
       VALUES (?, ?, ?, ?, 'grid_lead_updated', ?, ?, ?)`,
    )
    .bind(
      newId(),
      current.run_id,
      current.prospect_id,
      gridId,
      jsonText({
        gridLeadId: leadId,
        serviceInterestKeys: serviceKeys,
        followUpDate,
      }),
      actorEmail,
      now,
    )
    .run();
  return true;
}

export type AttemptFailure =
  | "not_found"
  | "conflict"
  | "backdated"
  | "hidden"
  | "pending_opt_out";

export class GridAttemptError extends Error {
  constructor(public readonly reason: AttemptFailure) {
    super(reason);
    this.name = "GridAttemptError";
  }
}

export async function createGridAttempt(
  db: D1Database,
  input: {
    gridId: string;
    leadId: string;
    expectedRevision: number;
    expectedUpdatedAt: string;
    attemptDate: string;
    channel: "call" | "email";
    outcomeKey: string;
    note: string | null;
  },
  config: QualificationConfig,
  actorEmail: string,
  now = nowIso(),
): Promise<{ attemptId: string; snoozedUntil: string | null }> {
  if (!isAttemptOutcome(config, input.outcomeKey)) {
    throw new Error("Choose a valid call outcome.");
  }
  const row = await db
    .prepare(
      `SELECT * FROM qualification_grid_prospects
       WHERE id = ? AND grid_id = ? AND removed_at IS NULL`,
    )
    .bind(input.leadId, input.gridId)
    .first<QualificationGridProspectRow>();
  if (!row) throw new GridAttemptError("not_found");
  if (row.revision !== input.expectedRevision || row.updated_at !== input.expectedUpdatedAt) {
    throw new GridAttemptError("conflict");
  }
  const parsedAttemptDate = new Date(input.attemptDate);
  if (Number.isNaN(parsedAttemptDate.getTime())) {
    throw new Error("attemptDate must be a valid ISO date-time.");
  }
  const attemptedAt = parsedAttemptDate.toISOString();
  if (attemptedAt < row.stage_changed_at) {
    throw new GridAttemptError("backdated");
  }
  const snoozed = await getSnoozedUntilByKey(db, [row.company_key], now);
  if (row.hidden === 1 || snoozed.has(row.company_key)) {
    throw new GridAttemptError("hidden");
  }
  const pending = await db
    .prepare(
      `SELECT 1 AS found FROM do_not_contact_requests
       WHERE company_key = ? AND status = 'pending' LIMIT 1`,
    )
    .bind(row.company_key)
    .first<{ found: number }>();
  if (pending?.found === 1) throw new GridAttemptError("pending_opt_out");

  const attemptId = `attempt_${newId()}`;
  const isOptOut = input.outcomeKey === "asked_not_to_contact";
  const isSnooze = input.outcomeKey === QUALIFICATION_SNOOZE_OUTCOME;
  const snoozeUntil = isSnooze
    ? addMonthsIso(new Date(attemptedAt), config.snoozeMonths)
    : null;
  const statements: D1PreparedStatement[] = [];
  statements.push(
    db
      .prepare(
        `INSERT INTO qualification_grid_attempts
          (id, grid_id, grid_lead_id, prospect_id, company_key, attempt_date, channel,
           outcome_key, note, actor_email, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM qualification_grid_prospects
           WHERE id = ? AND grid_id = ? AND removed_at IS NULL
             AND revision = ? AND updated_at = ? AND stage_changed_at <= ?
         ) AND NOT EXISTS (
           SELECT 1 FROM do_not_contact_requests
           WHERE company_key = ? AND status = 'pending'
         )`,
      )
      .bind(
        attemptId,
        input.gridId,
        input.leadId,
        row.prospect_id,
        row.company_key,
        attemptedAt,
        input.channel,
        input.outcomeKey,
        input.note,
        actorEmail,
        now,
        input.leadId,
        input.gridId,
        input.expectedRevision,
        input.expectedUpdatedAt,
        attemptedAt,
        row.company_key,
      ),
  );
  const hideForOptOut = isOptOut ? 1 : 0;
  statements.push(
    db
      .prepare(
        `UPDATE qualification_grid_prospects
         SET stage_key = ?, stage_changed_at = ?,
             attempts_count = attempts_count + 1,
             last_attempt_at = CASE WHEN last_attempt_at IS NULL OR ? > last_attempt_at THEN ? ELSE last_attempt_at END,
             last_contact_at = CASE WHEN last_contact_at IS NULL OR ? > last_contact_at THEN ? ELSE last_contact_at END,
             hidden = CASE WHEN ? = 1 THEN 1 ELSE hidden END,
             hidden_reason = CASE WHEN ? = 1 THEN 'opt_out_pending' ELSE hidden_reason END,
             revision = revision + 1, updated_by = ?, updated_at = ?
         WHERE id = ? AND grid_id = ?
           AND EXISTS (SELECT 1 FROM qualification_grid_attempts WHERE id = ?)`,
      )
      .bind(
        input.outcomeKey,
        attemptedAt,
        attemptedAt,
        attemptedAt,
        attemptedAt,
        attemptedAt,
        hideForOptOut,
        hideForOptOut,
        actorEmail,
        now,
        input.leadId,
        input.gridId,
        attemptId,
      ),
  );
  if (isSnooze && snoozeUntil) {
    statements.push(
      db
        .prepare(
          `INSERT INTO prospect_snoozes
            (id, company_key, starts_at, snooze_until, source_grid_lead_id, source_attempt_id,
             created_by, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM qualification_grid_attempts WHERE id = ?)`,
        )
        .bind(
          `snooze_${newId()}`,
          row.company_key,
          attemptedAt,
          snoozeUntil,
          input.leadId,
          attemptId,
          actorEmail,
          now,
          attemptId,
        ),
    );
  }
  if (isOptOut) {
    statements.push(
      db
        .prepare(
          `UPDATE qualification_grid_prospects
           SET hidden = 1, hidden_reason = 'opt_out_pending', revision = revision + 1,
               updated_by = ?, updated_at = ?
           WHERE company_key = ? AND id != ? AND removed_at IS NULL AND hidden = 0
             AND EXISTS (SELECT 1 FROM qualification_grid_attempts WHERE id = ?)`,
        )
        .bind(actorEmail, now, row.company_key, input.leadId, attemptId),
    );
    statements.push(
      db
        .prepare(
          `INSERT INTO do_not_contact_requests
            (id, company_key, grid_lead_id, grid_id, prospect_id, attempt_id, attempt_date,
             status, requested_at, requested_by, previous_stage_key, previous_stage_changed_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM qualification_grid_attempts WHERE id = ?)`,
        )
        .bind(
          `dnc_${newId()}`,
          row.company_key,
          input.leadId,
          input.gridId,
          row.prospect_id,
          attemptId,
          attemptedAt,
          now,
          actorEmail,
          row.stage_key,
          row.stage_changed_at,
          attemptId,
        ),
    );
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO events
          (id, run_id, prospect_id, grid_id, event_type, payload_json, actor_email, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM qualification_grid_attempts WHERE id = ?)`,
      )
      .bind(
        newId(),
        row.run_id,
        row.prospect_id,
        input.gridId,
        isOptOut ? "grid_opt_out_requested" : "grid_attempt_logged",
        jsonText({
          gridLeadId: input.leadId,
          attemptId,
          channel: input.channel,
          outcomeKey: input.outcomeKey,
          attemptDate: attemptedAt,
          note: input.note,
          snoozedUntil: snoozeUntil,
        }),
        actorEmail,
        now,
        attemptId,
      ),
  );
  let results: D1Result[];
  try {
    results = await db.batch(statements);
  } catch (error) {
    if (error instanceof Error && /UNIQUE|constraint/i.test(error.message)) {
      throw new GridAttemptError("pending_opt_out");
    }
    throw error;
  }
  if ((results[1]?.meta.changes ?? 0) === 0) {
    throw new GridAttemptError("conflict");
  }
  return { attemptId, snoozedUntil: snoozeUntil };
}

export async function removeGridLead(
  db: D1Database,
  gridId: string,
  leadId: string,
  input: GridLeadDelete,
  actorEmail: string,
  now = nowIso(),
): Promise<GridLead | null> {
  const row = await db
    .prepare(
      `SELECT * FROM qualification_grid_prospects
       WHERE id = ? AND grid_id = ? AND removed_at IS NULL`,
    )
    .bind(leadId, gridId)
    .first<QualificationGridProspectRow>();
  if (!row) return null;
  if (row.revision !== input.expectedRevision || row.updated_at !== input.expectedUpdatedAt) {
    throw new StaleGridLeadError();
  }
  const result = await db
    .prepare(
      `UPDATE qualification_grid_prospects
       SET active_company_key = NULL, removed_at = ?, removed_by = ?, revision = revision + 1,
           updated_by = ?, updated_at = ?
       WHERE id = ? AND grid_id = ? AND revision = ? AND updated_at = ? AND removed_at IS NULL`,
    )
    .bind(
      now,
      actorEmail,
      actorEmail,
      now,
      leadId,
      gridId,
      input.expectedRevision,
      input.expectedUpdatedAt,
    )
    .run();
  if ((result.meta.changes ?? 0) === 0) throw new StaleGridLeadError();
  await db
    .prepare(
      `INSERT INTO events
        (id, run_id, prospect_id, grid_id, event_type, payload_json, actor_email, created_at)
       VALUES (?, ?, ?, ?, 'grid_lead_removed', ?, ?, ?)`,
    )
    .bind(
      newId(),
      row.run_id,
      row.prospect_id,
      gridId,
      jsonText({ gridLeadId: leadId, companyKey: row.company_key }),
      actorEmail,
      now,
    )
    .run();
  return {} as GridLead;
}

export async function resolveDoNotContactRequest(
  db: D1Database,
  requestId: string,
  input: DoNotContactResolution,
  actorEmail: string,
  now = nowIso(),
): Promise<DoNotContactRequestRow | null> {
  const request = await db
    .prepare("SELECT * FROM do_not_contact_requests WHERE id = ?")
    .bind(requestId)
    .first<DoNotContactRequestRow>();
  if (!request) return null;
  if (request.status !== "pending") {
    throw new GridConflictError("This opt-out request was already resolved.", request.grid_id);
  }
  const resolutionNote = input.note?.trim() || null;
  const statements: D1PreparedStatement[] = [];
  if (input.action === "confirm") {
    statements.push(
      db
        .prepare(
          `UPDATE do_not_contact_requests
           SET status = 'confirmed', resolved_at = ?, resolved_by = ?, resolution_note = ?
           WHERE id = ? AND status = 'pending'`,
        )
        .bind(now, actorEmail, resolutionNote, requestId),
    );
    statements.push(
      db
        .prepare(
          `INSERT INTO do_not_contact (company_key, reason, requested_at, requested_by, expires_at)
           SELECT ?, ?, ?, ?, NULL
           WHERE EXISTS (
             SELECT 1 FROM do_not_contact_requests WHERE id = ? AND status = 'confirmed'
           )
           ON CONFLICT (company_key) DO UPDATE SET
             reason = excluded.reason,
             requested_at = excluded.requested_at,
             requested_by = excluded.requested_by,
             expires_at = NULL`,
        )
        .bind(
          request.company_key,
          `Call opt-out confirmed${resolutionNote ? `: ${resolutionNote}` : ""}`,
          now,
          actorEmail,
          requestId,
        ),
    );
    statements.push(
      db
        .prepare(
          `UPDATE qualification_grid_prospects
           SET hidden = 1, hidden_reason = 'do_not_contact', revision = revision + 1,
               updated_by = ?, updated_at = ?
           WHERE company_key = ? AND removed_at IS NULL
             AND EXISTS (
               SELECT 1 FROM do_not_contact_requests WHERE id = ? AND status = 'confirmed'
             )`,
        )
        .bind(actorEmail, now, request.company_key, requestId),
    );
  } else {
    statements.push(
      db
        .prepare(
          `UPDATE do_not_contact_requests
           SET status = 'dismissed', resolved_at = ?, resolved_by = ?, resolution_note = ?
           WHERE id = ? AND status = 'pending'`,
        )
        .bind(now, actorEmail, resolutionNote, requestId),
    );
    statements.push(
      db
        .prepare(
          `UPDATE qualification_grid_attempts
           SET voided_at = ?, void_reason = ?
           WHERE id = ?
             AND EXISTS (
               SELECT 1 FROM do_not_contact_requests WHERE id = ? AND status = 'dismissed'
             )`,
        )
        .bind(
          now,
          resolutionNote ?? "Opt-out request dismissed after review",
          request.attempt_id,
          requestId,
        ),
    );
    statements.push(
      db
        .prepare(
          `UPDATE qualification_grid_prospects
           SET hidden = 1, hidden_reason = 'do_not_contact'
           WHERE company_key = ? AND removed_at IS NULL AND hidden = 1
             AND hidden_reason = 'opt_out_pending'
             AND EXISTS (SELECT 1 FROM do_not_contact WHERE company_key = ?)
             AND EXISTS (
               SELECT 1 FROM do_not_contact_requests WHERE id = ? AND status = 'dismissed'
             )`,
        )
        .bind(request.company_key, request.company_key, requestId),
    );
    statements.push(
      db
        .prepare(
          `UPDATE qualification_grid_prospects
           SET hidden = 0, hidden_reason = NULL, revision = revision + 1,
               updated_by = ?, updated_at = ?
           WHERE company_key = ? AND removed_at IS NULL AND hidden = 1
             AND hidden_reason = 'opt_out_pending'
             AND NOT EXISTS (SELECT 1 FROM do_not_contact WHERE company_key = ?)
             AND EXISTS (
               SELECT 1 FROM do_not_contact_requests WHERE id = ? AND status = 'dismissed'
             )`,
        )
        .bind(actorEmail, now, request.company_key, request.company_key, requestId),
    );
    statements.push(
      db
        .prepare(
          `UPDATE qualification_grid_prospects
           SET stage_key = ?,
               stage_changed_at = ?,
               attempts_count = MAX(attempts_count - 1, 0),
               last_attempt_at = (
                 SELECT MAX(a.attempt_date) FROM qualification_grid_attempts a
                 WHERE a.grid_lead_id = ? AND a.voided_at IS NULL
               ),
               last_contact_at = (
                 SELECT MAX(a.attempt_date) FROM qualification_grid_attempts a
                 WHERE a.grid_lead_id = ? AND a.voided_at IS NULL
               ),
               revision = revision + 1, updated_by = ?, updated_at = ?
           WHERE id = ? AND grid_id = ?
             AND EXISTS (
               SELECT 1 FROM do_not_contact_requests WHERE id = ? AND status = 'dismissed'
             )`,
        )
        .bind(
          request.previous_stage_key,
          request.previous_stage_changed_at,
          request.grid_lead_id,
          request.grid_lead_id,
          actorEmail,
          now,
          request.grid_lead_id,
          request.grid_id,
          requestId,
        ),
    );
  }
  const results = await db.batch(statements);
  if ((results[0]?.meta.changes ?? 0) === 0) {
    throw new GridConflictError("This opt-out request was already resolved.", request.grid_id);
  }
  await db
    .prepare(
      `INSERT INTO events
        (id, run_id, prospect_id, grid_id, event_type, payload_json, actor_email, created_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      newId(),
      request.prospect_id,
      request.grid_id,
      input.action === "confirm" ? "grid_opt_out_confirmed" : "grid_opt_out_dismissed",
      jsonText({
        requestId,
        companyKey: request.company_key,
        attemptId: request.attempt_id,
        note: resolutionNote,
      }),
      actorEmail,
      now,
    )
    .run();
  return db
    .prepare("SELECT * FROM do_not_contact_requests WHERE id = ?")
    .bind(requestId)
    .first<DoNotContactRequestRow>();
}

export async function listDoNotContactRequests(
  db: D1Database,
  config: QualificationConfig,
  options: { status?: "pending" | "confirmed" | "dismissed"; limit?: number } = {},
): Promise<DoNotContactRequest[]> {
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const where = options.status ? "WHERE r.status = ?" : "";
  const bind: unknown[] = options.status ? [options.status] : [];
  const result = await db
    .prepare(
      `SELECT r.*, p.name, p.website, p.phone, p.email, g.name AS grid_name, a.note,
              a.outcome_key
       FROM do_not_contact_requests r
       JOIN qualification_grid_prospects p ON p.id = r.grid_lead_id
       JOIN qualification_grids g ON g.id = r.grid_id
       LEFT JOIN qualification_grid_attempts a ON a.id = r.attempt_id
       ${where}
       ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'confirmed' THEN 1 ELSE 2 END,
                r.requested_at DESC
       LIMIT ?`,
    )
    .bind(...bind, limit)
    .all<
      DoNotContactRequestRow & {
        name: string;
        website: string | null;
        phone: string | null;
        email: string | null;
        grid_name: string;
        note: string | null;
        outcome_key: string | null;
      }
    >();
  const requests: DoNotContactRequest[] = [];
  for (const row of result.results) {
    const memberships = await db
      .prepare(
        `SELECT p.grid_id, g.name AS grid_name, p.stage_key, p.hidden, p.hidden_reason
         FROM qualification_grid_prospects p
         JOIN qualification_grids g ON g.id = p.grid_id
         WHERE p.company_key = ? AND p.removed_at IS NULL
         ORDER BY g.name ASC`,
      )
      .bind(row.company_key)
      .all<{
        grid_id: string;
        grid_name: string;
        stage_key: string;
        hidden: number;
        hidden_reason: string | null;
      }>();
    requests.push({
      id: row.id,
      companyKey: row.company_key,
      name: row.name,
      website: row.website,
      phone: row.phone,
      email: row.email,
      gridLeadId: row.grid_lead_id,
      gridId: row.grid_id,
      gridName: row.grid_name,
      prospectId: row.prospect_id,
      attemptId: row.attempt_id,
      attemptDate: row.attempt_date,
      note: row.note,
      actorEmail: row.requested_by,
      status: row.status as DoNotContactRequest["status"],
      createdAt: row.requested_at,
      resolvedAt: row.resolved_at,
      resolvedBy: row.resolved_by,
      resolutionNote: row.resolution_note,
      memberships: memberships.results.map((membership) => ({
        gridId: membership.grid_id,
        gridName: membership.grid_name,
        stageKey: membership.stage_key,
        stageLabel:
          qualificationOutcome(config, membership.stage_key)?.label ??
          membership.stage_key.replace(/_/g, " "),
        hidden: membership.hidden === 1,
      })),
    });
  }
  return requests;
}

export async function getQualificationReport(
  db: D1Database,
  input: {
    from: string;
    to: string;
    runId: string | null;
    segmentId: string | null;
    segments: Segment[];
    config: QualificationConfig;
  },
): Promise<QualificationReport> {
  const fromIso = `${input.from}T00:00:00.000Z`;
  const toExclusive = new Date(`${input.to}T00:00:00.000Z`);
  toExclusive.setUTCDate(toExclusive.getUTCDate() + 1);
  const where = [
    "a.channel = 'call'",
    "a.voided_at IS NULL",
    "a.attempt_date >= ?",
    "a.attempt_date < ?",
  ];
  const binds: unknown[] = [fromIso, toExclusive.toISOString()];
  if (input.runId) {
    where.push("p.run_id = ?");
    binds.push(input.runId);
  }
  if (input.segmentId) {
    where.push("p.segment_id = ?");
    binds.push(input.segmentId);
  }
  const rows = await db
    .prepare(
      `WITH live AS (
         SELECT a.company_key, a.outcome_key, a.attempt_date, a.created_at, a.id,
                p.fit_band, p.segment_id
         FROM qualification_grid_attempts a
         JOIN prospects p ON p.id = a.prospect_id
         WHERE ${where.join(" AND ")}
       ),
       ranked AS (
         SELECT company_key, fit_band, segment_id,
                ROW_NUMBER() OVER (
                  PARTITION BY company_key ORDER BY attempt_date DESC, created_at DESC, id DESC
                ) AS rn
         FROM live
       )
       SELECT l.company_key,
              MAX(CASE WHEN l.outcome_key IN ('interested', 'qualified_opportunity') THEN 1 ELSE 0 END) AS interested,
              MAX(CASE WHEN l.outcome_key = 'qualified_opportunity' THEN 1 ELSE 0 END) AS qualified,
              r.fit_band, r.segment_id
       FROM live l
       JOIN ranked r ON r.company_key = l.company_key AND r.rn = 1
       GROUP BY l.company_key, r.fit_band, r.segment_id`,
    )
    .bind(...binds)
    .all<{
      company_key: string;
      interested: number;
      qualified: number;
      fit_band: string | null;
      segment_id: string;
    }>();
  const fitOrder = ["high", "medium", "low", "below_floor", "excluded", "unscored"];
  const fitLabels: Record<string, string> = {
    high: "High",
    medium: "Medium",
    low: "Low",
    below_floor: "Below floor",
    excluded: "Excluded",
    unscored: "Unscored",
  };
  const fitBuckets = new Map<string, { called: number; interested: number; qualified: number }>();
  for (const key of fitOrder) fitBuckets.set(key, { called: 0, interested: 0, qualified: 0 });
  const segmentBuckets = new Map<string, { called: number; interested: number; qualified: number }>();
  const segments =
    input.segmentId
      ? input.segments.filter((segment) => segment.id === input.segmentId)
      : input.segments;
  for (const segment of segments) {
    segmentBuckets.set(segment.id, { called: 0, interested: 0, qualified: 0 });
  }
  let calledCompanies = 0;
  let interestedCompanies = 0;
  let qualifiedOpportunities = 0;
  for (const row of rows.results) {
    const fitKey = row.fit_band && fitLabels[row.fit_band] ? row.fit_band : "unscored";
    const fit = fitBuckets.get(fitKey)!;
    fit.called += 1;
    fit.interested += row.interested;
    fit.qualified += row.qualified;
    if (!segmentBuckets.has(row.segment_id)) {
      segmentBuckets.set(row.segment_id, { called: 0, interested: 0, qualified: 0 });
    }
    const business = segmentBuckets.get(row.segment_id)!;
    business.called += 1;
    business.interested += row.interested;
    business.qualified += row.qualified;
    calledCompanies += 1;
    if (row.interested === 1) interestedCompanies += 1;
    if (row.qualified === 1) qualifiedOpportunities += 1;
  }
  const labelForSegment = new Map(segments.map((segment) => [segment.id, segment.label]));
  const segmentRow = (key: string): QualificationReportRow => {
    const bucket = segmentBuckets.get(key) ?? { called: 0, interested: 0, qualified: 0 };
    return {
      key,
      label: labelForSegment.get(key) ?? key.replace(/_/g, " "),
      called: bucket.called,
      interested: bucket.interested,
      qualifiedOpportunities: bucket.qualified,
      interestRate: percent(bucket.interested, bucket.called),
    };
  };
  const byBusinessType = [...segmentBuckets.keys()].sort((a, b) => {
    const left = segmentRow(a);
    const right = segmentRow(b);
    if (right.called !== left.called) return right.called - left.called;
    return left.label.localeCompare(right.label);
  }).map(segmentRow);
  const byFitBand = fitOrder.map((key) => {
    const bucket = fitBuckets.get(key)!;
    return {
      key,
      label: fitLabels[key]!,
      called: bucket.called,
      interested: bucket.interested,
      qualifiedOpportunities: bucket.qualified,
      interestRate: percent(bucket.interested, bucket.called),
    };
  });
  return {
    generatedAt: nowIso(),
    from: input.from,
    to: input.to,
    runId: input.runId,
    segmentId: input.segmentId,
    calledCompanies,
    interestedCompanies,
    qualifiedOpportunities,
    interestRate: percent(interestedCompanies, calledCompanies),
    byFitBand,
    byBusinessType,
    definition: REPORT_DEFINITION,
  };
}

export type GridAuditEvent = Pick<EventRow, "event_type" | "payload_json">;

export async function removeProspectFromActiveGrids(
  db: D1Database,
  input: {
    prospectId: string;
    companyKey: string;
    reason: "prospect_rejected" | "prospect_reset";
    actorEmail: string;
  },
  now = nowIso(),
): Promise<number> {
  const rows = await db
    .prepare(
      `SELECT id, grid_id, run_id, prospect_id, company_key
       FROM qualification_grid_prospects
       WHERE company_key = ? AND removed_at IS NULL AND active_company_key IS NOT NULL`,
    )
    .bind(input.companyKey)
    .all<{
      id: string;
      grid_id: string;
      run_id: string;
      prospect_id: string;
      company_key: string;
    }>();
  if (rows.results.length === 0) return 0;
  const statements: D1PreparedStatement[] = [];
  for (const row of rows.results) {
    statements.push(
      db
        .prepare(
          `UPDATE qualification_grid_prospects
           SET active_company_key = NULL, removed_at = ?, removed_by = ?,
               revision = revision + 1, updated_by = ?, updated_at = ?
           WHERE id = ? AND removed_at IS NULL AND active_company_key IS NOT NULL`,
        )
        .bind(now, input.actorEmail, input.actorEmail, now, row.id),
    );
    statements.push(
      db
        .prepare(
          `INSERT INTO events
            (id, run_id, prospect_id, grid_id, event_type, payload_json, actor_email, created_at)
           VALUES (?, ?, ?, ?, 'grid_lead_removed', ?, ?, ?)`,
        )
        .bind(
          newId(),
          row.run_id,
          row.prospect_id,
          row.grid_id,
          jsonText({
            gridLeadId: row.id,
            companyKey: row.company_key,
            reason: input.reason,
            fromReviewProspectId: input.prospectId,
          }),
          input.actorEmail,
          now,
        ),
    );
  }
  await db.batch(statements);
  return rows.results.length;
}
