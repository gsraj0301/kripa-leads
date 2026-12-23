import { Hono } from "hono";
import {
  DoNotContactResolutionSchema,
  GlobalQualificationFilterSchema,
  GridAttemptCreateSchema,
  GridBulkAddSchema,
  GridCreateSchema,
  GridLeadDeleteSchema,
  GridLeadUpdateSchema,
  GridMoveSchema,
  GridUpdateSchema,
  QualificationReportQuerySchema,
  isAttemptOutcome,
} from "@kripa/shared";
import {
  GridAttemptError,
  GridConflictError,
  StaleGridLeadError,
  bulkAddGridLeads,
  createGrid,
  createGridAttempt,
  getGrid,
  getGridActivationConflicts,
  getGridCandidates,
  getGridLead,
  getQualificationReport,
  listDoNotContactRequests,
  listGridLeads,
  listGrids,
  moveGridLead,
  removeGridLead,
  resolveDoNotContactRequest,
  updateGrid,
  updateGridLeadMeta,
} from "@kripa/db";
import { ensureSettings } from "@kripa/db";
import type { AppEnv } from "../env";
import { HttpError } from "../http";
import { insertEvent } from "@kripa/db";
import { isAdminActor } from "../auth";

export const gridRoutes = new Hono<AppEnv>();

function actorEmail(c: { get: (key: "actor") => { email: string; mode: "access" | "dev" } }): string {
  return c.get("actor").email;
}

function assertAdmin(c: {
  env: AppEnv["Bindings"];
  get: (key: "actor") => { email: string; mode: "access" | "dev" };
}): void {
  if (!isAdminActor(c.env, c.get("actor"))) {
    throw new HttpError(403, "admin_required", "Only an admin can perform this action.");
  }
}

async function requireGridAccess(
  db: D1Database,
  env: AppEnv["Bindings"],
  actor: { email: string; mode: "access" | "dev" },
  gridId: string,
) {
  const grid = await getGrid(db, gridId);
  if (!grid) throw new HttpError(404, "not_found", "Grid not found.");
  if (isAdminActor(env, actor)) return grid;
  if (grid.status !== "active") {
    throw new HttpError(404, "not_found", "Grid not found.");
  }
  if (!grid.reviewerEmails.includes(actor.email.trim().toLowerCase())) {
    throw new HttpError(403, "grid_access_denied", "You are not assigned to this grid.");
  }
  return grid;
}

function validateSegmentIds(segmentIds: string[], segments: { id: string; enabled: boolean }[]): void {
  const enabled = new Set(segments.filter((segment) => segment.enabled).map((segment) => segment.id));
  const unknown = segmentIds.filter((id) => !enabled.has(id));
  if (unknown.length > 0) {
    throw new HttpError(400, "invalid_segments", `Unknown or disabled business types: ${unknown.join(", ")}.`);
  }
}

function staleError(currentLead: unknown): HttpError {
  return new HttpError(
    409,
    "stale_grid_lead",
    "This lead changed since you loaded it. Refresh and try again.",
    { currentLead },
  );
}

gridRoutes.get("/grids", async (c) => {
  const actor = c.get("actor");
  const admin = isAdminActor(c.env, actor);
  const grids = (await listGrids(c.env.DB)).filter(
    (grid) =>
      admin ||
      (grid.status === "active" && grid.reviewerEmails.includes(actor.email.trim().toLowerCase())),
  );
  return c.json({ grids });
});

gridRoutes.post("/grids", async (c) => {
  assertAdmin(c);
  const body = GridCreateSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  validateSegmentIds(body.segmentIds, settings.segments);
  const grid = await createGrid(c.env.DB, body, c.get("actor").email);
  await insertEvent(c.env.DB, {
    gridId: grid.id,
    eventType: "grid_created",
    actorEmail: c.get("actor").email,
    payload: { gridId: grid.id, name: grid.name, segmentIds: grid.segmentIds, reviewerEmails: grid.reviewerEmails },
  });
  return c.json({ grid }, 201);
});

