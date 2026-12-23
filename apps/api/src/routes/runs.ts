import { Hono } from "hono";
import {
  consumeStandaloneGeoapifyCredits,
  createRun,
  ensureBudgetDay,
  ensureSettings,
  getDeliveredCompanyKeys,
  getRun,
  getRunBudgetHold,
  getSnoozedKeys,
  getSuppressedKeys,
  insertEvent,
  listProspectsByRun,
  listProspectsForReview,
  listRuns,
  nowIso,
  recordDelivery,
  recordExport,
  recordRunGeoapifySpend,
  releaseRunBudgetHold,
  reserveRunBudget,
  updateQueuedRun,
  updateRunStatus,
  updateRunStatusIf,
  isSuppressed,
} from "@kripa/db";
import {
  BoundarySchema,
  CreditBudgetError,
  EXPORTABLE_STATUSES,
  GeocodeRequestSchema,
  GeoapifyClient,
  GeoapifyError,
  ProspectListQuerySchema,
  ProspectStatusSchema,
  RunCancelSchema,
  RunCreateSchema,
  StartRunSchema,
  asRecord,
  asString,
  boundaryFromBbox,
  boundaryFromGeocodeCandidate,
  defaultRunMode,
  estimateDiscoveryCredits,
  featureGeometry,
  normalizeBBox,
  nextUtcReset,
  prioritizeDiscoveryCategories,
  remainingRunRequirement,
  runModeAvailable,
  sanitizeErrorMessage,
  shortfallDetails,
  utcDayKey,
  type Boundary,
  type CreditEstimate,
  type ProspectListResponse,
  type RunListResponse,
  type RunResponse,
} from "@kripa/shared";
import type { AppEnv } from "../env";
import { HttpError } from "../http";
import { requireAdmin } from "../auth";
import { getUsageResponse } from "../usage";

export const runRoutes = new Hono<AppEnv>();

function boundaryFromBboxWithGeocode(placeId: string, bbox: unknown, label: string | null = null): Boundary | null {
  return boundaryFromBbox(placeId, normalizeBBox(bbox), "geocode", label);
}

function geocodeError(error: unknown): HttpError {
  if (error instanceof CreditBudgetError) {
    return new HttpError(429, "credit_budget_exhausted", sanitizeErrorMessage(error.message));
  }
  if (error instanceof GeoapifyError) {
    return new HttpError(502, "geoapify_error", sanitizeErrorMessage(error.message));
  }
  return new HttpError(502, "geoapify_error", "Geoapify request failed.");
}

function estimateOf(plan: Record<string, unknown>): CreditEstimate {
  const raw = plan.estimate;
  if (!raw || typeof raw !== "object") {
    return { geocode: 0, boundary: 0, places: 0, details: 0, total: 0 };
  }
  const value = raw as Partial<CreditEstimate>;
  const geocode = Math.max(0, Number(value.geocode ?? 0));
  const boundary = Math.max(0, Number(value.boundary ?? 0));
  const places = Math.max(0, Number(value.places ?? 0));
  const details = Math.max(0, Number(value.details ?? 0));
  return {
    geocode,
    boundary,
    places,
    details,
    total: Math.max(0, Number(value.total ?? geocode + boundary + places + details)),
  };
}

interface BoundaryPlanningResult {
  boundary: Boundary | null;
  boundarySource: Boundary["source"] | "none";
  geocodeCredits: number;
  boundaryCredits: number;
  spent: number;
}

