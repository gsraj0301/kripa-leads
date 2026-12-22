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

export class DemoBudgetExceeded extends Error {
  constructor(public readonly used: number, public readonly limit: number) {
    super(
      `Demo external-subrequest budget exhausted: ${used}/${limit} used. Stopping the demo run before exceeding the Workers Free plan cap.`,
    );
    this.name = "DemoBudgetExceeded";
  }
}

export interface BudgetedFetch {
  fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  used: () => number;
  limit: number;
}

export function createBudgetedFetch(limit: number): BudgetedFetch {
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
      throw new DemoBudgetExceeded(used, limit);
    }
    used += 1;
    return globalFetch(input, init);
  };
  return { fetch: fetchFn, used: () => used, limit };
}
