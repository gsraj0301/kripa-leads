import {
  claimQueuedRun,
  ensureBudgetDay,
  ensureSettings,
  getRunBudgetHold,
  insertEvent,
  listDueQueuedRuns,
  releaseRunBudgetHold,
  requeueRun,
  reserveRunBudget,
  updateQueuedRun,
  updateRunStatusIf,
} from "@kripa/db";
import {
  remainingRunRequirement,
  runModeAvailable,
  sanitizeErrorMessage,
  utcDayKey,
  type CreditEstimate,
} from "@kripa/shared";
import type { Env } from "./env";
import { getUsageResponse } from "./usage";

export const QUEUE_RETRY_MS = 5 * 60_000;

export interface QueueProcessResult {
  processed: boolean;
  runId?: string;
  outcome?: "started" | "waiting" | "blocked" | "failed" | "skipped";
  message?: string;
  waitUntil?: string;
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

async function retryLater(
  env: Env,
  runId: string,
  now: Date,
  message: string,
  options: { incrementAttempts?: boolean; waitMs?: number } = {},
): Promise<QueueProcessResult> {
  const waitUntil = new Date(now.getTime() + (options.waitMs ?? QUEUE_RETRY_MS)).toISOString();
  await requeueRun(env.DB, runId, {
    nextAttemptAt: waitUntil,
    lastError: sanitizeErrorMessage(message),
    incrementAttempts: options.incrementAttempts,
  });
  return { processed: true, runId, outcome: "waiting", message: sanitizeErrorMessage(message), waitUntil };
}

export async function processRunQueue(
  env: Env,
  now = new Date(),
): Promise<QueueProcessResult> {
  const workflow = env.LEAD_RUN_WORKFLOW;
  if (!workflow) return { processed: false, outcome: "blocked", message: "LEAD_RUN_WORKFLOW is not bound." };

  const due = await listDueQueuedRuns(env.DB, now.toISOString(), 1);
  const run = due[0];
  if (!run) return { processed: false, outcome: "skipped", message: "No queued run is due." };

  const settings = await ensureSettings(env.DB);
  if (!runModeAvailable(settings, run.mode)) {
    const message = `${run.mode === "full" ? "Full" : "Demo"} runs are disabled in Settings, so this queued run cannot start.`;
    return retryLater(env, run.id, now, message);
  }
  const enabledSegmentIds = new Set(
    settings.segments.filter((segment) => segment.enabled).map((segment) => segment.id),
  );
  if (!run.segmentIds.every((id) => enabledSegmentIds.has(id))) {
    const message =
      "A selected business type is disabled in Settings, so this queued run cannot start. Re-enable it or cancel the run.";
    return retryLater(env, run.id, now, message);
  }

  const plan = run.plan as Record<string, unknown>;
  const required =
    run.queueRequiredCredits ??
    remainingRunRequirement(estimateOf(plan), Boolean(plan.boundaryDeferred));
  const dailyBudget = settings.discovery.dailyCreditBudget;
  if (required > dailyBudget) {
    const message = `This queued run needs up to ${required} credits, which exceeds the current daily budget of ${dailyBudget}. Reduce scope or recreate the run.`;
    await updateRunStatusIf(env.DB, run.id, "queued", "failed");
    await updateQueuedRun(env.DB, run.id, { nextAttemptAt: null, lastError: message });
    await insertEvent(env.DB, {
      runId: run.id,
      eventType: "run_failed",
      payload: { code: "queue_requirement_exceeds_budget", message, requiredCredits: required, dailyBudget },
    });
    return { processed: true, runId: run.id, outcome: "failed", message };
  }

  const claimed = await claimQueuedRun(env.DB, run.id, now.toISOString());
  if (!claimed) return { processed: false, outcome: "skipped", message: "Queued run was claimed elsewhere." };

  const day = utcDayKey(now);
  await ensureBudgetDay(env.DB, day, { seedCurrentDay: day === utcDayKey(), now });
  const usageResponse = await getUsageResponse(env.DB, settings, now);
  const geoapify = usageResponse.usage.geoapify;
  const reserved = await reserveRunBudget(env.DB, {
    runId: run.id,
    day,
    amount: required,
    dailyBudget,
    now,
  });
  if (!reserved) {
    const message = `Waiting for budget: needs up to ${required} credits but only ${geoapify.available} remain today (${geoapify.used} used, ${geoapify.held} held of ${geoapify.dailyBudget}).`;
    return retryLater(env, run.id, now, message, { incrementAttempts: true });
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
      const hold = await getRunBudgetHold(env.DB, run.id);
      if (hold) await releaseRunBudgetHold(env.DB, run.id);
      const message = sanitizeErrorMessage(
        error instanceof Error ? error.message : "Could not start the queued workflow.",
      );
      const result = await retryLater(env, run.id, now, message, { incrementAttempts: true });
      return { ...result, outcome: "waiting" };
    }
  }

  await insertEvent(env.DB, {
    runId: run.id,
    eventType: "run_started",
    actorEmail: null,
    payload: {
      area: run.areaText,
      queued: true,
      queuedAt: run.queuedAt,
      requiredCredits: required,
      availableBeforeHold: geoapify.available,
      day,
    },
  });
  return { processed: true, runId: run.id, outcome: "started" };
}