async function planBoundary(input: {
  apiKey: string | undefined;
  minIntervalMs: number;
  creditLimit: number;
  areaText: string;
  resolvedPlaceId: string;
  resolvedLabel: string;
  boundary: Boundary | null;
  defaultCountryCode: string | null;
}): Promise<BoundaryPlanningResult> {
  let boundary = input.boundary;
  let boundarySource: Boundary["source"] | "none" = boundary?.source ?? "none";
  let serverGeocoded = false;
  let geocodeCredits = 0;
  let boundaryCredits = 0;
  if (!input.apiKey || (boundary && boundary.kind === "polygon")) {
    return { boundary, boundarySource, geocodeCredits, boundaryCredits, spent: 0 };
  }

  const client = new GeoapifyClient({
    apiKey: input.apiKey,
    minIntervalMs: input.minIntervalMs,
    creditLimit: input.creditLimit,
  });
  try {
    if (!boundary) {
      serverGeocoded = true;
      const geocode = await client.geocode(input.areaText, {
        countryCode: input.defaultCountryCode,
      });
      geocodeCredits = client.creditsUsed;
      const candidate = geocode.find((item) => item.placeId === input.resolvedPlaceId) ?? null;
      boundary = boundaryFromGeocodeCandidate(
        candidate ?? { placeId: input.resolvedPlaceId, label: input.resolvedLabel },
      );
      boundarySource = boundary?.source ?? "none";
    }
    try {
      const feature = await client.placeBoundary(input.resolvedPlaceId, { label: input.resolvedLabel });
      const record = feature ? featureGeometry(feature) : null;
      const properties = record ? asRecord(record.properties) : null;
      const featurePlaceId = properties ? asString(properties.place_id) : null;
      const parsed = feature
        ? BoundarySchema.safeParse({
            kind: "polygon",
            source: "boundaries_api",
            placeId: featurePlaceId ?? input.resolvedPlaceId,
            label: input.resolvedLabel,
            geometry: featureGeometry(feature),
          })
        : null;
      if (parsed?.success) {
        boundary = parsed.data;
        boundarySource = "boundaries_api";
      }
    } catch {
      boundary =
        boundary ??
        boundaryFromBboxWithGeocode(input.resolvedPlaceId, null, input.resolvedLabel);
    }
    boundaryCredits = Math.max(0, client.creditsUsed - (serverGeocoded ? geocodeCredits : 0));
  } catch {
    boundary =
      boundary ?? boundaryFromBboxWithGeocode(input.resolvedPlaceId, null, input.resolvedLabel);
  }
  return {
    boundary,
    boundarySource,
    geocodeCredits,
    boundaryCredits,
    spent: client.creditsUsed,
  };
}

runRoutes.post("/geocode", requireAdmin, async (c) => {
  const body = GeocodeRequestSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  const apiKey = c.env.GEOAPIFY_API_KEY?.trim();
  if (!apiKey) {
    throw new HttpError(500, "geoapify_not_configured", "GEOAPIFY_API_KEY is not configured.");
  }

  const now = new Date();
  const day = utcDayKey(now);
  await ensureBudgetDay(c.env.DB, day, { seedCurrentDay: true, now });
  const usageResponse = await getUsageResponse(c.env.DB, settings, now);
  const before = usageResponse.usage.geoapify;
  if (before.available < 1) {
    throw new HttpError(
      429,
      "credit_budget_exhausted",
      `No Geoapify credits remain today (${before.used} used, ${before.held} held of ${before.dailyBudget}). Area search resumes after ${before.resetsAt}.`,
      shortfallDetails(1, before),
    );
  }
  const charged = await consumeStandaloneGeoapifyCredits(c.env.DB, {
    day,
    amount: 1,
    dailyBudget: settings.discovery.dailyCreditBudget,
    now,
  });
  if (!charged) {
    throw new HttpError(
      429,
      "credit_budget_exhausted",
      `No Geoapify credits remain today for area search. Try again after ${before.resetsAt}.`,
      shortfallDetails(1, before),
    );
  }

  const client = new GeoapifyClient({
    apiKey,
    minIntervalMs: settings.discovery.minIntervalMs,
    creditLimit: 1,
  });
  try {
    const candidates = await client.geocode(body.area, {
      countryCode: body.countryCode ?? settings.discovery.defaultCountryCode,
    });
    await insertEvent(c.env.DB, {
      eventType: "geocode_search",
      actorEmail: c.get("actor").email,
      payload: {
        area: body.area,
        countryCode: body.countryCode ?? settings.discovery.defaultCountryCode,
        candidates: candidates.length,
        creditsUsed: 1,
        day,
      },
    });
    return c.json({ candidates, creditsUsed: 1 });
  } catch (error) {
    throw geocodeError(error);
  }
});

