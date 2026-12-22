import type { DailyBudgetLedgerRow, RunBudgetHoldRow } from "../types";
import { nowIso } from "../util";

export interface GeoapifyDailyUsage {
  day: string;
  dailyBudget: number;
  used: number;
  held: number;
  available: number;
  resetsAt: string;
}

export function nextUtcReset(value: Date | number | string = new Date()): string {
  const date = new Date(value);
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1),
  ).toISOString();
}

export function utcDayKey(value: Date | number | string = new Date()): string {
  return new Date(value).toISOString().slice(0, 10);
}

async function ledgerRow(db: D1Database, day: string): Promise<DailyBudgetLedgerRow | null> {
  return db
    .prepare("SELECT day, used, updated_at FROM daily_budget_ledger WHERE day = ?")
    .bind(day)
    .first<DailyBudgetLedgerRow>();
}

/**
 * Creates the UTC-day ledger row. When the ledger is first introduced mid-day,
 * `seedCurrentDay` backfills prior run and standalone geocode spend once so the
 * daily limit is not accidentally reset at rollout.
 */
export async function ensureBudgetDay(
  db: D1Database,
  day: string,
  options: { seedCurrentDay?: boolean; now?: Date } = {},
): Promise<void> {
  const existing = await ledgerRow(db, day);
  if (existing) return;
  let initialUsed = 0;
  if (options.seedCurrentDay) {
    const start = `${day}T00:00:00.000Z`;
    const end = `${day}T23:59:59.999Z`;
    const runs = await db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(json_extract(counts_json, '$.creditsUsed'), 0)), 0) AS used
           FROM runs WHERE created_at >= ? AND created_at <= ?`,
      )
      .bind(start, end)
      .first<{ used: number }>();
    const geocodes = await db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(json_extract(payload_json, '$.creditsUsed'), 0)), 0) AS used
           FROM events
          WHERE event_type = 'geocode_search' AND created_at >= ? AND created_at <= ?`,
      )
      .bind(start, end)
      .first<{ used: number }>();
    initialUsed = Number(runs?.used ?? 0) + Number(geocodes?.used ?? 0);
  }
  await db
    .prepare(
      `INSERT OR IGNORE INTO daily_budget_ledger (day, used, updated_at)
       VALUES (?, ?, ?)`,
    )
    .bind(day, Math.max(0, Math.trunc(initialUsed)), (options.now ?? new Date()).toISOString())
    .run();
}

export async function getGeoapifyDailyUsage(
  db: D1Database,
  input: { day: string; dailyBudget: number; resetsAt?: string },
): Promise<GeoapifyDailyUsage> {
  const [ledger, holds] = await Promise.all([
    ledgerRow(db, input.day),
    db
      .prepare("SELECT COALESCE(SUM(amount), 0) AS held FROM run_budget_holds WHERE day = ?")
      .bind(input.day)
      .first<{ held: number }>(),
  ]);
  const used = Math.max(0, Number(ledger?.used ?? 0));
  const held = Math.max(0, Number(holds?.held ?? 0));
  const dailyBudget = Math.max(0, Math.trunc(input.dailyBudget));
  return {
    day: input.day,
    dailyBudget,
    used,
    held,
    available: Math.max(0, dailyBudget - used - held),
    resetsAt: input.resetsAt ?? nextUtcReset(),
  };
}

export async function getRunBudgetHold(
  db: D1Database,
  runId: string,
): Promise<RunBudgetHoldRow | null> {
  return db
    .prepare("SELECT * FROM run_budget_holds WHERE run_id = ?")
    .bind(runId)
    .first<RunBudgetHoldRow>();
}

export async function releaseRunBudgetHold(db: D1Database, runId: string): Promise<void> {
  await db.prepare("DELETE FROM run_budget_holds WHERE run_id = ?").bind(runId).run();
}

/**
 * Atomically reserves credits for a run if `dailyBudget - used - other holds`
 * can cover the amount. Reserve happens in a single conditional INSERT, so two
 * concurrent planning requests cannot both claim the same remaining credits.
 */
export async function reserveRunBudget(
  db: D1Database,
  input: {
    runId: string;
    day: string;
    amount: number;
    dailyBudget: number;
    now?: Date;
    replaceExisting?: boolean;
  },
): Promise<boolean> {
  const amount = Math.max(0, Math.trunc(input.amount));
  const dailyBudget = Math.max(0, Math.trunc(input.dailyBudget));
  const now = (input.now ?? new Date()).toISOString();
  await ensureBudgetDay(db, input.day);
  if (input.replaceExisting) await releaseRunBudgetHold(db, input.runId);

  const existing = await getRunBudgetHold(db, input.runId);
  if (existing) {
    if (existing.day === input.day && existing.amount >= amount) return true;
    return false;
  }

  const result = await db
    .prepare(
      `INSERT INTO run_budget_holds (run_id, day, amount, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?
        WHERE ? <= ? - COALESCE((SELECT used FROM daily_budget_ledger WHERE day = ?), 0)
                         - COALESCE((SELECT SUM(amount) FROM run_budget_holds WHERE day = ?), 0)
       ON CONFLICT(run_id) DO NOTHING`,
    )
    .bind(
      input.runId,
      input.day,
      amount,
      now,
      now,
      amount,
      dailyBudget,
      input.day,
      input.day,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

/**
 * Charges actual Geoapify credits for a run. The same number of credits is
 * removed from that run's reservation, so available credits do not drop twice.
 */
export async function recordRunGeoapifySpend(
  db: D1Database,
  input: { runId: string; day: string; amount: number; now?: Date },
): Promise<void> {
  const amount = Math.max(0, Math.trunc(input.amount));
  if (amount === 0) return;
  const now = (input.now ?? new Date()).toISOString();
  await ensureBudgetDay(db, input.day);
  await db.batch([
    db
      .prepare("UPDATE daily_budget_ledger SET used = used + ?, updated_at = ? WHERE day = ?")
      .bind(amount, now, input.day),
    db
      .prepare(
        `UPDATE run_budget_holds
            SET amount = MAX(0, amount - ?), updated_at = ?
          WHERE run_id = ? AND day = ?`,
      )
      .bind(amount, now, input.runId, input.day),
  ]);
}

/** Atomically charges a standalone provider call outside a run reservation. */
export async function consumeStandaloneGeoapifyCredits(
  db: D1Database,
  input: { day: string; amount: number; dailyBudget: number; now?: Date },
): Promise<boolean> {
  const amount = Math.max(0, Math.trunc(input.amount));
  const dailyBudget = Math.max(0, Math.trunc(input.dailyBudget));
  const now = (input.now ?? new Date()).toISOString();
  await ensureBudgetDay(db, input.day);
  const result = await db
    .prepare(
      `UPDATE daily_budget_ledger
          SET used = used + ?, updated_at = ?
        WHERE day = ?
          AND used + ? + COALESCE((SELECT SUM(amount) FROM run_budget_holds WHERE day = ?), 0) <= ?`,
    )
    .bind(amount, now, input.day, amount, input.day, dailyBudget)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function countQueuedRuns(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS waiting FROM runs WHERE status = 'queued'")
    .first<{ waiting: number }>();
  return Number(row?.waiting ?? 0);
}

export async function backfillRunGeoapifyUsage(
  db: D1Database,
  input: { runId: string; day: string; amount: number; now?: Date },
): Promise<void> {
  await recordRunGeoapifySpend(db, input);
}
