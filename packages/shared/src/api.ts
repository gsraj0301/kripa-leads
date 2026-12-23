import { z } from "zod";
import { BoundarySchema } from "./boundary";
import { ContactabilityBandSchema, FitBandSchema, IsoDateSchema } from "./common";
import {
  GlobalQualificationFilterSchema,
  QualificationChannelSchema,
  QualificationOutcomeKindSchema,
  isAttemptOutcome,
  isValidDateOnly,
  type QualificationConfig,
} from "./qualification";
import { ProspectSchema } from "./prospect";
import { RunSchema } from "./run";
import { SegmentSchema } from "./segment";
import { SettingsApproveSchema, SettingsSchema, SettingsUpdateSchema } from "./settings";

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  service: z.string(),
  environment: z.string(),
  now: z.string().datetime(),
});

export const MeResponseSchema = z.object({
  actor: z.object({
    email: z.string().email(),
    mode: z.enum(["access", "dev"]),
  }),
  role: z.enum(["admin", "reviewer"]),
  logoutUrl: z.string().url().nullable(),
});

export const SegmentsResponseSchema = z.object({
  segments: z.array(SegmentSchema),
});

export const SettingsResponseSchema = z.object({
  settings: SettingsSchema,
});

export const GeocodeRequestSchema = z.object({
  area: z.string().trim().min(2).max(200),
  countryCode: z
    .string()
    .regex(/^[a-z]{2}$/, "Use a lowercase ISO country code")
    .optional(),
});

export const RunCreateSchema = z.object({
  areaText: z.string().trim().min(2).max(200),
  resolvedPlaceId: z.string().trim().min(1).max(200),
  resolvedLabel: z.string().trim().min(1).max(300),
  segmentIds: z.array(z.string().min(1)).min(1),
  includePreviouslyDelivered: z.boolean().default(false),
  mode: z.enum(["demo", "full"]).optional(),
  queueIfInsufficient: z.boolean().default(false),
  boundary: BoundarySchema.optional(),
  geocodeCredits: z.number().int().min(0).max(100).default(0),
});

export const RunResponseSchema = z.object({ run: RunSchema });
export const RunListResponseSchema = z.object({ runs: z.array(RunSchema) });
export const RunCancelSchema = z.object({ note: z.string().trim().max(500).optional() });
export const StartRunSchema = z.object({ queueIfInsufficient: z.boolean().default(false) });
export const ProspectListResponseSchema = z.object({ prospects: z.array(ProspectSchema) });
export const ReviewProspectSchema = ProspectSchema.extend({
  runAreaText: z.string(),
  runResolvedLabel: z.string().nullable(),
  runMode: z.enum(["demo", "full"]),
  runStatus: z.string(),
  runCreatedAt: IsoDateSchema,
});
export const ReviewProspectListResponseSchema = z.object({
  prospects: z.array(ReviewProspectSchema),
});
export const ProspectResponseSchema = z.object({ prospect: ProspectSchema });

export const EventSchema = z.object({
  id: z.string().min(1),
  runId: z.string().nullable(),
  prospectId: z.string().nullable(),
  eventType: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  actorEmail: z.string().nullable(),
  createdAt: IsoDateSchema,
});

export const EventsResponseSchema = z.object({ events: z.array(EventSchema) });

export const ProspectListQuerySchema = z.object({
  status: z.string().optional(),
  manual: z.enum(["0", "1"]).optional(),
});



export const GridStatusSchema = z.enum(["active", "archived"]);

export const GridWriteSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(1000).default(""),
  segmentIds: z.array(z.string().trim().min(1)).min(1),
  reviewerEmails: z.array(z.string().trim().toLowerCase().email()).default([]),
});
export const GridCreateSchema = GridWriteSchema;
export const GridUpdateSchema = GridWriteSchema.extend({
  status: GridStatusSchema.default("active"),
});