runRoutes.get("/runs", requireAdmin, async (c) => {
  const runs = await listRuns(c.env.DB);
  return c.json({ runs } satisfies RunListResponse);
});

runRoutes.post("/runs", requireAdmin, async (c) => {
  const body = RunCreateSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  const requested = [...new Set(body.segmentIds)];
  const selected = settings.segments.filter(
    (segment) => requested.includes(segment.id) && segment.enabled,
  );
  if (selected.length !== requested.length) {
    throw new HttpError(
      400,
      "invalid_segments",
      "Every selected segment must exist and be enabled.",
    );
  }

  const mode = body.mode ?? defaultRunMode(settings);
  if (!mode || !runModeAvailable(settings, mode)) {
    throw new HttpError(
      409,
      "run_mode_unavailable",
      mode === "full"
        ? "Full runs are disabled in Settings. Enable Full or choose Demo."
        : "Demo runs are disabled in Settings. Enable Demo or choose Full.",
    );
  }
  const isDemo = mode === "demo";
  const demo = settings.demo;
  const allCategories = [...new Set(selected.flatMap((segment) => segment.categories))];
  const categories = isDemo
    ? prioritizeDiscoveryCategories(selected, demo.maxCategories)
    : allCategories;
  const maxResultsPerCategory = isDemo
    ? demo.maxPlaceDetails
    : settings.discovery.maxResultsPerCategory;
  const apiKey = c.env.GEOAPIFY_API_KEY?.trim();
  const boundaryNeedsLookup = Boolean(apiKey) && (!body.boundary || body.boundary.kind === "bbox");
  const boundaryReserve = boundaryNeedsLookup ? settings.discovery.boundaryCreditReserve : 0;
  const estimate = estimateDiscoveryCredits(categories.length, maxResultsPerCategory, boundaryReserve);

  const now = new Date();
  const day = utcDayKey(now);
  await ensureBudgetDay(c.env.DB, day, { seedCurrentDay: true, now });
  const usageResponse = await getUsageResponse(c.env.DB, settings, now);
  const geoapify = usageResponse.usage.geoapify;
  const runId = crypto.randomUUID();
  const queuedRequirement = remainingRunRequirement(estimate, boundaryNeedsLookup);
  const queuedAt = nowIso();
  const segmentsSnapshot = { segments: selected };
  const rubricsSnapshot = Object.fromEntries(
    selected.map((segment) => [segment.id, settings.rubrics[segment.id]]),
  );

  const reserved = await reserveRunBudget(c.env.DB, {
    runId,
    day,
    amount: estimate.total,
    dailyBudget: settings.discovery.dailyCreditBudget,
    now,
  });

  if (!reserved) {
    const shortfall = shortfallDetails(estimate.total, geoapify);
    if (!body.queueIfInsufficient) {
      throw new HttpError(
        400,
        "credit_budget_shortfall",
        `Estimated up to ${estimate.total} credits but only ${geoapify.available} remain today (${geoapify.used} used, ${geoapify.held} held of ${geoapify.dailyBudget}). Reduce scope, choose Demo, or queue for the next UTC reset at ${geoapify.resetsAt}.`,
        shortfall,
      );
    }
    if (queuedRequirement > settings.discovery.dailyCreditBudget) {
      throw new HttpError(
        400,
        "queue_requirement_exceeds_budget",
        `This run needs up to ${queuedRequirement} credits when it executes, which exceeds the daily budget of ${settings.discovery.dailyCreditBudget}. Reduce scope or choose Demo.`,
        {
          ...shortfall,
          requiredCredits: queuedRequirement,
          shortfallCredits: Math.max(0, queuedRequirement - geoapify.available),
        },
      );
    }
    const nextAttemptAt = nextUtcReset(now);
    const boundary = body.boundary ?? null;
    const boundarySource = boundary?.source ?? "none";
    const plan = {
      estimate,
      categories,
      mode,
      maxResultsPerCategory,
      minIntervalMs: settings.discovery.minIntervalMs,
      dailyCreditBudget: settings.discovery.dailyCreditBudget,
      usedToday: geoapify.used,
      boundary,
      boundarySource,
      boundaryDeferred: boundaryNeedsLookup,
      geocodeCredits: 0,
      boundaryCredits: 0,
      planningCredits: 0,
      clientGeocodeCredits: body.geocodeCredits,
      queueRequiredCredits: queuedRequirement,
    };
    const run = await createRun(c.env.DB, {
      id: runId,
      status: "queued",
      queuedAt,
      nextAttemptAt,
      queueRequiredCredits: queuedRequirement,
      areaText: body.areaText,
      resolvedPlaceId: body.resolvedPlaceId,
      resolvedLabel: body.resolvedLabel,
      segmentIds: selected.map((segment) => segment.id),
      includePreviouslyDelivered: body.includePreviouslyDelivered,
      mode,
      plan,
      segmentsSnapshot,
      scoringSnapshot: {
        rubrics: rubricsSnapshot,
        scoring: settings.scoring,
        extraction: settings.extraction,
        boundary,
      },
      scoringConfigVersion: settings.configVersion,
    });
    await insertEvent(c.env.DB, {
      runId: run.id,
      eventType: "run_planned",
      actorEmail: c.get("actor").email,
      payload: {
        area: body.areaText,
        segmentIds: run.segmentIds,
        estimate,
        includePreviouslyDelivered: body.includePreviouslyDelivered,
        queued: true,
        boundary: boundary
          ? { kind: boundary.kind, source: boundary.source, placeId: boundary.placeId, label: boundary.label }
          : null,
        boundarySource,
      },
    });
    await insertEvent(c.env.DB, {
      runId: run.id,
      eventType: "run_queued",
      actorEmail: c.get("actor").email,
      payload: {
        requiredCredits: queuedRequirement,
        availableCreditsToday: geoapify.available,
        usedCreditsToday: geoapify.used,
        heldCreditsToday: geoapify.held,
        dailyBudget: geoapify.dailyBudget,
        nextAttemptAt,
        resetsAt: geoapify.resetsAt,
        reason: "credit_budget_shortfall",
      },
    });
    return c.json({ run } satisfies RunResponse, 201);
  }

  let run;
  try {
    const planning = await planBoundary({
      apiKey,
      minIntervalMs: settings.discovery.minIntervalMs,
      creditLimit: estimate.total,
      areaText: body.areaText,
      resolvedPlaceId: body.resolvedPlaceId,
      resolvedLabel: body.resolvedLabel,
      boundary: body.boundary ?? null,
      defaultCountryCode: settings.discovery.defaultCountryCode,
    });
    if (planning.spent > 0) {
      await recordRunGeoapifySpend(c.env.DB, { runId, day, amount: planning.spent, now });
    }
    const planningCredits = planning.geocodeCredits + planning.boundaryCredits;
    const plan = {
      estimate,
      categories,
      mode,
      maxResultsPerCategory,
      minIntervalMs: settings.discovery.minIntervalMs,
      dailyCreditBudget: settings.discovery.dailyCreditBudget,
      usedToday: geoapify.used,
      boundary: planning.boundary,
      boundarySource: planning.boundarySource,
      boundaryDeferred: false,
      geocodeCredits: planning.geocodeCredits,
      boundaryCredits: planning.boundaryCredits,
      planningCredits,
      clientGeocodeCredits: body.geocodeCredits,
    };
    run = await createRun(c.env.DB, {
      id: runId,
      status: "planned",
      areaText: body.areaText,
      resolvedPlaceId: body.resolvedPlaceId,
      resolvedLabel: body.resolvedLabel,
      segmentIds: selected.map((segment) => segment.id),
      includePreviouslyDelivered: body.includePreviouslyDelivered,
      mode,
      plan,
      segmentsSnapshot,
      scoringSnapshot: {
        rubrics: rubricsSnapshot,
        scoring: settings.scoring,
        extraction: settings.extraction,
        boundary: planning.boundary,
      },
      scoringConfigVersion: settings.configVersion,
    });
    await insertEvent(c.env.DB, {
      runId: run.id,
      eventType: "run_planned",
      actorEmail: c.get("actor").email,
      payload: {
        area: body.areaText,
        segmentIds: run.segmentIds,
        estimate,
        includePreviouslyDelivered: body.includePreviouslyDelivered,
        boundary: planning.boundary
          ? {
              kind: planning.boundary.kind,
              source: planning.boundary.source,
              placeId: planning.boundary.placeId,
              label: planning.boundary.label,
            }
          : null,
        boundarySource: planning.boundarySource,
        geocodeCredits: planning.geocodeCredits,
        boundaryCredits: planning.boundaryCredits,
        planningCredits,
      },
    });
  } catch (error) {
    await releaseRunBudgetHold(c.env.DB, runId);
    throw error;
  }
  return c.json({ run } satisfies RunResponse, 201);
});

