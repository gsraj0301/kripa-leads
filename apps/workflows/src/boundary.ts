import {
  BoundarySchema,
  GeoapifyClient,
  asRecord,
  asString,
  featureGeometry,
  sanitizeErrorMessage,
  type Boundary,
} from "@kripa/shared";
import {
  getRun,
  getRunBudgetHold,
  recordRunGeoapifySpend,
  updateRunPlanAndBoundary,
} from "@kripa/db";
import type { WorkflowEnv } from "./index";

export async function prepareDeferredBoundary(
  env: WorkflowEnv,
  runId: string,
): Promise<{ resolved: boolean; spent: number; boundarySource: string }> {
  const run = await getRun(env.DB, runId);
  if (!run) throw new Error(`Run ${runId} not found.`);
  const plan = run.plan as Record<string, unknown>;
  if (!plan.boundaryDeferred) {
    return { resolved: false, spent: 0, boundarySource: String(plan.boundarySource ?? "none") };
  }
  const parsed = BoundarySchema.safeParse(plan.boundary);
  let boundary: Boundary | null = parsed.success ? parsed.data : null;
  let boundarySource = boundary?.source ?? "none";
  const apiKey = env.GEOAPIFY_API_KEY?.trim();
  if (!apiKey || !run.resolvedPlaceId) {
    return { resolved: false, spent: 0, boundarySource };
  }

  const hold = await getRunBudgetHold(env.DB, runId);
  if (!hold) throw new Error("Run has no budget reservation for boundary planning.");
  const minIntervalMs =
    typeof plan.minIntervalMs === "number" && Number.isFinite(plan.minIntervalMs)
      ? Math.max(0, plan.minIntervalMs)
      : 300;
  const client = new GeoapifyClient({
    apiKey,
    minIntervalMs,
    creditLimit: hold.amount,
  });
  let spent = 0;
  try {
    const feature = await client.placeBoundary(run.resolvedPlaceId, { label: run.resolvedLabel });
    const record = feature ? featureGeometry(feature) : null;
    const properties = record ? asRecord(record.properties) : null;
    const featurePlaceId = properties ? asString(properties.place_id) : null;
    const next = feature
      ? BoundarySchema.safeParse({
          kind: "polygon",
          source: "boundaries_api",
          placeId: featurePlaceId ?? run.resolvedPlaceId,
          label: run.resolvedLabel,
          geometry: featureGeometry(feature),
        })
      : null;
    if (next?.success) {
      boundary = next.data;
      boundarySource = "boundaries_api";
    }
  } catch {
    boundarySource = boundary?.source ?? "none";
  } finally {
    spent = client.creditsUsed;
    if (spent > 0) {
      await recordRunGeoapifySpend(env.DB, {
        runId,
        day: hold.day,
        amount: spent,
        now: new Date(),
      });
    }
  }

  const nextPlan: Record<string, unknown> = {
    ...plan,
    boundary,
    boundarySource,
    boundaryDeferred: false,
    boundaryCredits: Number(plan.boundaryCredits ?? 0) + spent,
    planningCredits: Number(plan.planningCredits ?? 0) + spent,
  };
  const nextScoring: Record<string, unknown> = {
    ...run.scoringSnapshot,
    boundary,
  };
  await updateRunPlanAndBoundary(env.DB, runId, {
    boundary,
    plan: nextPlan,
    scoringSnapshot: nextScoring,
  });
  return { resolved: true, spent, boundarySource };
}

export { sanitizeErrorMessage };
