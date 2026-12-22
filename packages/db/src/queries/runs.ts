import {
  RunSchema,
  RunStatusSchema,
  type Run,
  type RunCounts,
} from "@kripa/shared";
import type { RunRow } from "../types";
import { jsonText, newId, nowIso, parseJson } from "../util";

export interface CreateRunInput {
  id?: string;
  status?: "planned" | "queued";
  queuedAt?: string | null;
  nextAttemptAt?: string | null;
  queueRequiredCredits?: number | null;
  areaText: string;
  resolvedPlaceId: string | null;
  resolvedLabel: string | null;
  segmentIds: string[];
  includePreviouslyDelivered: boolean;
  mode: string;
  plan: Record<string, unknown>;
  segmentsSnapshot: Record<string, unknown>;
  scoringSnapshot: Record<string, unknown>;
  scoringConfigVersion: number;
}

function toRun(row: RunRow): Run {
  return RunSchema.parse({
    id: row.id,
    areaText: row.area_text,
    resolvedPlaceId: row.resolved_place_id,
    resolvedLabel: row.resolved_label,
    segmentIds: parseJson<string[]>(row.segment_ids_json, []),
    includePreviouslyDelivered: row.include_previously_delivered === 1,
    mode: row.mode,
    plan: parseJson<Record<string, unknown>>(row.plan_json, {}),
    segmentsSnapshot: parseJson<Record<string, unknown>>(row.segments_snapshot_json, {}),
    scoringSnapshot: parseJson<Record<string, unknown>>(row.scoring_snapshot_json, {}),
    scoringConfigVersion: row.scoring_config_version,
    status: row.status,
    counts: parseJson<RunCounts>(row.counts_json, {} as RunCounts),
    queuedAt: row.queued_at ?? null,
    nextAttemptAt: row.queue_next_attempt_at ?? null,
    queueRequiredCredits: row.queue_required_credits ?? null,
    queueAttempts: Number(row.queue_attempts ?? 0),
    queueLastError: row.queue_last_error ?? null,
    pausedUntil: row.paused_until ?? null,
    pauseReason: row.pause_reason ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export async function createRun(db: D1Database, input: CreateRunInput): Promise<Run> {
  const id = input.id ?? newId();
  const status = input.status ?? "planned";
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO runs
        (id, area_text, resolved_place_id, resolved_label, segment_ids_json,
         include_previously_delivered, mode, plan_json, segments_snapshot_json,
         scoring_snapshot_json, scoring_config_version, status, counts_json,
         queued_at, queue_next_attempt_at, queue_required_credits, queue_attempts,
         queue_last_error, paused_until, pause_reason, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, 0, NULL, NULL, NULL, ?, ?)`,
    )
    .bind(
      id,
      input.areaText,
      input.resolvedPlaceId,
      input.resolvedLabel,
      jsonText(input.segmentIds),
      input.includePreviouslyDelivered ? 1 : 0,
      input.mode,
      jsonText(input.plan),
      jsonText(input.segmentsSnapshot),
      jsonText(input.scoringSnapshot),
      input.scoringConfigVersion,
      status,
      input.queuedAt ?? null,
      input.nextAttemptAt ?? null,
      input.queueRequiredCredits ?? null,
      now,
      now,
    )
    .run();
  const run = await getRun(db, id);
  if (!run) throw new Error("run missing after insert");
  return run;
}

export async function getRun(db: D1Database, id: string): Promise<Run | null> {
  const row = await db.prepare("SELECT * FROM runs WHERE id = ?").bind(id).first<RunRow>();
  return row ? toRun(row) : null;
}

export async function listRuns(db: D1Database, limit = 50): Promise<Run[]> {
  const rows = await db
    .prepare("SELECT * FROM runs ORDER BY created_at DESC LIMIT ?")
    .bind(limit)
    .all<RunRow>();
  return rows.results.map(toRun);
}

export async function updateRunStatus(
  db: D1Database,
  id: string,
  status: string,
  counts?: RunCounts,
): Promise<Run | null> {
  const parsedStatus = RunStatusSchema.parse(status);
  const now = nowIso();
  await db
    .prepare(
      `UPDATE runs
          SET status = ?, counts_json = COALESCE(?, counts_json), updated_at = ?
        WHERE id = ?`,
    )
    .bind(parsedStatus, counts ? jsonText(counts) : null, now, id)
    .run();
  return getRun(db, id);
}

export async function updateRunCounts(
  db: D1Database,
  id: string,
  counts: RunCounts,
): Promise<void> {
  await db
    .prepare("UPDATE runs SET counts_json = ?, updated_at = ? WHERE id = ?")
    .bind(jsonText(counts), nowIso(), id)
    .run();
}

export interface EnrichmentSummary {
  enriched: number;
  skippedNoWebsite: number;
  pagesFetched: number;
  failures: number;
  robotsBlocked: number;
  failureReasons: Record<string, number>;
}

export function classifyEnrichmentFailure(reason: string): string {
  const value = reason.toLowerCase();
  const http = value.match(/^http (\d{3})/);
  if (http) return `http_${http[1]}`;
  if (value.includes("dead_site") || value.includes("nxdomain")) return "dead_site";
  if (value.includes("unsupported content type")) return "non_html";
  if (value.includes("robots")) return "robots";
  if (value.includes("doh lookup") || value.includes("no a or aaaa") || value.includes("dns")) {
    return "dns_failure";
  }
  if (value.includes("redirect")) return "redirect";
  if (value.includes("timeout") || value.includes("timed out") || value.includes("aborted")) {
    return "timeout";
  }
  if (value.includes("enotfound") || value.includes("eai_again")) return "network_dns";
  if (
    value.includes("fetch failed") ||
    value.includes("network") ||
    value.includes("connection lost") ||
    value.includes("internal error")
  ) {
    return "network";
  }
  if (value.includes("ssrf") || value.includes("blocked") || value.includes("private")) {
    return "ssrf_blocked";
  }
  if (value.includes("budget")) return "budget";
  return "other";
}

export async function summarizeEnrichment(
  db: D1Database,
  runId: string,
): Promise<EnrichmentSummary> {
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN COALESCE(json_extract(enrichment_json, '$.pagesFetched'), 0) > 0 THEN 1 ELSE 0 END), 0) AS enriched,
         COALESCE(SUM(CASE WHEN status <> 'raw' AND (website IS NULL OR website = '') THEN 1 ELSE 0 END), 0) AS skipped_no_website,
         COALESCE(SUM(COALESCE(json_extract(enrichment_json, '$.pagesFetched'), 0)), 0) AS pages_fetched,
         COALESCE(SUM(CASE WHEN json_extract(enrichment_json, '$.failed') = 1 THEN 1 ELSE 0 END), 0) AS failures,
         COALESCE(SUM(CASE WHEN json_extract(enrichment_json, '$.robotsBlocked') = 1 THEN 1 ELSE 0 END), 0) AS robots_blocked
       FROM prospects
       WHERE run_id = ?`,
    )
    .bind(runId)
    .first<{
      enriched: number;
      skipped_no_website: number;
      pages_fetched: number;
      failures: number;
      robots_blocked: number;
    }>();

  const factsRows = await db
    .prepare("SELECT facts_json FROM prospects WHERE run_id = ?")
    .bind(runId)
    .all<{ facts_json: string }>();
  const failureReasons: Record<string, number> = {};
  for (const item of factsRows.results) {
    const facts = parseJson<{ websiteFailureReason?: unknown }>(item.facts_json, {});
    if (typeof facts.websiteFailureReason === "string" && facts.websiteFailureReason.trim()) {
      const reason = classifyEnrichmentFailure(facts.websiteFailureReason);
      failureReasons[reason] = (failureReasons[reason] ?? 0) + 1;
    }
  }

  return {
    enriched: Number(row?.enriched ?? 0),
    skippedNoWebsite: Number(row?.skipped_no_website ?? 0),
    pagesFetched: Number(row?.pages_fetched ?? 0),
    failures: Number(row?.failures ?? 0),
    robotsBlocked: Number(row?.robots_blocked ?? 0),
    failureReasons,
  };
}

export interface ScoringSummary {
  scored: number;
  notScored: number;
  belowFloor: number;
  extractionFailures: number;
}

export async function summarizeScoring(db: D1Database, runId: string): Promise<ScoringSummary> {
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'scored' THEN 1 ELSE 0 END), 0) AS scored,
         COALESCE(SUM(CASE WHEN status = 'not_scored' THEN 1 ELSE 0 END), 0) AS not_scored,
         COALESCE(SUM(CASE WHEN status = 'below_floor' THEN 1 ELSE 0 END), 0) AS below_floor,
         (SELECT COUNT(*) FROM events WHERE run_id = ? AND event_type = 'extraction_failed') AS extraction_failures
       FROM prospects
       WHERE run_id = ?`,
    )
    .bind(runId, runId)
    .first<{
      scored: number;
      not_scored: number;
      below_floor: number;
      extraction_failures: number;
    }>();
  return {
    scored: Number(row?.scored ?? 0),
    notScored: Number(row?.not_scored ?? 0),
    belowFloor: Number(row?.below_floor ?? 0),
    extractionFailures: Number(row?.extraction_failures ?? 0),
  };
}

export interface ReviewSummary {
  qualified: number;
  rejected: number;
}

export async function summarizeReview(db: D1Database, runId: string): Promise<ReviewSummary> {
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'qualified' THEN 1 ELSE 0 END), 0) AS qualified,
         COALESCE(SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END), 0) AS rejected
       FROM prospects
       WHERE run_id = ?`,
    )
    .bind(runId)
    .first<{ qualified: number; rejected: number }>();
  return {
    qualified: Number(row?.qualified ?? 0),
    rejected: Number(row?.rejected ?? 0),
  };
}