export const GridSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  segmentIds: z.array(z.string()),
  reviewerEmails: z.array(z.string()),
  status: GridStatusSchema,
  leadCount: z.number().int().min(0),
  activeLeadCount: z.number().int().min(0),
  hiddenLeadCount: z.number().int().min(0),
  pendingDoNotContactCount: z.number().int().min(0),
  createdBy: z.string().nullable(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export const GridListResponseSchema = z.object({ grids: z.array(GridSchema) });
export const GridResponseSchema = z.object({ grid: GridSchema });

export const GridAttemptSchema = z.object({
  id: z.string().min(1),
  gridId: z.string().min(1),
  gridLeadId: z.string().min(1),
  prospectId: z.string().min(1),
  companyKey: z.string().min(1),
  attemptDate: IsoDateSchema,
  attemptedAt: IsoDateSchema,
  channel: QualificationChannelSchema,
  outcomeKey: z.string().min(1),
  outcomeLabel: z.string().min(1),
  outcomeKind: QualificationOutcomeKindSchema,
  note: z.string().nullable(),
  actorEmail: z.string().nullable(),
  voidedAt: IsoDateSchema.nullable(),
  voidReason: z.string().nullable(),
  createdAt: IsoDateSchema,
});

export const GridLeadSchema = z.object({
  id: z.string().min(1),
  gridId: z.string().min(1),
  prospectId: z.string().min(1),
  runId: z.string().min(1),
  segmentId: z.string().min(1),
  companyKey: z.string().min(1),
  name: z.string().min(1),
  website: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  runAreaText: z.string(),
  fitScore: z.number().nullable(),
  fitBand: FitBandSchema.nullable(),
  contactabilityBand: ContactabilityBandSchema.nullable(),
  stageKey: z.string().min(1),
  stageLabel: z.string().min(1),
  stageKind: QualificationOutcomeKindSchema,
  stageChangedAt: IsoDateSchema,
  attemptsCount: z.number().int().min(0),
  lastAttemptAt: IsoDateSchema.nullable(),
  lastContactAt: IsoDateSchema.nullable(),
  serviceInterestKeys: z.array(z.string()),
  followUpDate: z.string().nullable(),
  hidden: z.boolean(),
  hiddenReason: z.string().nullable(),
  snoozedUntil: IsoDateSchema.nullable(),
  suppressed: z.boolean(),
  pendingDoNotContact: z.boolean(),
  revision: z.number().int().min(0),
  addedAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
  updatedBy: z.string().nullable(),
  history: z.array(GridAttemptSchema),
});
export const GridLeadListResponseSchema = z.object({ leads: z.array(GridLeadSchema) });

export const GridLeadUpdateSchema = z.object({
  expectedRevision: z.number().int().min(0),
  expectedUpdatedAt: IsoDateSchema,
  serviceInterestKeys: z.array(z.string().trim().min(1)).optional(),
  followUpDate: z.string().nullable().optional(),
}).refine((value) => value.followUpDate == null || isValidDateOnly(value.followUpDate), {
  message: "followUpDate must be YYYY-MM-DD",
  path: ["followUpDate"],
});
export const GridAttemptCreateSchema = z.object({
  expectedRevision: z.number().int().min(0),
  expectedUpdatedAt: IsoDateSchema,
  attemptDate: z.string().datetime({ offset: true }),
  channel: QualificationChannelSchema,
  outcomeKey: z.string().trim().min(1),
  note: z.string().trim().max(2000).optional(),
});

export const GridBulkAddSchema = GlobalQualificationFilterSchema.extend({
  prospectIds: z.array(z.string().min(1)).max(500).optional(),
  ignoreIds: z.array(z.string().min(1)).max(500).optional(),
}).refine((value) => value.minFitScore == null || value.maxFitScore == null || value.minFitScore <= value.maxFitScore, {
  message: "minFitScore must be <= maxFitScore",
  path: ["minFitScore"],
});
export const GridDuplicateConflictSchema = z.object({
  prospectId: z.string(),
  name: z.string(),
  otherGridId: z.string(),
  otherGridName: z.string(),
  otherLeadId: z.string(),
  otherRevision: z.number().int().min(0),
  otherUpdatedAt: IsoDateSchema,
  latestStageLabel: z.string(),
  latestStageKey: z.string(),
});
export const GridBulkAddResponseSchema = z.object({
  added: z.number().int().min(0),
  skippedExisting: z.number().int().min(0),
  skippedSnoozed: z.number().int().min(0),
  skippedSuppressed: z.number().int().min(0),
  skippedDuplicate: z.number().int().min(0),
  duplicates: z.array(GridDuplicateConflictSchema),
  grid: GridSchema,
});

export const GridCandidateSchema = z.object({
  prospectId: z.string(),
  runId: z.string(),
  runAreaText: z.string(),
  segmentId: z.string(),
  companyKey: z.string(),
  name: z.string(),
  website: z.string().nullable(),
  city: z.string().nullable(),
  fitScore: z.number().nullable(),
  fitBand: FitBandSchema.nullable(),
  status: z.string(),
  eligible: z.boolean(),
  excludedReason: z.string().nullable(),
  duplicate: GridDuplicateConflictSchema.nullable(),
  snoozedUntil: IsoDateSchema.nullable(),
});
export const GridCandidatesResponseSchema = z.object({
  meta: z.object({
    totalApproved: z.number().int().min(0),
    eligible: z.number().int().min(0),
    excludedExisting: z.number().int().min(0),
    excludedSnoozed: z.number().int().min(0),
    excludedSuppressed: z.number().int().min(0),
    excludedDuplicate: z.number().int().min(0),
  }),
  candidates: z.array(GridCandidateSchema),
});

export const GridMoveSchema = z.object({
  targetGridId: z.string().min(1),
  expectedRevision: z.number().int().min(0),
  expectedUpdatedAt: IsoDateSchema,
});
export const GridMoveResponseSchema = z.object({
  moved: z.boolean(),
  sourceGridId: z.string(),
  targetGrid: GridSchema,
  lead: GridLeadSchema,
});

export const GridLeadMutationResponseSchema = z.object({
  lead: GridLeadSchema,
  grid: GridSchema,
});

export const GridLeadDeleteSchema = z.object({
  expectedRevision: z.number().int().min(0),
  expectedUpdatedAt: IsoDateSchema,
});

export const DoNotContactRequestSchema = z.object({
  id: z.string().min(1),
  companyKey: z.string().min(1),
  name: z.string().min(1),
  website: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  gridLeadId: z.string().min(1),
  gridId: z.string().min(1),
  gridName: z.string().min(1),
  prospectId: z.string().min(1),
  attemptId: z.string().min(1),
  attemptDate: IsoDateSchema,
  note: z.string().nullable(),
  actorEmail: z.string().nullable(),
  status: z.enum(["pending", "confirmed", "dismissed"]),
  createdAt: IsoDateSchema,
  resolvedAt: IsoDateSchema.nullable(),
  resolvedBy: z.string().nullable(),
  resolutionNote: z.string().nullable(),
  memberships: z.array(z.object({
    gridId: z.string(),
    gridName: z.string(),
    stageKey: z.string(),
    stageLabel: z.string(),
    hidden: z.boolean(),
  })),
});
export const DoNotContactRequestListResponseSchema = z.object({
  requests: z.array(DoNotContactRequestSchema),
});
export const DoNotContactResolutionSchema = z.object({
  action: z.enum(["confirm", "dismiss"]),
  note: z.string().trim().max(1000).optional(),
}).superRefine((value, ctx) => {
  if (value.action === "dismiss" && !value.note?.trim()) {
    ctx.addIssue({ code: "custom", message: "A note is required to dismiss an opt-out attempt", path: ["note"] });
  }
});
export const DoNotContactResolutionResponseSchema = z.object({
  request: DoNotContactRequestSchema,
});

export const QualificationReportQuerySchema = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  runId: z.string().optional(),
  segmentId: z.string().optional(),
}).refine((value) => !value.from || isValidDateOnly(value.from), { message: "from must be YYYY-MM-DD", path: ["from"] })
  .refine((value) => !value.to || isValidDateOnly(value.to), { message: "to must be YYYY-MM-DD", path: ["to"] })
  .refine((value) => !value.from || !value.to || value.from <= value.to, { message: "from must be on or before to", path: ["from"] });