gridRoutes.get("/grids/:id", async (c) => {
  const grid = await requireGridAccess(c.env.DB, c.env, c.get("actor"), c.req.param("id"));
  return c.json({ grid });
});

gridRoutes.put("/grids/:id", async (c) => {
  assertAdmin(c);
  const body = GridUpdateSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  validateSegmentIds(body.segmentIds, settings.segments);
  const current = await getGrid(c.env.DB, c.req.param("id"));
  if (!current) throw new HttpError(404, "not_found", "Grid not found.");
  if (current.status === "archived" && body.status === "active") {
    const conflicts = await getGridActivationConflicts(c.env.DB, current.id);
    if (conflicts.length > 0) {
      throw new HttpError(
        409,
        "grid_activation_conflict",
        "Some companies are already active in another grid. Move them or keep this grid archived.",
        { conflicts },
      );
    }
  }
  let grid;
  try {
    grid = await updateGrid(c.env.DB, current.id, body, c.get("actor").email);
  } catch (error) {
    if (error instanceof Error && /unique|constraint/i.test(error.message)) {
      throw new HttpError(
        409,
        "grid_activation_conflict",
        "A company is already active in another grid. Refresh and try again.",
      );
    }
    throw error;
  }
  if (!grid) throw new HttpError(404, "not_found", "Grid not found.");
  await insertEvent(c.env.DB, {
    gridId: grid.id,
    eventType: "grid_updated",
    actorEmail: c.get("actor").email,
    payload: {
      gridId: grid.id,
      name: grid.name,
      segmentIds: grid.segmentIds,
      reviewerEmails: grid.reviewerEmails,
      status: grid.status,
      previousStatus: current.status,
    },
  });
  return c.json({ grid });
});

gridRoutes.get("/grids/:id/leads", async (c) => {
  const grid = await requireGridAccess(c.env.DB, c.env, c.get("actor"), c.req.param("id"));
  const settings = await ensureSettings(c.env.DB);
  const leads = await listGridLeads(c.env.DB, grid.id, settings.qualification);
  return c.json({ leads });
});

gridRoutes.post("/grids/:id/candidates", async (c) => {
  assertAdmin(c);
  const grid = await requireGridAccess(c.env.DB, c.env, c.get("actor"), c.req.param("id"));
  const filter = GlobalQualificationFilterSchema.parse(await c.req.json().catch(() => ({})));
  const settings = await ensureSettings(c.env.DB);
  const candidates = await getGridCandidates(c.env.DB, grid, filter, settings.qualification);
  return c.json(candidates);
});

gridRoutes.post("/grids/:id/leads/bulk", async (c) => {
  assertAdmin(c);
  const grid = await requireGridAccess(c.env.DB, c.env, c.get("actor"), c.req.param("id"));
  const body = GridBulkAddSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  try {
    const result = await bulkAddGridLeads(
      c.env.DB,
      grid,
      body,
      settings.qualification,
      c.get("actor").email,
    );
    return c.json(result);
  } catch (error) {
    if (error instanceof GridConflictError) {
      throw new HttpError(409, "grid_conflict", error.message, { gridId: error.gridId });
    }
    if (error instanceof Error && /at most/i.test(error.message)) {
      throw new HttpError(400, "too_many_leads", error.message);
    }
    throw error;
  }
});

gridRoutes.patch("/grids/:id/leads/:leadId", async (c) => {
  const grid = await requireGridAccess(c.env.DB, c.env, c.get("actor"), c.req.param("id"));
  const body = GridLeadUpdateSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  if (body.serviceInterestKeys) {
    const valid = new Set(settings.qualification.services.map((service) => service.key));
    const unknown = body.serviceInterestKeys.filter((key) => !valid.has(key));
    if (unknown.length > 0) {
      throw new HttpError(400, "invalid_service_interest", `Unknown services: ${unknown.join(", ")}.`);
    }
  }
  try {
    const changed = await updateGridLeadMeta(
      c.env.DB,
      grid.id,
      c.req.param("leadId"),
      body,
      c.get("actor").email,
    );
    if (!changed) throw new HttpError(404, "not_found", "Grid lead not found.");
    const [lead, updatedGrid] = await Promise.all([
      getGridLead(c.env.DB, grid.id, c.req.param("leadId"), settings.qualification),
      getGrid(c.env.DB, grid.id),
    ]);
    if (!lead || !updatedGrid) throw new HttpError(404, "not_found", "Grid lead not found.");
    return c.json({ lead, grid: updatedGrid });
  } catch (error) {
    if (error instanceof StaleGridLeadError) {
      const currentLead = await getGridLead(
        c.env.DB,
        grid.id,
        c.req.param("leadId"),
        settings.qualification,
      );
      throw staleError(currentLead);
    }
    throw error;
  }
});

