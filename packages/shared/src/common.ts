import { z } from "zod";

export const IsoDateSchema = z.string().datetime();
export const IdentifierSchema = z.string().min(1).max(120);

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    requestId: z.string().min(1).optional(),
    details: z.unknown().optional(),
  }),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

export const ObservabilitySchema = z.enum([
  "observed_true",
  "observed_false",
  "not_observable",
  "not_scored",
]);

export const FitBandSchema = z.enum([
  "excluded",
  "below_floor",
  "low",
  "medium",
  "high",
]);

export const ContactabilityBandSchema = z.enum(["none", "low", "medium", "high"]);

export const ProspectStatusSchema = z.enum([
  "raw",
  "valid",
  "enriched",
  "scored",
  "not_scored",
  "below_floor",
  "qualified",
  "rejected",
  "exported",
]);

export const EXPORTABLE_STATUSES = ["scored", "qualified"] as const;
export type ExportableStatus = (typeof EXPORTABLE_STATUSES)[number];

export const RunStatusSchema = z.enum([
  "planned",
  "queued",
  "discovering",
  "enriching",
  "scoring",
  "running",
  "paused",
  "completed",
  "exported",
  "failed",
  "cancelled",
]);
