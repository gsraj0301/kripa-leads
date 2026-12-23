import { Hono } from "hono";
import {
  getProspect,
  getRun,
  insertEvent,
  listEventsByRun,
  listReviewProspects,
  setProspectStatus,
  summarizeReview,
  summarizeScoring,
  updateProspectContact,
  updateRunCounts,
  addSuppression,
  removeProspectFromActiveGrids,
  removeSuppression,
  type ProspectContactUpdate,
} from "@kripa/db";
import {
  REVIEWABLE_STATUSES,
  ProspectContactPatchSchema,
  ReviewActionSchema,
  ReviewNoteSchema,
  isReviewableStatus,
  nextReviewStatus,
  scoreDerivedStatus,
  type EventsResponse,
  type ProspectResponse,
  type ReviewProspectListResponse,
  websiteDomain,
} from "@kripa/shared";
import type { AppEnv } from "../env";
import { HttpError } from "../http";
import { isAdminActor, requireAdmin } from "../auth";

export const reviewRoutes = new Hono<AppEnv>();

async function loadProspectForRun(db: D1Database, runId: string, prospectId: string) {
  const run = await getRun(db, runId);
  if (!run) throw new HttpError(404, "not_found", "Run not found.");
  const prospect = await getProspect(db, prospectId);
  if (!prospect || prospect.runId !== run.id) {
    throw new HttpError(404, "not_found", "Prospect not found for this run.");
  }
  return { run, prospect };
}

function cleanOptional(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

function ensurePhone(phone: string | null): void {
  if (!phone) return;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 6 || digits.length > 15) {
    throw new HttpError(400, "invalid_phone", "Phone must contain between 6 and 15 digits.");
  }
}

