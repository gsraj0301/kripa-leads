import { z } from "zod";
import { FitBandSchema } from "./common";

export const QUALIFICATION_CHANNELS = ["call", "email"] as const;
export const QualificationChannelSchema = z.enum(QUALIFICATION_CHANNELS);
export type QualificationChannel = z.infer<typeof QualificationChannelSchema>;

export const QualificationOutcomeKindSchema = z.enum([
  "initial",
  "neutral",
  "positive",
  "snooze",
  "opt_out",
]);
export type QualificationOutcomeKind = z.infer<typeof QualificationOutcomeKindSchema>;

export const QualificationOutcomeSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]*$/, "Use lowercase keys such as qualified_opportunity."),
  label: z.string().trim().min(1).max(80),
  kind: QualificationOutcomeKindSchema,
});
export type QualificationOutcome = z.infer<typeof QualificationOutcomeSchema>;

export const QualificationServiceSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]*$/, "Use lowercase service keys such as gst."),
  label: z.string().trim().min(1).max(80),
});
export type QualificationService = z.infer<typeof QualificationServiceSchema>;

export const REQUIRED_QUALIFICATION_OUTCOMES = {
  not_contacted: "initial",
  no_response: "neutral",
  follow_up: "neutral",
  interested: "positive",
  qualified_opportunity: "positive",
  not_interested: "snooze",
  asked_not_to_contact: "opt_out",
} as const satisfies Record<string, QualificationOutcomeKind>;

export const QualificationConfigSchema = z
  .object({
    snoozeMonths: z.number().int().min(1).max(24),
    outcomes: z.array(QualificationOutcomeSchema).min(1),
    services: z.array(QualificationServiceSchema),
  })
  .superRefine((config, ctx) => {
    const outcomeKeys = new Set<string>();
    for (const outcome of config.outcomes) {
      if (outcomeKeys.has(outcome.key)) {
        ctx.addIssue({ code: "custom", message: `duplicate outcome key ${outcome.key}` });
      }
      outcomeKeys.add(outcome.key);
      const requiredKind = (REQUIRED_QUALIFICATION_OUTCOMES as Record<string, string>)[outcome.key];
      if (requiredKind && outcome.kind !== requiredKind) {
        ctx.addIssue({
          code: "custom",
          message: `outcome ${outcome.key} must keep kind ${requiredKind}`,
        });
      }
    }
    for (const [key, kind] of Object.entries(REQUIRED_QUALIFICATION_OUTCOMES)) {
      const found = config.outcomes.find((outcome) => outcome.key === key);
      if (!found) {
        ctx.addIssue({ code: "custom", message: `missing required outcome ${key}` });
      } else if (found.kind !== kind) {
        ctx.addIssue({ code: "custom", message: `outcome ${key} must keep kind ${kind}` });
      }
    }
    const serviceKeys = new Set<string>();
    for (const service of config.services) {
      if (serviceKeys.has(service.key)) {
        ctx.addIssue({ code: "custom", message: `duplicate service key ${service.key}` });
      }
      serviceKeys.add(service.key);
    }
  });

export type QualificationConfig = z.infer<typeof QualificationConfigSchema>;

export const QUALIFICATION_DEFAULTS: QualificationConfig = {
  snoozeMonths: 9,
  outcomes: [
    { key: "not_contacted", label: "Not contacted", kind: "initial" },
    { key: "no_response", label: "No response", kind: "neutral" },
    { key: "follow_up", label: "Follow-up requested", kind: "neutral" },
    { key: "interested", label: "Interested", kind: "positive" },
    { key: "qualified_opportunity", label: "Qualified opportunity", kind: "positive" },
    { key: "not_interested", label: "Not interested", kind: "snooze" },
    { key: "asked_not_to_contact", label: "Asked not to contact", kind: "opt_out" },
  ],
  services: [
    { key: "gst", label: "GST" },
    { key: "roc", label: "ROC / MCA compliance" },
    { key: "bookkeeping", label: "Bookkeeping & accounting" },
    { key: "payroll", label: "Payroll" },
    { key: "income_tax", label: "Income tax" },
    { key: "audit", label: "Audit & assurance" },
    { key: "virtual_cfo", label: "Virtual CFO" },
    { key: "company_registration", label: "Company registration" },
  ],
};

export const QUALIFICATION_INITIAL_STAGE = "not_contacted";
export const QUALIFICATION_POSITIVE_OUTCOMES = ["interested", "qualified_opportunity"] as const;
export const QUALIFICATION_SNOOZE_OUTCOME = "not_interested";
export const QUALIFICATION_OPT_OUT_OUTCOME = "asked_not_to_contact";

export function qualificationOutcome(
  config: Pick<QualificationConfig, "outcomes">,
  key: string | null | undefined,
): QualificationOutcome | null {
  if (!key) return null;
  return config.outcomes.find((outcome) => outcome.key === key) ?? null;
}

export function outcomeKind(
  config: Pick<QualificationConfig, "outcomes">,
  key: string | null | undefined,
): QualificationOutcomeKind | null {
  return qualificationOutcome(config, key)?.kind ?? null;
}

export function isPositiveOutcome(key: string | null | undefined): boolean {
  return key === "interested" || key === "qualified_opportunity";
}

export function isAttemptOutcome(
  config: Pick<QualificationConfig, "outcomes">,
  key: string,
): boolean {
  return config.outcomes.some(
    (outcome) => outcome.key === key && outcome.kind !== "initial",
  );
}

export function attemptOutcomes(
  config: Pick<QualificationConfig, "outcomes">,
): QualificationOutcome[] {
  return config.outcomes.filter((outcome) => outcome.kind !== "initial");
}

export function addMonthsIso(from: Date, months: number): string {
  const target = new Date(from.getTime());
  const day = target.getUTCDate();
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString();
}

export function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year = 0, month = 0, day = 0] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export const GlobalQualificationFilterSchema = z.object({
  runId: z.string().trim().min(1).max(120).optional(),
  segmentId: z.string().trim().min(1).max(120).optional(),
  fitBand: FitBandSchema.optional(),
  minFitScore: z.number().int().min(0).max(100).optional(),
  maxFitScore: z.number().int().min(0).max(100).optional(),
});
export type GlobalQualificationFilter = z.infer<typeof GlobalQualificationFilterSchema>;