gridRoutes.post("/grids/:id/leads/:leadId/attempts", async (c) => {
  const grid = await requireGridAccess(c.env.DB, c.env, c.get("actor"), c.req.param("id"));
  const body = GridAttemptCreateSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  if (!isAttemptOutcome(settings.qualification, body.outcomeKey)) {
    throw new HttpError(400, "invalid_outcome", "Choose a valid attempt outcome.");
  }
  const parsedDate = new Date(body.attemptDate);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new HttpError(400, "invalid_attempt_date", "Enter a valid attempt date and time.");
  }
  if (parsedDate.getTime() > Date.now() + 5 * 60_000) {
    throw new HttpError(400, "future_attempt_date", "Attempt date cannot be in the future.");
  }
  try {
    await createGridAttempt(
      c.env.DB,
      {
        gridId: grid.id,
        leadId: c.req.param("leadId"),
        expectedRevision: body.expectedRevision,
        expectedUpdatedAt: body.expectedUpdatedAt,
        attemptDate: parsedDate.toISOString(),
        channel: body.channel,
        outcomeKey: body.outcomeKey,
        note: body.note?.trim() || null,
      },
      settings.qualification,
      c.get("actor").email,
    );
    const [lead, updatedGrid] = await Promise.all([
      getGridLead(c.env.DB, grid.id, c.req.param("leadId"), settings.qualification),
      getGrid(c.env.DB, grid.id),
    ]);
    if (!lead || !updatedGrid) throw new HttpError(404, "not_found", "Grid lead not found.");
    return c.json({ lead, grid: updatedGrid });
  } catch (error) {
    if (error instanceof GridAttemptError) {
      const currentLead = await getGridLead(
        c.env.DB,
        grid.id,
        c.req.param("leadId"),
        settings.qualification,
      );
      if (error.reason === "not_found") {
        throw new HttpError(404, "not_found", "Grid lead not found.");
      }
      if (error.reason === "conflict") throw staleError(currentLead);
      if (error.reason === "backdated") {
        throw new HttpError(
          400,
          "backdated_attempt",
          "Attempt time cannot be earlier than the latest stage change. Refresh to see the current stage.",
          { currentLead },
        );
      }
      if (error.reason === "hidden") {
        throw new HttpError(
          409,
          "grid_lead_hidden",
          "This lead is hidden by a snooze or do-not-contact suppression.",
          { currentLead },
        );
      }
      if (error.reason === "pending_opt_out") {
        throw new HttpError(
          409,
          "pending_do_not_contact",
          "This company has a pending do-not-contact review. Ask an admin to resolve it first.",
          { currentLead },
        );
      }
    }
    throw error;
  }
});

gridRoutes.delete("/grids/:id/leads/:leadId", async (c) => {
  assertAdmin(c);
  const grid = await requireGridAccess(c.env.DB, c.env, c.get("actor"), c.req.param("id"));
  const body = GridLeadDeleteSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  try {
    const removed = await removeGridLead(
      c.env.DB,
      grid.id,
      c.req.param("leadId"),
      body,
      c.get("actor").email,
    );
    if (!removed) throw new HttpError(404, "not_found", "Grid lead not found.");
    const updatedGrid = await getGrid(c.env.DB, grid.id);
    if (!updatedGrid) throw new HttpError(404, "not_found", "Grid not found.");
    return c.json({ grid: updatedGrid });
  } catch (error) {
    if (error instanceof StaleGridLeadError) {
      const currentLead = await getGridLead(
        c.env.DB,
        grid.id,
        c.req.param("leadId"),
        settings.qualification,
      );
      throw staleError(currentLead);
    }
    throw error;
  }
});