function ensureHttpUrl(website: string | null): void {
  if (!website) return;
  let parsed: URL;
  try {
    parsed = new URL(website);
  } catch {
    throw new HttpError(400, "invalid_website", "Website must be a valid URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(400, "invalid_website", "Website must use http or https.");
  }
}

async function refreshReviewCounts(db: D1Database, runId: string): Promise<void> {
  const run = await getRun(db, runId);
  if (!run) return;
  const [review, scoring] = await Promise.all([
    summarizeReview(db, runId),
    summarizeScoring(db, runId),
  ]);
  await updateRunCounts(db, runId, {
    ...run.counts,
    scored: scoring.scored,
    notScored: scoring.notScored,
    belowFloor: scoring.belowFloor,
    qualified: review.qualified,
    rejected: review.rejected,
  });
}

reviewRoutes.get("/review/prospects", async (c) => {
  const statusParam = c.req.query("status");
  const statuses = statusParam
    ? [...new Set(statusParam.split(",").map((value) => value.trim()).filter(Boolean))]
    : [];
  for (const status of statuses) {
    if (!isReviewableStatus(status)) {
      throw new HttpError(400, "invalid_status", `Unknown review status: ${status}.`);
    }
  }
  const manual = c.req.query("manual") === "1";
  const prospects = await listReviewProspects(c.env.DB, {
    statuses: statuses.length > 0 ? statuses : [...REVIEWABLE_STATUSES],
    needsManualContactResearch: manual,
  });
  return c.json({ prospects } satisfies ReviewProspectListResponse);
});

reviewRoutes.get("/runs/:id/events", async (c) => {
  const prospectId = c.req.query("prospectId");
  if (!prospectId && !isAdminActor(c.env, c.get("actor"))) {
    throw new HttpError(403, "admin_required", "Only an admin can view all run events.");
  }
  const run = await getRun(c.env.DB, c.req.param("id"));
  if (!run) throw new HttpError(404, "not_found", "Run not found.");
  const events = await listEventsByRun(c.env.DB, run.id);
  const filtered = prospectId
    ? events.filter((event) => event.prospectId === prospectId)
    : events;
  return c.json({ events: filtered } satisfies EventsResponse);
});

reviewRoutes.patch("/runs/:id/prospects/:prospectId", async (c) => {
  const { run, prospect } = await loadProspectForRun(
    c.env.DB,
    c.req.param("id"),
    c.req.param("prospectId"),
  );
  const body = ProspectContactPatchSchema.parse(await c.req.json().catch(() => ({})));

  const fields: ProspectContactUpdate = {};
  const phone = cleanOptional(body.phone);
  const email = cleanOptional(body.email);
  const website = cleanOptional(body.website);

  if (phone !== undefined) {
    ensurePhone(phone);
    fields.phone = phone;
  }
  if (email !== undefined) fields.email = email;
  if (website !== undefined) {
    ensureHttpUrl(website);
    fields.website = website;
  }
  if (body.needsManualContactResearch !== undefined) {
    fields.needsManualContactResearch = body.needsManualContactResearch;
  }
  if (Object.keys(fields).length === 0) {
    throw new HttpError(400, "no_changes", "Provide at least one field to update.");
  }

  const nextPhone = fields.phone !== undefined ? fields.phone : prospect.phone;
  const nextEmail = fields.email !== undefined ? fields.email : prospect.email;
  const nextWebsite = fields.website !== undefined ? fields.website : prospect.website;
  if (!nextPhone && !nextEmail && !nextWebsite) {
    throw new HttpError(
      400,
      "invalid_prospect",
      "A prospect needs at least one contact channel (phone, email, or website).",
    );
  }

  const updated = await updateProspectContact(c.env.DB, prospect.id, fields);
  if (!updated) throw new HttpError(404, "not_found", "Prospect not found.");

  await insertEvent(c.env.DB, {
    runId: run.id,
    prospectId: prospect.id,
    eventType: "prospect_edited",
    actorEmail: c.get("actor").email,
    payload: {
      before: {
        phone: prospect.phone,
        email: prospect.email,
        website: prospect.website,
        needsManualContactResearch: prospect.needsManualContactResearch,
      },
      after: {
        phone: updated.phone,
        email: updated.email,
        website: updated.website,
        needsManualContactResearch: updated.needsManualContactResearch,
      },
      note: body.note ?? null,
    },
  });

  return c.json({ prospect: updated } satisfies ProspectResponse);
});

reviewRoutes.post("/runs/:id/prospects/:prospectId/:action", requireAdmin, async (c) => {
  const action = ReviewActionSchema.safeParse(c.req.param("action"));
  if (!action.success) {
    throw new HttpError(400, "invalid_action", "Action must be approve, reject, or reset.");
  }
  const raw = await c.req.json().catch(() => ({}));
  const body = ReviewNoteSchema.parse(raw ?? {});
  const { run, prospect } = await loadProspectForRun(
    c.env.DB,
    c.req.param("id"),
    c.req.param("prospectId"),
  );

  if (action.data === "approve" && prospect.status === "not_scored") {
    if (!body.note || !body.note.trim()) {
      throw new HttpError(
        400,
        "note_required",
        "Approving a not-scored prospect requires a note explaining why.",
      );
    }
  }

  const derived = scoreDerivedStatus(prospect.fitScore, prospect.fitBand);
  const next = nextReviewStatus(prospect.status, action.data, derived);
  if (!next) {
    throw new HttpError(
      409,
      "invalid_transition",
      `Cannot ${action.data} a prospect with status "${prospect.status}".`,
    );
  }

  const updated = await setProspectStatus(c.env.DB, prospect.id, next);
  if (!updated) throw new HttpError(404, "not_found", "Prospect not found.");

  const eventType =
    action.data === "approve"
      ? "prospect_qualified"
      : action.data === "reject"
        ? "prospect_rejected"
        : "prospect_review_reset";

  await insertEvent(c.env.DB, {
    runId: run.id,
    prospectId: prospect.id,
    eventType,
    actorEmail: c.get("actor").email,
    payload: { from: prospect.status, to: next, note: body.note ?? null },
  });

  if (action.data === "reject") {
    const domain = websiteDomain(prospect.website);
    if (domain) {
      await addSuppression(c.env.DB, {
        companyKey: prospect.companyKey,
        reason: `Rejected: ${body.note ?? "No reason provided"}`,
        requestedBy: c.get("actor").email,
      });
    }
  }

  // Resetting a rejection undoes the suppression it created, so a lead rejected
  // in error can be reviewed and exported again. Other reset transitions are no-ops.
  if (action.data === "reject") {
    await removeProspectFromActiveGrids(c.env.DB, {
      prospectId: prospect.id,
      companyKey: prospect.companyKey,
      reason: "prospect_rejected",
      actorEmail: c.get("actor").email,
    });
  }

  if (action.data === "reset" && prospect.status === "rejected") {
    await removeSuppression(c.env.DB, prospect.companyKey);
  }
  if (action.data === "reset") {
    await removeProspectFromActiveGrids(c.env.DB, {
      prospectId: prospect.id,
      companyKey: prospect.companyKey,
      reason: "prospect_reset",
      actorEmail: c.get("actor").email,
    });
  }

  await refreshReviewCounts(c.env.DB, run.id);

  return c.json({ prospect: updated } satisfies ProspectResponse);
});
