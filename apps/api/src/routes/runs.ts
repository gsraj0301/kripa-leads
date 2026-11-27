import { Hono } from "hono";
import {
  createRun,
  ensureSettings,
  getCreditsUsedOnDate,
  getDeliveredCompanyKeys,
  getRun,
  insertEvent,
  listProspectsByRun,
  listProspectsForReview,
  listRuns,
  recordDelivery,
  recordExport,
  isSuppressed,
  getSuppressedKeys,
  nowIso,
  updateRunStatus,
} from "@kripa/db";
import {
  EXPORTABLE_STATUSES,
  GeocodeRequestSchema,
  GeoapifyClient,
  GeoapifyError,
  CreditBudgetError,
  ProspectListQuerySchema,
  ProspectStatusSchema,
  RunCreateSchema,
  estimateDiscoveryCredits,
  type ProspectListResponse,
  type RunListResponse,
  type RunResponse,
} from "@kripa/shared";
import type { AppEnv } from "../env";
import { HttpError } from "../http";

export const runRoutes = new Hono<AppEnv>();

function geocodeError(error: unknown): HttpError {
  if (error instanceof CreditBudgetError) {
    return new HttpError(429, "credit_budget_exhausted", error.message);
  }
  if (error instanceof GeoapifyError) {
    return new HttpError(502, "geoapify_error", error.message);
  }
  return new HttpError(502, "geoapify_error", "Geoapify request failed.");
}

runRoutes.post("/geocode", async (c) => {
  const body = GeocodeRequestSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  const apiKey = c.env.GEOAPIFY_API_KEY?.trim();
  if (!apiKey) {
    throw new HttpError(500, "geoapify_not_configured", "GEOAPIFY_API_KEY is not configured.");
  }

  const client = new GeoapifyClient({
    apiKey,
    minIntervalMs: settings.discovery.minIntervalMs,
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
        creditsUsed: client.creditsUsed,
      },
    });
    return c.json({ candidates, creditsUsed: client.creditsUsed });
  } catch (error) {
    throw geocodeError(error);
  }
});

runRoutes.get("/runs", async (c) => {
  const runs = await listRuns(c.env.DB);
  return c.json({ runs } satisfies RunListResponse);
});

runRoutes.post("/runs", async (c) => {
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

  const categories = [...new Set(selected.flatMap((segment) => segment.categories))];
  const estimate = estimateDiscoveryCredits(
    categories.length,
    settings.discovery.maxResultsPerCategory,
  );
  const today = new Date().toISOString().slice(0, 10);
  const usedToday = await getCreditsUsedOnDate(c.env.DB, today);
  if (usedToday + estimate.total > settings.discovery.dailyCreditBudget) {
    const remaining = Math.max(0, settings.discovery.dailyCreditBudget - usedToday);
    throw new HttpError(
      400,
      "credit_budget_shortfall",
      `Estimated up to ${estimate.total} credits but only ${remaining} remain today. Reduce max results per category or run tomorrow.`,
    );
  }

  const run = await createRun(c.env.DB, {
    areaText: body.areaText,
    resolvedPlaceId: body.resolvedPlaceId,
    resolvedLabel: body.resolvedLabel,
    segmentIds: selected.map((segment) => segment.id),
    includePreviouslyDelivered: body.includePreviouslyDelivered,
    plan: {
      estimate,
      categories,
      maxResultsPerCategory: settings.discovery.maxResultsPerCategory,
      minIntervalMs: settings.discovery.minIntervalMs,
      dailyCreditBudget: settings.discovery.dailyCreditBudget,
      usedToday,
    },
    segmentsSnapshot: { segments: selected },
    scoringSnapshot: {
      rubrics: Object.fromEntries(selected.map((segment) => [segment.id, settings.rubrics[segment.id]])),
      scoring: settings.scoring,
      extraction: settings.extraction,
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
    },
  });
  return c.json({ run } satisfies RunResponse, 201);
});

runRoutes.get("/runs/:id", async (c) => {
  const run = await getRun(c.env.DB, c.req.param("id"));
  if (!run) throw new HttpError(404, "not_found", "Run not found.");
  return c.json({ run } satisfies RunResponse);
});

runRoutes.get("/runs/:id/prospects", async (c) => {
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

runRoutes.post("/runs/:id/start", async (c) => {
  const run = await getRun(c.env.DB, c.req.param("id"));
  if (!run) throw new HttpError(404, "not_found", "Run not found.");
  if (run.status !== "planned") {
    throw new HttpError(409, "invalid_run_status", "Only a planned run can be started.");
  }
  const workflow = c.env.LEAD_RUN_WORKFLOW;
  if (!workflow) {
    throw new HttpError(500, "workflow_not_configured", "LEAD_RUN_WORKFLOW is not bound.");
  }

  const started = await updateRunStatus(c.env.DB, run.id, "discovering");
  if (!started) throw new HttpError(404, "not_found", "Run not found.");
  try {
    await workflow.create({ params: { runId: run.id } });
  } catch (error) {
    await updateRunStatus(c.env.DB, run.id, "failed");
    throw new HttpError(
      502,
      "workflow_start_failed",
      error instanceof Error ? error.message : "Could not start the discovery workflow.",
    );
  }
  await insertEvent(c.env.DB, {
    runId: run.id,
    eventType: "run_started",
    actorEmail: c.get("actor").email,
    payload: { area: run.areaText },
  });
  return c.json({ run: started } satisfies RunResponse, 202);
});

const EXPORT_CAP = 5000;

function serverExportFilename(run: { areaText?: string | null; createdAt?: string | null }): string {
  const safe = (run.areaText ?? "run").replace(/[^a-z0-9]+/gi, "_").toLowerCase();
  const day = new Date(run.createdAt ?? Date.now()).toISOString().slice(0, 10);
  return `kripa-leads-${safe}-${day}.xlsx`;
}

runRoutes.post("/runs/:id/export", async (c) => {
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

  const exportableStatuses = new Set(EXPORTABLE_STATUSES);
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

  if (exportable.length === 0) {
    const totalScored = prospects.filter((p) => p.status === "scored").length;
    const totalQualified = prospects.filter((p) => p.status === "qualified").length;
    throw new HttpError(
      409,
      "no_exportable_prospects",
      `No exportable prospects (${totalScored} scored, ${totalQualified} qualified). Expand the area, add categories, or lower the fit floor, and retry.`,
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