export const QualificationReportRowSchema = z.object({
  key: z.string(),
  label: z.string(),
  called: z.number().int().min(0),
  interested: z.number().int().min(0),
  qualifiedOpportunities: z.number().int().min(0),
  interestRate: z.number().nullable(),
});
export const QualificationReportSchema = z.object({
  generatedAt: IsoDateSchema,
  from: z.string(),
  to: z.string(),
  runId: z.string().nullable(),
  segmentId: z.string().nullable(),
  calledCompanies: z.number().int().min(0),
  interestedCompanies: z.number().int().min(0),
  qualifiedOpportunities: z.number().int().min(0),
  interestRate: z.number().nullable(),
  byFitBand: z.array(QualificationReportRowSchema),
  byBusinessType: z.array(QualificationReportRowSchema),
  definition: z.string(),
});
export const QualificationReportResponseSchema = z.object({ report: QualificationReportSchema });

export const GridCreateRequestSchema = GridCreateSchema;
export const GridUpdateRequestSchema = GridUpdateSchema;

export function validateGridAttemptOutcome(
  config: Pick<QualificationConfig, "outcomes">,
  outcomeKey: string,
): boolean {
  return isAttemptOutcome(config, outcomeKey);
}

export { SettingsApproveSchema, SettingsSchema, SettingsUpdateSchema };

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type MeResponse = z.infer<typeof MeResponseSchema>;
export type SegmentsResponse = z.infer<typeof SegmentsResponseSchema>;
export type SettingsResponse = z.infer<typeof SettingsResponseSchema>;
export type GeocodeRequest = z.infer<typeof GeocodeRequestSchema>;
export type RunCreate = z.infer<typeof RunCreateSchema>;
export type RunResponse = z.infer<typeof RunResponseSchema>;
export type RunListResponse = z.infer<typeof RunListResponseSchema>;
export type ProspectListResponse = z.infer<typeof ProspectListResponseSchema>;
export type ReviewProspect = z.infer<typeof ReviewProspectSchema>;
export type ReviewProspectListResponse = z.infer<typeof ReviewProspectListResponseSchema>;
export type ProspectResponse = z.infer<typeof ProspectResponseSchema>;
export type Event = z.infer<typeof EventSchema>;
export type EventsResponse = z.infer<typeof EventsResponseSchema>;
export type ProspectListQuery = z.infer<typeof ProspectListQuerySchema>;
export type GridStatus = z.infer<typeof GridStatusSchema>;
export type GridWrite = z.infer<typeof GridWriteSchema>;
export type Grid = z.infer<typeof GridSchema>;
export type GridListResponse = z.infer<typeof GridListResponseSchema>;
export type GridResponse = z.infer<typeof GridResponseSchema>;
export type GridAttempt = z.infer<typeof GridAttemptSchema>;
export type GridLead = z.infer<typeof GridLeadSchema>;
export type GridLeadListResponse = z.infer<typeof GridLeadListResponseSchema>;
export type GridLeadUpdate = z.infer<typeof GridLeadUpdateSchema>;
export type GridAttemptCreate = z.infer<typeof GridAttemptCreateSchema>;
export type GridBulkAdd = z.infer<typeof GridBulkAddSchema>;
export type GridDuplicateConflict = z.infer<typeof GridDuplicateConflictSchema>;
export type GridBulkAddResponse = z.infer<typeof GridBulkAddResponseSchema>;
export type GridCandidate = z.infer<typeof GridCandidateSchema>;
export type GridCandidatesResponse = z.infer<typeof GridCandidatesResponseSchema>;
export type GridMove = z.infer<typeof GridMoveSchema>;
export type GridMoveResponse = z.infer<typeof GridMoveResponseSchema>;
export type GridLeadMutationResponse = z.infer<typeof GridLeadMutationResponseSchema>;
export type GridLeadDelete = z.infer<typeof GridLeadDeleteSchema>;
export type DoNotContactRequest = z.infer<typeof DoNotContactRequestSchema>;
export type DoNotContactRequestListResponse = z.infer<typeof DoNotContactRequestListResponseSchema>;
export type DoNotContactResolution = z.infer<typeof DoNotContactResolutionSchema>;
export type DoNotContactResolutionResponse = z.infer<typeof DoNotContactResolutionResponseSchema>;
export type QualificationReportQuery = z.infer<typeof QualificationReportQuerySchema>;
export type QualificationReportRow = z.infer<typeof QualificationReportRowSchema>;
export type QualificationReport = z.infer<typeof QualificationReportSchema>;
export type QualificationReportResponse = z.infer<typeof QualificationReportResponseSchema>;