gridRoutes.post("/grids/:id/leads/:leadId/move", async (c) => {
  assertAdmin(c);
  const source = await requireGridAccess(c.env.DB, c.env, c.get("actor"), c.req.param("id"));
  const body = GridMoveSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  try {
    const result = await moveGridLead(
      c.env.DB,
      source,
      c.req.param("leadId"),
      body,
      c.get("actor").email,
    );
    if (!result) throw new HttpError(404, "not_found", "Grid lead not found.");
    const [targetGrid, lead] = await Promise.all([
      getGrid(c.env.DB, body.targetGridId),
      getGridLead(c.env.DB, body.targetGridId, c.req.param("leadId"), settings.qualification),
    ]);
    if (!targetGrid || !lead) {
      throw new HttpError(409, "grid_conflict", "Lead moved, but the target grid could not be loaded.");
    }
    return c.json({
      moved: true,
      sourceGridId: source.id,
      targetGrid,
      lead,
    });
  } catch (error) {
    if (error instanceof StaleGridLeadError) {
      const currentLead = await getGridLead(
        c.env.DB,
        source.id,
        c.req.param("leadId"),
        settings.qualification,
      );
      throw staleError(currentLead);
    }
    if (error instanceof GridConflictError) {
      throw new HttpError(409, "grid_conflict", error.message, { gridId: error.gridId });
    }
    if (error instanceof Error && /different target|must be active/i.test(error.message)) {
      throw new HttpError(400, "invalid_move", error.message);
    }
    throw error;
  }
});

gridRoutes.get("/do-not-contact-requests", async (c) => {
  assertAdmin(c);
  const statusParam = c.req.query("status");
  if (
    statusParam &&
    statusParam !== "pending" &&
    statusParam !== "confirmed" &&
    statusParam !== "dismissed"
  ) {
    throw new HttpError(400, "invalid_status", "Status must be pending, confirmed, or dismissed.");
  }
  const settings = await ensureSettings(c.env.DB);
  const requests = await listDoNotContactRequests(c.env.DB, settings.qualification, {
    status: statusParam as "pending" | "confirmed" | "dismissed" | undefined,
  });
  return c.json({ requests });
});

gridRoutes.post("/do-not-contact-requests/:id/resolve", async (c) => {
  assertAdmin(c);
  const body = DoNotContactResolutionSchema.parse(await c.req.json());
  const settings = await ensureSettings(c.env.DB);
  try {
    const resolved = await resolveDoNotContactRequest(
      c.env.DB,
      c.req.param("id"),
      body,
      c.get("actor").email,
    );
    if (!resolved) throw new HttpError(404, "not_found", "Opt-out request not found.");
    const requests = await listDoNotContactRequests(c.env.DB, settings.qualification, {
      limit: 500,
    });
    const request = requests.find((item) => item.id === resolved.id);
    if (!request) throw new HttpError(404, "not_found", "Opt-out request not found.");
    return c.json({ request });
  } catch (error) {
    if (error instanceof GridConflictError) {
      throw new HttpError(409, "request_already_resolved", error.message);
    }
    throw error;
  }
});

function utcDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

gridRoutes.get("/reports/calling", async (c) => {
  assertAdmin(c);
  const query = QualificationReportQuerySchema.parse(c.req.query());
  const now = new Date();
  const to = query.to ?? utcDateOnly(now);
  const fromDefault = new Date(`${to}T00:00:00.000Z`);
  fromDefault.setUTCDate(fromDefault.getUTCDate() - 29);
  const from = query.from ?? utcDateOnly(fromDefault);
  if (from > to) {
    throw new HttpError(400, "invalid_date_range", "Start date must be on or before end date.");
  }
  const settings = await ensureSettings(c.env.DB);
  const report = await getQualificationReport(c.env.DB, {
    from,
    to,
    runId: query.runId ?? null,
    segmentId: query.segmentId ?? null,
    segments: settings.segments,
    config: settings.qualification,
  });
  return c.json({ report });
});