export interface GroqUsageSummary {
  calls: number;
  tokensUsed: number;
  tokensIn: number;
  tokensOut: number;
  quoteFailures: number;
  quoteChecks: number;
  countFailures: number;
  countChecks: number;
}

export async function summarizeGroqUsage(
  db: D1Database,
  runId: string,
): Promise<GroqUsageSummary> {
  const row = await db
    .prepare(
      `SELECT
         COUNT(*) AS calls,
         COALESCE(SUM(COALESCE(json_extract(payload_json, '$.totalTokens'), 0)), 0) AS tokens_used,
         COALESCE(SUM(COALESCE(json_extract(payload_json, '$.promptTokens'), 0)), 0) AS tokens_in,
         COALESCE(SUM(COALESCE(json_extract(payload_json, '$.completionTokens'), 0)), 0) AS tokens_out,
         COALESCE(SUM(COALESCE(json_extract(payload_json, '$.quoteFailures'), 0)), 0) AS quote_failures,
         COALESCE(SUM(COALESCE(json_extract(payload_json, '$.quoteChecks'), 0)), 0) AS quote_checks,
         COALESCE(SUM(COALESCE(json_extract(payload_json, '$.countFailures'), 0)), 0) AS count_failures,
         COALESCE(SUM(COALESCE(json_extract(payload_json, '$.countChecks'), 0)), 0) AS count_checks
       FROM events
       WHERE run_id = ? AND event_type = 'groq_usage'`,
    )
    .bind(runId)
    .first<{
      calls: number;
      tokens_used: number;
      tokens_in: number;
      tokens_out: number;
      quote_failures: number;
      quote_checks: number;
      count_failures: number;
      count_checks: number;
    }>();
  return {
    calls: Number(row?.calls ?? 0),
    tokensUsed: Number(row?.tokens_used ?? 0),
    tokensIn: Number(row?.tokens_in ?? 0),
    tokensOut: Number(row?.tokens_out ?? 0),
    quoteFailures: Number(row?.quote_failures ?? 0),
    quoteChecks: Number(row?.quote_checks ?? 0),
    countFailures: Number(row?.count_failures ?? 0),
    countChecks: Number(row?.count_checks ?? 0),
  };
}