runRoutes.get("/runs/:id", requireAdmin, async (c) => {
  const run = await getRun(c.env.DB, c.req.param("id"));
  if (!run) throw new HttpError(404, "not_found", "Run not found.");
  return c.json({ run } satisfies RunResponse);
});

runRoutes.get("/runs/:id/prospects", requireAdmin, async (c) => {
  const run = await getRun(c.env.DB, c.req.param("id"));
  if (!run) throw new HttpError(404, "not_found", "Run not found.");

  const query = ProspectListQuerySchema.parse({
    status: c.req.query("status"),
    manual: c.req.query("manual"),
  });
  const statuses = query.status
    ? [...new Set(query.status.split(",").map((value) => value.trim()).filter(Boolean))]
    : [];
  for (const status of statuses) {
    if (!ProspectStatusSchema.safeParse(status).success) {
      throw new HttpError(400, "invalid_status", `Unknown prospect status: ${status}.`);
    }
  }

  const prospects =
    statuses.length > 0 || query.manual === "1"
      ? await listProspectsForReview(c.env.DB, run.id, {
          statuses,
          needsManualContactResearch: query.manual === "1",
        })
      : await listProspectsByRun(c.env.DB, run.id);
  return c.json({ prospects } satisfies ProspectListResponse);
});

runRoutes.post("/runs/:id/start", requireAdmin, async (c) => {
  const run = await getRun(c.env.DB, c.req.param("id"));
  if (!run) throw new HttpError(404, "not_found", "Run not found.");
  if (run.status !== "planned") {
    throw new HttpError(409, "invalid_run_status", "Only a planned run can be started. Queued runs start automatically when budget is available.");
  }
  const body = StartRunSchema.parse(await c.req.json().catch(() => ({})));
  const settings = await ensureSettings(c.env.DB);
  if (!runModeAvailable(settings, run.mode)) {
    throw new HttpError(
      409,
      "run_mode_unavailable",
      `${run.mode === "full" ? "Full" : "Demo"} runs are disabled in Settings.`,
    );
  }
  const workflow = c.env.LEAD_RUN_WORKFLOW;
  if (!workflow) {
    throw new HttpError(500, "workflow_not_configured", "LEAD_RUN_WORKFLOW is not bound.");
  }

  const now = new Date();
  const day = utcDayKey(now);
  await ensureBudgetDay(c.env.DB, day, { seedCurrentDay: true, now });
  const usageResponse = await getUsageResponse(c.env.DB, settings, now);
  const geoapify = usageResponse.usage.geoapify;
  const plan = run.plan as Record<string, unknown>;
  const required = remainingRunRequirement(estimateOf(plan), Boolean(plan.boundaryDeferred));
  let currentHold = await getRunBudgetHold(c.env.DB, run.id);
  let reservedNow = false;

  if (!currentHold || currentHold.day !== day) {
    if (currentHold) await releaseRunBudgetHold(c.env.DB, run.id);
    const reserved = await reserveRunBudget(c.env.DB, {
      runId: run.id,
      day,
      amount: required,
      dailyBudget: settings.discovery.dailyCreditBudget,
      now,
    });
    if (!reserved) {
      const shortfall = shortfallDetails(required, geoapify);
      if (body.queueIfInsufficient) {
        if (required > settings.discovery.dailyCreditBudget) {
          throw new HttpError(
            400,
            "queue_requirement_exceeds_budget",
            `Starting this run needs up to ${required} credits, which exceeds the daily budget of ${settings.discovery.dailyCreditBudget}. Reduce scope or recreate the run with fewer business types.`,
            shortfall,
          );
        }
        const nextAttemptAt = nextUtcReset(now);
        const queued = await updateRunStatusIf(c.env.DB, run.id, "planned", "queued");
        if (!queued) throw new HttpError(409, "invalid_run_status", "The run status changed. Refresh and try again.");
        const updated = await updateQueuedRun(c.env.DB, run.id, {
          queuedAt: nowIso(),
          nextAttemptAt,
          requiredCredits: required,
          lastError: null,
        });
        await insertEvent(c.env.DB, {
          runId: run.id,
          eventType: "run_queued",
          actorEmail: c.get("actor").email,
          payload: {
            requiredCredits: required,
            availableCreditsToday: geoapify.available,
            nextAttemptAt,
            resetsAt: geoapify.resetsAt,
            reason: "credit_budget_shortfall",
          },
        });
        return c.json({ run: updated ?? queued } satisfies RunResponse, 202);
      }
      throw new HttpError(
        409,
        "credit_budget_shortfall",
        `Starting needs up to ${required} credits but only ${geoapify.available} remain today (${geoapify.used} used, ${geoapify.held} held of ${geoapify.dailyBudget}). Queue this plan for the next UTC reset at ${geoapify.resetsAt}.`,
        shortfall,
      );
    }
    reservedNow = true;
    currentHold = await getRunBudgetHold(c.env.DB, run.id);
  }

  const started = await updateRunStatusIf(c.env.DB, run.id, "planned", "discovering");
  if (!started) {
    if (reservedNow) await releaseRunBudgetHold(c.env.DB, run.id);
    throw new HttpError(409, "invalid_run_status", "The run status changed. Refresh and try again.");
  }
  try {
    await workflow.create({ id: run.id, params: { runId: run.id } });
  } catch (error) {
    let instanceExists = false;
    try {
      await workflow.get(run.id);
      instanceExists = true;
    } catch {
      instanceExists = false;
    }
    if (!instanceExists) {
      if (reservedNow) await releaseRunBudgetHold(c.env.DB, run.id);
      await updateRunStatusIf(c.env.DB, run.id, "discovering", "planned");
      throw new HttpError(
        502,
        "workflow_start_failed",
        sanitizeErrorMessage(error instanceof Error ? error.message : "Could not start the discovery workflow."),
      );
    }
  }
  await insertEvent(c.env.DB, {
    runId: run.id,
    eventType: "run_started",
    actorEmail: c.get("actor").email,
    payload: { area: run.areaText, heldCredits: currentHold?.amount ?? required },
  });
  return c.json({ run: started } satisfies RunResponse, 202);
});

