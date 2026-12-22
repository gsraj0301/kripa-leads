import { z } from "zod";
import { IsoDateSchema } from "./common";
import type { CreditEstimate } from "./discovery";
import type { ExtractionEstimate } from "./estimate";
import type { FullConfig, SettingsConfig } from "./settings";

export function utcDayKey(value: Date | number | string = new Date()): string {
  return new Date(value).toISOString().slice(0, 10);
}

export function nextUtcReset(value: Date | number | string = new Date()): string {
  const date = new Date(value);
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1),
  ).toISOString();
}

export type RunMode = "demo" | "full";

export function runModeAvailable(
  config: Pick<SettingsConfig, "demo" | "full">,
  mode: RunMode,
): boolean {
  return mode === "full" ? config.full.enabled : config.demo.enabled;
}

export function defaultRunMode(config: Pick<SettingsConfig, "demo" | "full">): RunMode | null {
  if (config.full.enabled) return "full";
  if (config.demo.enabled) return "demo";
  return null;
}

/** Credits needed to execute discovery after planning credits are already spent. */
export function runExecutionRequirement(estimate: CreditEstimate): number {
  return Math.max(0, estimate.boundary) + Math.max(0, estimate.places) + Math.max(0, estimate.details);
}

export function remainingRunRequirement(
  estimate: CreditEstimate,
  boundaryDeferred: boolean,
): number {
  return (
    Math.max(0, estimate.places) +
    Math.max(0, estimate.details) +
    (boundaryDeferred ? Math.max(0, estimate.boundary) : 0)
  );
}

export interface ShortfallDetails {
  requiredCredits: number;
  availableCredits: number;
  shortfallCredits: number;
  dailyBudget: number;
  usedCredits: number;
  heldCredits: number;
  day: string;
  resetsAt: string;
}

export function shortfallDetails(requiredCredits: number, geoapify: {
  dailyBudget: number;
  used: number;
  held: number;
  available: number;
  day: string;
  resetsAt: string;
}): ShortfallDetails {
  return {
    requiredCredits,
    availableCredits: geoapify.available,
    shortfallCredits: Math.max(0, requiredCredits - geoapify.available),
    dailyBudget: geoapify.dailyBudget,
    usedCredits: geoapify.used,
    heldCredits: geoapify.held,
    day: geoapify.day,
    resetsAt: geoapify.resetsAt,
  };
}

export const GeoapifyUsageSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dailyBudget: z.number().int().min(0),
  used: z.number().int().min(0),
  held: z.number().int().min(0),
  available: z.number().int().min(0),
  resetsAt: IsoDateSchema,
});

export const GroqUsageSchema = z.object({
  dailyTokenBudget: z.number().int().min(0),
  used: z.number().int().min(0),
  remaining: z.number().int().min(0),
});

export const UsageResponseSchema = z.object({
  usage: z.object({
    geoapify: GeoapifyUsageSchema,
    groq: GroqUsageSchema,
    queuedRuns: z.number().int().min(0),
  }),
});

export type GeoapifyUsage = z.infer<typeof GeoapifyUsageSchema>;
export type GroqUsage = z.infer<typeof GroqUsageSchema>;
export type UsageResponse = z.infer<typeof UsageResponseSchema>;

export interface BudgetVerdict {
  mode: RunMode;
  canRunToday: boolean;
  requiredCredits: number;
  queuedRequirement: number;
  availableCredits: number;
  shortfallCredits: number;
  resetsAt: string;
  ai: ExtractionEstimate & {
    remainingTokens: number;
    mayPauseForTokens: boolean;
  };
}

export function budgetVerdict(input: {
  mode: RunMode;
  estimate: CreditEstimate;
  extraction: ExtractionEstimate;
  geoapify: { available: number; resetsAt: string };
  groq: { remaining: number };
}): BudgetVerdict {
  const requiredCredits = input.estimate.total;
  const queuedRequirement = runExecutionRequirement(input.estimate);
  return {
    mode: input.mode,
    canRunToday: requiredCredits <= input.geoapify.available,
    requiredCredits,
    queuedRequirement,
    availableCredits: input.geoapify.available,
    shortfallCredits: Math.max(0, requiredCredits - input.geoapify.available),
    resetsAt: input.geoapify.resetsAt,
    ai: {
      ...input.extraction,
      remainingTokens: input.groq.remaining,
      mayPauseForTokens: input.extraction.tokens > input.groq.remaining,
    },
  };
}

export function fullConfigOrDefault(config?: Partial<FullConfig>): FullConfig {
  return {
    enabled: config?.enabled ?? false,
    externalSubrequestBudget: config?.externalSubrequestBudget ?? 9_500,
  };
}
