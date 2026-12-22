import type { Prospect, Run } from "@kripa/shared";

export class ApiRequestError extends Error {
  status: number;
  code?: string;
  details?: unknown;
  constructor(status: number, message: string, code?: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function readErrorBody(response: Response): Promise<{
  message: string;
  code?: string;
  details?: unknown;
}> {
  try {
    const body = (await response.json()) as {
      error?: { message?: string; code?: string; details?: unknown };
    };
    return {
      message: body.error?.message ?? `Request failed (${response.status}).`,
      code: body.error?.code,
      details: body.error?.details,
    };
  } catch {
    return { message: `Request failed (${response.status}).` };
  }
}

export async function readError(response: Response): Promise<string> {
  return (await readErrorBody(response)).message;
}

export async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    const parsed = await readErrorBody(response);
    let message = parsed.message;
    if (response.status === 401) {
      message = "Your session has expired. Sign in again through Cloudflare Access.";
    } else if (response.status === 403) {
      message = message || "You do not have permission for this action.";
    }
    throw new ApiRequestError(response.status, message, parsed.code, parsed.details);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function runStatusLabel(status: string): string {
  switch (status) {
    case "planned":
      return "Ready to start";
    case "queued":
      return "Queued for next reset";
    case "discovering":
      return "Finding businesses";
    case "enriching":
      return "Checking websites";
    case "scoring":
      return "Scoring prospects";
    case "running":
      return "Running";
    case "paused":
      return "Paused for AI budget";
    case "completed":
      return "Completed";
    case "exported":
      return "Exported";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return status;
  }
}

export function runStatusChipClass(status: string): string {
  if (status === "completed" || status === "exported") return "chip chip-ok";
  if (status === "failed" || status === "cancelled") return "chip chip-urgent";
  if (status === "discovering" || status === "enriching" || status === "scoring" || status === "running") {
    return "chip chip-brand";
  }
  if (status === "planned" || status === "queued" || status === "paused") return "chip chip-warn";
  return "chip chip-neutral";
}

export function prospectStatusLabel(status: string): string {
  switch (status) {
    case "scored":
      return "Scored";
    case "below_floor":
      return "Below bar";
    case "not_scored":
      return "Not assessed";
    case "qualified":
      return "Qualified";
    case "rejected":
      return "Rejected";
    case "exported":
      return "Exported";
    case "raw":
      return "Raw";
    case "valid":
      return "Contact found";
    case "enriched":
      return "Website checked";
    default:
      return status;
  }
}

export function prospectStatusChipClass(status: string): string {
  if (status === "qualified") return "chip chip-brand";
  if (status === "rejected") return "chip chip-urgent";
  if (status === "below_floor") return "chip chip-warn";
  if (status === "not_scored") return "chip chip-neutral";
  if (status === "scored") return "chip chip-ok";
  return "chip chip-neutral";
}

export function hasReviewableProspects(run: Run): boolean {
  const counts = run.counts;
  return (
    counts.scored > 0 ||
    counts.belowFloor > 0 ||
    counts.notScored > 0 ||
    counts.qualified > 0 ||
    counts.rejected > 0
  );
}

export function isRunActive(status: string): boolean {
  return (
    status === "discovering" ||
    status === "enriching" ||
    status === "scoring" ||
    status === "running"
  );
}

export function isRunWaiting(status: string): boolean {
  return status === "planned" || status === "queued" || status === "paused";
}

export function runPollMs(statuses: string[]): number | null {
  if (statuses.some((status) => isRunActive(status))) return 3000;
  if (statuses.includes("queued")) return 15000;
  if (statuses.includes("paused")) return 60000;
  return null;
}

export function scoringEmailOf(prospect: Prospect): string | null {
  const explain = prospect.scoreExplain as {
    contactability?: {
      reachableChannel?: {
        parts?: { email?: string | null };
      };
    };
  } | null;
  return explain?.contactability?.reachableChannel?.parts?.email ?? prospect.email ?? null;
}

export function notScoredTextOf(prospect: Prospect): string | null {
  if (prospect.status !== "not_scored") return null;
  const explain = prospect.scoreExplain as { reason?: string; detail?: string } | null;
  if (!explain) return "This business could not be assessed from its website.";
  return `${explain.reason ?? "Could not assess fit"}${explain.detail ? ` — ${explain.detail}` : ""}`;
}

export function notScoredBreakdown(
  run: Run,
): Array<{ reason: string; count: number; label: string }> {
  if (!run.counts || run.counts.notScored === 0) return [];
  const reasonCounts: Record<string, number> = {};
  if (run.counts.extractionFailures > 0) reasonCounts.extraction_failed = run.counts.extractionFailures;
  if (run.counts.skippedNoWebsite > 0) reasonCounts.no_website = run.counts.skippedNoWebsite;
  if (run.counts.enrichmentFailures > 0) reasonCounts.unreadable_website = run.counts.enrichmentFailures;
  const other =
    (run.counts.notScored ?? 0) -
    (reasonCounts.extraction_failed ?? 0) -
    (reasonCounts.no_website ?? 0) -
    (reasonCounts.unreadable_website ?? 0);
  if (other > 0) reasonCounts.other = other;
  const labels: Record<string, string> = {
    extraction_failed: "AI reading failed (can be retried later)",
    no_website: "No website listed",
    unreadable_website: "Website could not be read",
    other: "Not enough readable text",
  };
  return Object.entries(reasonCounts).map(([reason, count]) => ({
    reason,
    count,
    label: labels[reason] ?? reason,
  }));
}

export const REVIEW_FILTERS = [
  ["all", "All"],
  ["scored", "Scored"],
  ["below_floor", "Below bar"],
  ["not_scored", "Not assessed"],
  ["qualified", "Qualified"],
  ["rejected", "Rejected"],
] as const;

export const REVIEWABLE_STATUS_VALUES = [
  "scored",
  "below_floor",
  "not_scored",
  "qualified",
  "rejected",
] as const;

export function reviewEventLabel(eventType: string): string {
  switch (eventType) {
    case "prospect_edited":
      return "Contact details edited";
    case "prospect_qualified":
      return "Approved";
    case "prospect_rejected":
      return "Rejected";
    case "prospect_review_reset":
      return "Returned to review";
    default:
      return eventType.replace(/_/g, " ");
  }
}