runRoutes.post("/runs/:id/cancel", requireAdmin, async (c) => {
  const run = await getRun(c.env.DB, c.req.param("id"));
  if (!run) throw new HttpError(404, "not_found", "Run not found.");
  if (run.status !== "queued" && run.status !== "planned") {
    throw new HttpError(409, "invalid_run_status", "Only a queued or planned run can be cancelled.");
  }
  const body = RunCancelSchema.parse(await c.req.json().catch(() => ({})));
  const cancelled = await updateRunStatusIf(c.env.DB, run.id, run.status, "cancelled");
  if (!cancelled) {
    throw new HttpError(409, "invalid_run_status", "The run status changed. Refresh and try again.");
  }
  await releaseRunBudgetHold(c.env.DB, run.id);
  await insertEvent(c.env.DB, {
    runId: run.id,
    eventType: "run_cancelled",
    actorEmail: c.get("actor").email,
    payload: { from: run.status, note: body.note ?? null },
  });
  return c.json({ run: cancelled } satisfies RunResponse);
});

const EXPORT_CAP = 5000;

function serverExportFilename(run: { areaText?: string | null; createdAt?: string | null }): string {
  const safe = (run.areaText ?? "run").replace(/[^a-z0-9]+/gi, "_").toLowerCase();
  const day = new Date(run.createdAt ?? Date.now()).toISOString().slice(0, 10);
  return `kripa-leads-${safe}-${day}.xlsx`;
}

