import { ProspectSchema, type Prospect, type ReviewProspect } from "@kripa/shared";
import type { ProspectRow } from "../types";
import { jsonText, newId, nowIso, parseJson } from "../util";

export interface ProspectInsert {
  runId: string;
  segmentId: string;
  source?: string;
  sourceId?: string | null;
  category?: string | null;
  companyKey: string;
  name: string;
  website?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  postcode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  tags?: Record<string, unknown>;
  facts?: Record<string, unknown>;
  provenance?: Record<string, unknown>;
  enrichment?: Record<string, unknown>;
  raw?: Record<string, unknown>;
  status?: "raw" | "valid";
}

function toProspect(row: ProspectRow): Prospect {
  return ProspectSchema.parse({
    id: row.id,
    runId: row.run_id,
    segmentId: row.segment_id,
    source: row.source,
    sourceId: row.source_id,
    category: row.category,
    companyKey: row.company_key,
    name: row.name,
    website: row.website,
    phone: row.phone,
    email: row.email,
    address: row.address,
    city: row.city,
    state: row.state,
    postcode: row.postcode,
    latitude: row.latitude,
    longitude: row.longitude,
    fitScore: row.fit_score,
    fitBand: row.fit_band,
    contactabilityScore: row.contactability_score,
    contactabilityBand: row.contactability_band,
    tags: parseJson<Record<string, unknown>>(row.tags_json, {}),
    facts: parseJson<Record<string, unknown>>(row.facts_json, {}),
    raw: parseJson<Record<string, unknown>>(row.raw_json, {}),
    scoreExplain: parseJson<Record<string, unknown>>(row.score_explain_json, {}),
    needsManualContactResearch: row.needs_manual_contact_research === 1,
    provenance: parseJson<Record<string, unknown>>(row.provenance_json, {}),
    enrichment: parseJson<Record<string, unknown>>(row.enrichment_json, {}),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export async function insertProspects(
  db: D1Database,
  prospects: ProspectInsert[],
): Promise<number> {
  if (prospects.length === 0) return 0;
  const now = nowIso();
  const statements = prospects.map((prospect) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO prospects
          (id, run_id, segment_id, source, source_id, category, company_key,
           name, website, phone, email, address, city, state, postcode,
           latitude, longitude, tags_json, facts_json, raw_json, provenance_json,
           enrichment_json, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newId(),
        prospect.runId,
        prospect.segmentId,
        prospect.source ?? "geoapify",
        prospect.sourceId ?? null,
        prospect.category ?? null,
        prospect.companyKey,
        prospect.name,
        prospect.website ?? null,
        prospect.phone ?? null,
        prospect.email ?? null,
        prospect.address ?? null,
        prospect.city ?? null,
        prospect.state ?? null,
        prospect.postcode ?? null,
        prospect.latitude ?? null,
        prospect.longitude ?? null,
        jsonText(prospect.tags ?? {}),
        jsonText(prospect.facts ?? {}),
        jsonText(prospect.raw ?? {}),
        jsonText(prospect.provenance ?? {}),
        jsonText(prospect.enrichment ?? {}),
        prospect.status ?? "raw",
        now,
        now,
      ),
  );
  const results = await db.batch(statements);
  return results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0);
}

export async function listProspectsForEnrichment(
  db: D1Database,
  runId: string,
  limit: number,
): Promise<Prospect[]> {
  const rows = await db
    .prepare(
      `SELECT * FROM prospects
        WHERE run_id = ? AND status = 'valid' AND website IS NOT NULL AND website != ''
        ORDER BY created_at ASC
        LIMIT ?`,
    )
    .bind(runId, limit)
    .all<ProspectRow>();
  return rows.results.map(toProspect);
}

export interface ProspectEnrichmentUpdate {
  id: string;
  facts: Record<string, unknown>;
  provenance: Record<string, unknown>;
  enrichment: Record<string, unknown>;
  status: "enriched";
}

export async function updateProspectEnrichments(
  db: D1Database,
  updates: ProspectEnrichmentUpdate[],
): Promise<number> {
  if (updates.length === 0) return 0;
  const now = nowIso();
  const statements = updates.map((update) =>
    db
      .prepare(
        `UPDATE prospects
            SET facts_json = ?, provenance_json = ?, enrichment_json = ?,
                status = ?, updated_at = ?
          WHERE id = ?`,
      )
      .bind(
        jsonText(update.facts),
        jsonText(update.provenance),
        jsonText(update.enrichment),
        update.status,
        now,
        update.id,
      ),
  );
  const results = await db.batch(statements);
  return results.reduce((sum, result) => sum + (result.meta.changes ?? 0), 0);
}

export async function getNextProspectForExtraction(
  db: D1Database,
  runId: string,
): Promise<Prospect | null> {
  const row = await db
    .prepare(
      `SELECT * FROM prospects
        WHERE run_id = ? AND status = 'enriched'
          AND COALESCE(json_extract(enrichment_json, '$.usable'), 0) = 1
        ORDER BY created_at ASC
        LIMIT 1`,
    )
    .bind(runId)
    .first<ProspectRow>();
  return row ? toProspect(row) : null;
}

export interface ProspectScoreUpdate {
  id: string;
  status: "scored" | "not_scored" | "below_floor";
  tags: Record<string, unknown>;
  fitScore: number | null;
  fitBand: string | null;
  contactabilityScore: number | null;
  contactabilityBand: string | null;
  scoreExplain: Record<string, unknown>;
  needsManualContactResearch: boolean;
  provenance: Record<string, unknown>;
}

export async function updateProspectScore(
  db: D1Database,
  update: ProspectScoreUpdate,
): Promise<number> {
  const result = await db
    .prepare(
      `UPDATE prospects
          SET tags_json = ?, fit_score = ?, fit_band = ?, contactability_score = ?,
              contactability_band = ?, score_explain_json = ?,
              needs_manual_contact_research = ?, provenance_json = ?,
              status = ?, updated_at = ?
        WHERE id = ? AND status IN ('enriched', 'scored', 'not_scored', 'below_floor')`,
    )
    .bind(
      jsonText(update.tags),
      update.fitScore,
      update.fitBand,
      update.contactabilityScore,
      update.contactabilityBand,
      jsonText(update.scoreExplain),
      update.needsManualContactResearch ? 1 : 0,
      jsonText(update.provenance),
      update.status,
      nowIso(),
      update.id,
    )
    .run();
  return result.meta.changes ?? 0;
}

export async function markNotScoredProspects(
  db: D1Database,
  runId: string,
  reason: string,
  detail?: string,
): Promise<number> {
  const explain = jsonText({ version: 1, reason, detail });
  const result = await db
    .prepare(
      `UPDATE prospects
          SET status = 'not_scored', fit_score = NULL, fit_band = NULL,
              contactability_score = NULL, contactability_band = NULL,
              needs_manual_contact_research = 1, score_explain_json = ?,
              updated_at = ?
        WHERE run_id = ? AND status IN ('enriched', 'valid')
          AND COALESCE(json_extract(enrichment_json, '$.usable'), 0) != 1`,
    )
    .bind(explain, nowIso(), runId)
    .run();
  return result.meta.changes ?? 0;
}

export interface UnscorableProspect {
  id: string;
  facts: Record<string, unknown>;
}

export async function listUnscorableProspects(
  db: D1Database,
  runId: string,
): Promise<UnscorableProspect[]> {
  const rows = await db
    .prepare(
      `SELECT id, facts_json FROM prospects
        WHERE run_id = ? AND status IN ('enriched', 'valid')
          AND COALESCE(json_extract(enrichment_json, '$.usable'), 0) != 1
        ORDER BY created_at ASC`,
    )
    .bind(runId)
    .all<{ id: string; facts_json: string }>();
  return rows.results.map((row) => ({
    id: row.id,
    facts: parseJson<Record<string, unknown>>(row.facts_json, {}),
  }));
}

export async function markProspectNotScored(
  db: D1Database,
  id: string,
  reason: string,
  detail?: string,
): Promise<number> {
  const explain = jsonText({ version: 1, reason, detail });
  const result = await db
    .prepare(
      `UPDATE prospects
          SET status = 'not_scored', fit_score = NULL, fit_band = NULL,
              contactability_score = NULL, contactability_band = NULL,
              needs_manual_contact_research = 1, score_explain_json = ?,
              updated_at = ?
        WHERE id = ? AND status IN ('enriched', 'valid')`,
    )
    .bind(explain, nowIso(), id)
    .run();
  return result.meta.changes ?? 0;
}

export async function markRemainingEnrichedNotScored(
  db: D1Database,
  runId: string,
  reason: string,
  detail?: string,
): Promise<number> {
  const explain = jsonText({ version: 1, reason, detail });
  const result = await db
    .prepare(
      `UPDATE prospects
          SET status = 'not_scored', needs_manual_contact_research = 1,
              score_explain_json = ?, updated_at = ?
        WHERE run_id = ? AND status = 'enriched'`,
    )
    .bind(explain, nowIso(), runId)
    .run();
  return result.meta.changes ?? 0;
}

export async function listProspectsByRun(db: D1Database, runId: string): Promise<Prospect[]> {
  const rows = await db
    .prepare(
      `SELECT * FROM prospects WHERE run_id = ?
        ORDER BY CASE WHEN fit_score IS NULL THEN 1 ELSE 0 END,
                 fit_score DESC, contactability_score DESC, created_at ASC`,
    )
    .bind(runId)
    .all<ProspectRow>();
  return rows.results.map(toProspect);
}

export interface ProspectReviewFilter {
  statuses?: string[];
  needsManualContactResearch?: boolean;
}

export async function listProspectsForReview(
  db: D1Database,
  runId: string,
  filter: ProspectReviewFilter = {},
): Promise<Prospect[]> {
  const clauses = ["run_id = ?"];
  const binds: (string | number | null)[] = [runId];
  const statuses = filter.statuses ?? [];
  if (statuses.length > 0) {
    clauses.push(`status IN (${statuses.map(() => "?").join(", ")})`);
    binds.push(...statuses);
  }
  if (filter.needsManualContactResearch) {
    clauses.push("needs_manual_contact_research = 1");
  }
  const rows = await db
    .prepare(
      `SELECT * FROM prospects WHERE ${clauses.join(" AND ")}
        ORDER BY CASE WHEN fit_score IS NULL THEN 1 ELSE 0 END,
                 fit_score DESC, contactability_score DESC, created_at ASC`,
    )
    .bind(...binds)
    .all<ProspectRow>();
  return rows.results.map(toProspect);
}


interface ReviewProspectRow extends ProspectRow {
  run_area_text: string;
  run_resolved_label: string | null;
  run_mode: string;
  run_status: string;
  run_created_at: string;
}

export async function listReviewProspects(
  db: D1Database,
  filter: ProspectReviewFilter = {},
): Promise<ReviewProspect[]> {
  const clauses: string[] = [];
  const binds: (string | number | null)[] = [];
  const statuses = filter.statuses ?? [];
  if (statuses.length > 0) {
    clauses.push(`p.status IN (${statuses.map(() => "?").join(", ")})`);
    binds.push(...statuses);
  }
  if (filter.needsManualContactResearch) {
    clauses.push("p.needs_manual_contact_research = 1");
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = await db
    .prepare(
      `SELECT p.*, r.area_text AS run_area_text, r.resolved_label AS run_resolved_label,
              r.mode AS run_mode, r.status AS run_status, r.created_at AS run_created_at
         FROM prospects p
         JOIN runs r ON r.id = p.run_id
         ${where}
        ORDER BY CASE WHEN p.fit_score IS NULL THEN 1 ELSE 0 END,
                 p.fit_score DESC, p.contactability_score DESC, p.created_at DESC
        LIMIT 500`,
    )
    .bind(...binds)
    .all<ReviewProspectRow>();
  return rows.results.map((row) => ({
    ...toProspect(row),
    runAreaText: row.run_area_text,
    runResolvedLabel: row.run_resolved_label,
    runMode: row.run_mode === "demo" ? "demo" : "full",
    runStatus: row.run_status,
    runCreatedAt: row.run_created_at,
  }));
}

export interface ProspectContactUpdate {
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  needsManualContactResearch?: boolean;
}

export async function updateProspectContact(
  db: D1Database,
  id: string,
  patch: ProspectContactUpdate,
): Promise<Prospect | null> {
  const sets: string[] = [];
  const binds: (string | number | null)[] = [];
  if (patch.phone !== undefined) {
    sets.push("phone = ?");
    binds.push(patch.phone);
  }
  if (patch.email !== undefined) {
    sets.push("email = ?");
    binds.push(patch.email);
  }
  if (patch.website !== undefined) {
    sets.push("website = ?");
    binds.push(patch.website);
  }
  if (patch.needsManualContactResearch !== undefined) {
    sets.push("needs_manual_contact_research = ?");
    binds.push(patch.needsManualContactResearch ? 1 : 0);
  }
  if (sets.length === 0) return getProspect(db, id);
  sets.push("updated_at = ?");
  binds.push(nowIso());
  binds.push(id);
  await db
    .prepare(`UPDATE prospects SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...binds)
    .run();
  return getProspect(db, id);
}

export async function getProspect(db: D1Database, id: string): Promise<Prospect | null> {
  const row = await db.prepare("SELECT * FROM prospects WHERE id = ?").bind(id).first<ProspectRow>();
  return row ? toProspect(row) : null;
}

export async function setProspectStatus(
  db: D1Database,
  id: string,
  status: string,
): Promise<Prospect | null> {
  await db
    .prepare("UPDATE prospects SET status = ?, updated_at = ? WHERE id = ?")
    .bind(status, nowIso(), id)
    .run();
  return getProspect(db, id);
}
