import { nowIso } from "../util";

export interface AddSuppressionInput {
  companyKey: string;
  reason?: string | null;
  requestedBy: string;
  expiresAt?: string | null;
}

export async function isSuppressed(db: D1Database, companyKey: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS found FROM do_not_contact WHERE company_key = ?
       UNION ALL
       SELECT 1 AS found FROM do_not_contact_requests WHERE company_key = ? AND status = 'pending'
       LIMIT 1`,
    )
    .bind(companyKey, companyKey)
    .first<{ found: number }>();
  return row?.found === 1;
}

export async function getSuppressedKeys(
  db: D1Database,
  companyKeys: string[],
): Promise<Set<string>> {
  const unique = [...new Set(companyKeys.filter(Boolean))];
  if (unique.length === 0) return new Set();
  const found = new Set<string>();
  for (let start = 0; start < unique.length; start += 90) {
    const chunk = unique.slice(start, start + 90);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = await db
      .prepare(
        `SELECT company_key FROM do_not_contact WHERE company_key IN (${placeholders})
         UNION
         SELECT company_key FROM do_not_contact_requests
         WHERE status = 'pending' AND company_key IN (${placeholders})`,
      )
      .bind(...chunk, ...chunk)
      .all<{ company_key: string }>();
    for (const row of rows.results) found.add(row.company_key);
  }
  return found;
}

export async function addSuppression(db: D1Database, input: AddSuppressionInput): Promise<void> {
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO do_not_contact
        (company_key, reason, requested_at, requested_by, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (company_key) DO UPDATE SET
         reason = excluded.reason,
         requested_at = excluded.requested_at,
         requested_by = excluded.requested_by,
         expires_at = excluded.expires_at`,
    )
    .bind(input.companyKey, input.reason ?? null, now, input.requestedBy, input.expiresAt ?? null)
    .run();
}

export async function removeSuppression(db: D1Database, companyKey: string): Promise<void> {
  await db
    .prepare("DELETE FROM do_not_contact WHERE company_key = ?")
    .bind(companyKey)
    .run();
}

export async function getSnoozedUntilByKey(
  db: D1Database,
  companyKeys: string[],
  now = nowIso(),
): Promise<Map<string, string>> {
  const unique = [...new Set(companyKeys.filter(Boolean))];
  const result = new Map<string, string>();
  for (let start = 0; start < unique.length; start += 90) {
    const chunk = unique.slice(start, start + 90);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = await db
      .prepare(
        `SELECT company_key, MAX(snooze_until) AS snooze_until
         FROM prospect_snoozes
         WHERE lifted_at IS NULL AND snooze_until > ? AND company_key IN (${placeholders})
         GROUP BY company_key`,
      )
      .bind(now, ...chunk)
      .all<{ company_key: string; snooze_until: string }>();
    for (const row of rows.results) {
      result.set(row.company_key, row.snooze_until);
    }
  }
  return result;
}

export async function getSnoozedKeys(
  db: D1Database,
  companyKeys: string[],
  now = nowIso(),
): Promise<Set<string>> {
  return new Set((await getSnoozedUntilByKey(db, companyKeys, now)).keys());
}
