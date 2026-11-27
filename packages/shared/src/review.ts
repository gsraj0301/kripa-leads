import { z } from "zod";
import { ProspectStatusSchema } from "./common";

export const ReviewActionSchema = z.enum(["approve", "reject", "reset"]);
export type ReviewAction = z.infer<typeof ReviewActionSchema>;

export const REVIEWABLE_STATUSES = [
  "scored",
  "below_floor",
  "not_scored",
  "qualified",
  "rejected",
] as const;
export type ReviewableStatus = (typeof REVIEWABLE_STATUSES)[number];

export type DerivedStatus = "scored" | "below_floor" | "not_scored";
export type ProspectStatus = z.infer<typeof ProspectStatusSchema>;

export const ProspectContactPatchSchema = z.object({
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().max(200).email().nullable().optional(),
  website: z.string().trim().max(500).url().nullable().optional(),
  needsManualContactResearch: z.boolean().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});
export type ProspectContactPatch = z.infer<typeof ProspectContactPatchSchema>;

export const ReviewNoteSchema = z
  .object({ note: z.string().trim().max(500).optional() })
  .default({});
export type ReviewNote = z.infer<typeof ReviewNoteSchema>;

export function isReviewableStatus(status: string): status is ReviewableStatus {
  return (REVIEWABLE_STATUSES as readonly string[]).includes(status);
}

export function scoreDerivedStatus(
  fitScore: number | null,
  fitBand: string | null,
): DerivedStatus {
  if (fitScore === null) return "not_scored";
  if (fitBand === "below_floor" || fitBand === "excluded") return "below_floor";
  return "scored";
}

export function nextReviewStatus(
  current: string,
  action: ReviewAction,
  derived: DerivedStatus,
): ProspectStatus | null {
  if (!isReviewableStatus(current)) return null;
  if (action === "approve") return "qualified";
  if (action === "reject") return "rejected";
  if (current === "qualified" || current === "rejected") return derived;
  return null;
}
