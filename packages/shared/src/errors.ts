import { ZodError } from "zod";

export function isZodError(error: unknown): error is ZodError {
  return error instanceof ZodError;
}

export function formatZodError(error: ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
    .join("; ");
}

export function isResourceLimitError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("too many subrequests") ||
    lower.includes("exceeded cpu") ||
    lower.includes("memory limit") ||
    lower.includes("worker exceeded")
  );
}

export class SubrequestBudgetExceeded extends Error {
  constructor(
    public readonly used: number,
    public readonly limit: number,
    public readonly label: string = "Run",
  ) {
    super(
      `${label} external-subrequest budget exhausted: ${used}/${limit} used. Stopping before exceeding the configured plan limit.`,
    );
    this.name = "SubrequestBudgetExceeded";
  }
}

/** @deprecated Use SubrequestBudgetExceeded. Kept for older imports. */
export class DemoBudgetExceeded extends SubrequestBudgetExceeded {
  constructor(used: number, limit: number) {
    super(used, limit, "Demo");
  }
}

export interface BudgetedFetch {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  used: () => number;
  limit: number;
}

export function createBudgetedFetch(limit: number, label = "Run"): BudgetedFetch {
  let used = 0;
  const globalFetch = globalThis.fetch as typeof fetch;
  const fetchFn: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = async (
    input,
    init,
  ) => {
    // Count the attempt before the call: Workers counts every external subrequest
    // (including failed ones and redirects), so we must stop before crossing the
    // plan cap rather than after. This keeps the demo under the hard limit.
    if (used + 1 > limit) {
      throw new SubrequestBudgetExceeded(used, limit, label);
    }
    used += 1;
    return globalFetch(input, init);
  };
  return { fetch: fetchFn, used: () => used, limit };
}

export function sanitizeErrorMessage(message: string): string {
  return message
    .replace(/([?&]apiKey=)[^&\s]+/gi, "$1[redacted]")
    .replace(/(authorization:\s*bearer\s+)\S+/gi, "$1[redacted]")
    .replace(/(\bbearer\s+)[A-Za-z0-9._~+/=-]+/g, "$1[redacted]")
    .replace(/\b(gsk_|sk-)[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}