export async function getGroqUsageOnDate(
  db: D1Database,
  datePrefix: string,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(COALESCE(json_extract(payload_json, '$.totalTokens'), 0)), 0) AS tokens
         FROM events
        WHERE event_type = 'groq_usage' AND created_at LIKE ?`,
    )
    .bind(`${datePrefix}%`)
    .first<{ tokens: number }>();
  return Number(row?.tokens ?? 0);
}

export async function getRunGroqTokens(db: D1Database, runId: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(COALESCE(json_extract(payload_json, '$.totalTokens'), 0)), 0) AS tokens
         FROM events
        WHERE run_id = ? AND event_type = 'groq_usage'`,
    )
    .bind(runId)
    .first<{ tokens: number }>();
  return Number(row?.tokens ?? 0);
}

export async function getCreditsUsedOnDate(
  db: D1Database,
  datePrefix: string,
): Promise<number> {
  const rows = await db
    .prepare("SELECT counts_json FROM runs WHERE created_at >= ? AND created_at < ?")
    .bind(`${datePrefix}T00:00:00.000Z`, `${datePrefix}T23:59:59.999Z`)
    .all<{ counts_json: string }>();
  let total = 0;
  for (const row of rows.results) {
    const counts = parseJson<{ creditsUsed?: number }>(row.counts_json, {});
    total += typeof counts.creditsUsed === "number" ? counts.creditsUsed : 0;
  }
  return total;
}