runRoutes.post("/runs/:id/export", requireAdmin, async (c) => {
  const settings = await ensureSettings(c.env.DB);
  if (!settings.exports.enabled) {
    throw new HttpError(
      403,
      "exports_not_enabled",
      "Exports are disabled pending Kripa sign-off.",
    );
  }
  const run = await getRun(c.env.DB, c.req.param("id"));
  if (!run) throw new HttpError(404, "not_found", "Run not found.");

  const actorEmail = c.get("actor").email;
  const prospects = await listProspectsByRun(c.env.DB, run.id);

  const exportableStatuses = new Set<string>(EXPORTABLE_STATUSES);
  let exportable = prospects.filter((prospect) =>
    exportableStatuses.has(prospect.status),
  );

  if (!run.includePreviouslyDelivered) {
    const delivered = await getDeliveredCompanyKeys(
      c.env.DB,
      exportable.map((prospect) => prospect.companyKey),
    );
    exportable = exportable.filter((prospect) => !delivered.has(prospect.companyKey));
  }

  const suppressed = await getSuppressedKeys(
    c.env.DB,
    exportable.map((prospect) => prospect.companyKey),
  );
  exportable = exportable.filter((prospect) => !suppressed.has(prospect.companyKey));
  const snoozed = await getSnoozedKeys(
    c.env.DB,
    exportable.map((prospect) => prospect.companyKey),
  );
  exportable = exportable.filter((prospect) => !snoozed.has(prospect.companyKey));

  if (exportable.length === 0) {
    const totalScored = prospects.filter((p) => p.status === "scored").length;
    const totalQualified = prospects.filter((p) => p.status === "qualified").length;
    throw new HttpError(
      409,
      "no_exportable_prospects",
      `No exportable prospects (${totalScored} scored, ${totalQualified} approved). Expand the area, add categories, or lower the fit floor, and retry.`,
    );
  }

  if (exportable.length > EXPORT_CAP) {
    throw new HttpError(
      409,
      "export_cap_exceeded",
      `${exportable.length} exportable prospects exceed the ${EXPORT_CAP}-row cap. Widen filters or export in batches.`,
    );
  }

  const now = nowIso();
  const filename = serverExportFilename(run);
  for (const prospect of exportable) {
    await recordDelivery(c.env.DB, {
      companyKey: prospect.companyKey,
      name: prospect.name,
      domain: null,
      runId: run.id,
    });
  }
  await recordExport(c.env.DB, {
    runId: run.id,
    rowCount: exportable.length,
    filename,
    filters: { includePreviouslyDelivered: run.includePreviouslyDelivered },
    actorEmail,
  });
  await updateRunStatus(c.env.DB, run.id, "exported");
  await insertEvent(c.env.DB, {
    runId: run.id,
    eventType: "run_exported",
    actorEmail,
    payload: {
      rowCount: exportable.length,
      filename,
      includePreviouslyDelivered: run.includePreviouslyDelivered,
    },
  });

  return c.json({
    rowCount: exportable.length,
    filename,
    exportedCompanyKeys: exportable.map((prospect) => prospect.companyKey),
  });
});
