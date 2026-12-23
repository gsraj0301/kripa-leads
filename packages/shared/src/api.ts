import { z } from "zod";
import { BoundarySchema } from "./boundary";
import { IsoDateSchema } from "./common";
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