export async function updateRunStatusIf(
  db: D1Database,
  id: string,
  fromStatus: string,
  toStatus: string,
  counts?: RunCounts,
): Promise<Run | null> {
  const from = RunStatusSchema.parse(fromStatus);
  const to = RunStatusSchema.parse(toStatus);
  const now = nowIso();
  const result = await db
    .prepare(
      `UPDATE runs
          SET status = ?, counts_json = COALESCE(?, counts_json), updated_at = ?
        WHERE id = ? AND status = ?`,
    )
    .bind(to, counts ? jsonText(counts) : null, now, id, from)
    .run();
  if ((result.meta.changes ?? 0) === 0) return null;
  return getRun(db, id);
}

export async function updateRunPlanAndBoundary(
  db: D1Database,
  id: string,
  input: {
    boundary: unknown;
    plan: Record<string, unknown>;
    scoringSnapshot: Record<string, unknown>;
  },
): Promise<Run | null> {
  await db
    .prepare(
      `UPDATE runs
          SET plan_json = ?, scoring_snapshot_json = ?, updated_at = ?
        WHERE id = ?`,
    )
    .bind(jsonText(input.plan), jsonText(input.scoringSnapshot), nowIso(), id)
    .run();
  return getRun(db, id);
}

export async function updateQueuedRun(
  db: D1Database,
  id: string,
  input: {
    nextAttemptAt?: string | null;
    lastError?: string | null;
    incrementAttempts?: boolean;
    requiredCredits?: number | null;
    queuedAt?: string | null;
  },
): Promise<Run | null> {
  const sets: string[] = ["updated_at = ?"];
  const values: unknown[] = [nowIso()];
  if (input.queuedAt !== undefined) {
    sets.push("queued_at = COALESCE(queued_at, ?)");
    values.push(input.queuedAt);
  }
  if (input.nextAttemptAt !== undefined) {
    sets.push("queue_next_attempt_at = ?");
    values.push(input.nextAttemptAt);
  }
  if (input.lastError !== undefined) {
    sets.push("queue_last_error = ?");
    values.push(input.lastError);
  }
  if (input.requiredCredits !== undefined) {
    sets.push("queue_required_credits = ?");
    values.push(input.requiredCredits);
  }
  if (input.incrementAttempts) sets.push("queue_attempts = queue_attempts + 1");
  values.push(id);
  await db.prepare(`UPDATE runs SET ${sets.join(", ")} WHERE id = ?`).bind(...values).run();
  return getRun(db, id);
}

export async function listDueQueuedRuns(
  db: D1Database,
  now: string,
  limit = 1,
): Promise<Run[]> {
  const rows = await db
    .prepare(
      `SELECT * FROM runs
        WHERE status = 'queued'
          AND (queue_next_attempt_at IS NULL OR queue_next_attempt_at <= ?)
        ORDER BY queued_at ASC, created_at ASC
        LIMIT ?`,
    )
    .bind(now, limit)
    .all<RunRow>();
  return rows.results.map(toRun);
}

export async function claimQueuedRun(
  db: D1Database,
  id: string,
  now: string,
): Promise<Run | null> {
  const result = await db
    .prepare(
      `UPDATE runs
          SET status = 'discovering', queue_next_attempt_at = NULL,
              queue_last_error = NULL, updated_at = ?
        WHERE id = ? AND status = 'queued'
          AND (queue_next_attempt_at IS NULL OR queue_next_attempt_at <= ?)`,
    )
    .bind(now, id, now)
    .run();
  if ((result.meta.changes ?? 0) === 0) return null;
  return getRun(db, id);
}

export async function requeueRun(
  db: D1Database,
  id: string,
  input: { nextAttemptAt: string; lastError: string; incrementAttempts?: boolean },
): Promise<Run | null> {
  const now = nowIso();
  const bump = input.incrementAttempts ? ", queue_attempts = queue_attempts + 1" : "";
  const result = await db
    .prepare(
      `UPDATE runs
          SET status = 'queued', queue_next_attempt_at = ?, queue_last_error = ?,
              updated_at = ?${bump}
        WHERE id = ? AND status IN ('queued', 'discovering')`,
    )
    .bind(input.nextAttemptAt, input.lastError, now, id)
    .run();
  if ((result.meta.changes ?? 0) === 0) return null;
  return getRun(db, id);
}

export async function updateRunPause(
  db: D1Database,
  id: string,
  input: { pausedUntil: string | null; reason: string | null },
): Promise<Run | null> {
  await db
    .prepare(
      `UPDATE runs
          SET paused_until = ?, pause_reason = ?, updated_at = ?
        WHERE id = ?`,
    )
    .bind(input.pausedUntil, input.reason, nowIso(), id)
    .run();
  return getRun(db, id);
}
