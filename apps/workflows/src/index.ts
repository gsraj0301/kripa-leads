import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import {
  ensureSettings,
  getRun,
  insertEvent,
  releaseRunBudgetHold,
  updateRunCounts,
  updateRunPause,
  updateRunStatus,
} from "@kripa/db";
import {
  type EnrichmentConfig,
  type RunCounts,
  createBudgetedFetch,
  sanitizeErrorMessage,
  SubrequestBudgetExceeded,
} from "@kripa/shared";
import type { EnrichmentBatchResult } from "./enrichment";
import type { ScoringStepResult } from "./scoring";
import { discoverRun } from "./discovery";
import { enrichBatch, finalizeEnrichmentCounts } from "./enrichment";
import { prepareDeferredBoundary } from "./boundary";
import {
  emitQuoteWarningIfNeeded,
  finalizeScoringCounts,
  loadScoringContext,
  markExtractionDisabled,
  markRunBudgetShortfall,
  markUnscorableProspects,
  scoreNextProspect,
} from "./scoring";

export interface LeadRunParams {
  runId: string;
}

export interface WorkflowEnv {
  DB: D1Database;
  GEOAPIFY_API_KEY?: string;
  GROQ_API_KEY?: string;
}

function zeroRunCounts(): RunCounts {
  return {
    raw: 0,
    enterpriseExcluded: 0,
    valid: 0,
    enriched: 0,
    enrichmentFailures: 0,
    pagesFetched: 0,
    skippedNoWebsite: 0,
    robotsBlocked: 0,
    scored: 0,
    notScored: 0,
    belowFloor: 0,
    qualified: 0,
    rejected: 0,
    exported: 0,
    creditsUsed: 0,
    tokensUsed: 0,
    tokensIn: 0,
    tokensOut: 0,
    extractionCalls: 0,
    extractionFailures: 0,
    quoteFailures: 0,
    quoteChecks: 0,
    countFailures: 0,
    countChecks: 0,
    enrichmentFailureReasons: {},
    droppedDelivered: 0,
    droppedSuppressed: 0,
    droppedSnoozed: 0,
    outsideBoundary: 0,
    invalid: 0,
    duplicatePlaceIds: 0,
    duplicateCompanyKeys: 0,
  };
}

const NO_RETRY: WorkflowStepConfig = { retries: { limit: 0, delay: 0 } };

export class LeadRunWorkflow extends WorkflowEntrypoint<WorkflowEnv, LeadRunParams> {
  async run(event: WorkflowEvent<LeadRunParams>, step: WorkflowStep) {
    const runId = event.payload?.runId;
    if (!runId) throw new Error("Workflow payload is missing runId.");

    try {
      // Load the run's mode and the settings snapshot needed by this instance.
      // Caps depend on run.mode, never on whichever mode happens to be enabled
      // globally after the run was created.
      const runConfig = await step.do("load-run-config", NO_RETRY, async () => {
        const run = await getRun(this.env.DB, runId);
        if (!run) throw new Error(`Run ${runId} not found.`);
        const settings = await ensureSettings(this.env.DB);
        return {
          runMode: run.mode,
          demo: settings.demo,
          full: settings.full,
          enrichment: settings.enrichment,
        };
      });

      const isDemo = runConfig.runMode === "demo";
      if (isDemo && !runConfig.demo.enabled) {
        throw new Error("Demo runs are disabled in Settings.");
      }
      if (!isDemo && !runConfig.full.enabled) {
        throw new Error("Full runs are disabled in Settings.");
      }
      const demo = runConfig.demo;
      const externalBudget = isDemo
        ? demo.externalSubrequestBudget
        : runConfig.full.externalSubrequestBudget;
      // Counts every outbound fetch made by this Workflow instance. Even on
      // Workers Paid, stop below the 10,000 request instance cap.
      const budgetedFetch = createBudgetedFetch(
        externalBudget,
        isDemo ? "Demo" : "Full",
      );

      const boundary = await step.do("prepare-boundary", NO_RETRY, async () =>
        prepareDeferredBoundary(this.env, runId),
      );

      const discovered = await step.do("discover", NO_RETRY, async () => {
        await updateRunStatus(this.env.DB, runId, "discovering");
        return discoverRun(this.env, runId, {
          fetchImpl: budgetedFetch.fetch,
          maxCategories: isDemo ? demo.maxCategories : undefined,
          maxPlaceDetails: isDemo ? demo.maxPlaceDetails : undefined,
        });
      });
      const { detailsFailures, ...baseCounts } = discovered;

      await updateRunStatus(this.env.DB, runId, "enriching");

      let batchIndex = 0;
      for (;;) {
        const result: EnrichmentBatchResult = await step.do(
          `enrich-batch-${batchIndex}`,
          NO_RETRY,
          async () => {
            const enrichmentConfig: EnrichmentConfig = isDemo
              ? {
                  ...runConfig.enrichment,
                  maxPagesPerProspect: demo.maxPagesPerProspect,
                  maxRedirects: demo.maxRedirects,
                }
              : runConfig.enrichment;
            return enrichBatch(
              this.env,
              runId,
              enrichmentConfig,
              isDemo ? demo.maxWebsites : 20,
              budgetedFetch.fetch,
            );
          },
        );
        batchIndex += 1;
        if (!result.done) {
          await step.do(`sync-enrichment-${batchIndex}`, async () => {
            const counts = await finalizeEnrichmentCounts(this.env, runId, baseCounts as RunCounts);
            await updateRunCounts(this.env.DB, runId, counts);
            return counts;
          });
        }
        if (result.done) break;
        if (batchIndex > 1_000) throw new Error("Enrichment batch limit exceeded.");
      }

      const enrichedCounts = await step.do("summarize-enrichment", async () =>
        finalizeEnrichmentCounts(this.env, runId, baseCounts as RunCounts),
      );

      const scoringContext = await step.do("load-scoring-context", async () =>
        loadScoringContext(this.env, runId),
      );
      await updateRunStatus(this.env.DB, runId, "scoring");
      await step.do("mark-unscorable", async () => markUnscorableProspects(this.env, runId));

      if (scoringContext.extraction.enabled) {
        let scoringStep = 0;
        let extractionCount = 0;
        for (;;) {
          const result: ScoringStepResult = await step.do(
            `score-prospect-${scoringStep}`,
            NO_RETRY,
            async () =>
              scoreNextProspect(this.env, runId, scoringContext, budgetedFetch.fetch),
          );
          scoringStep += 1;
          if (result.kind === "done") break;
          if (result.kind === "processed") {
            await step.do(`sync-scoring-${scoringStep}`, async () => {
              const counts = await finalizeScoringCounts(this.env, runId, enrichedCounts);
              await updateRunCounts(this.env.DB, runId, counts);
              return counts;
            });
            if (result.usage !== null) {
              extractionCount += 1;
              if (isDemo && extractionCount >= demo.maxExtractions) break;
            }
          }
          if (result.kind === "quota") {
            const resumeAt = new Date(Math.max(Date.now() + 1_000, result.retryAt));
            const resumeIso = resumeAt.toISOString();
            await step.do(`pause-for-quota-${scoringStep}`, async () => {
              await updateRunStatus(this.env.DB, runId, "paused");
              await updateRunPause(this.env.DB, runId, {
                pausedUntil: resumeIso,
                reason:
                  "The daily Groq token allowance is used up. This run resumes automatically after the UTC reset.",
              });
              await insertEvent(this.env.DB, {
                runId,
                eventType: "run_warning",
                payload: {
                  code: "groq_daily_quota",
                  pausedUntil: resumeIso,
                  message: "Daily Groq token allowance reached; waiting for the UTC reset.",
                },
              });
            });
            await step.sleepUntil(`quota-wait-${scoringStep}`, resumeAt);
            await step.do(`resume-after-quota-${scoringStep}`, async () => {
              await updateRunPause(this.env.DB, runId, { pausedUntil: null, reason: null });
              await updateRunStatus(this.env.DB, runId, "scoring");
              await insertEvent(this.env.DB, {
                runId,
                eventType: "run_resumed",
                payload: { resumedAt: new Date().toISOString() },
              });
            });
          } else if (result.kind === "subrequest_budget") {
            await insertEvent(this.env.DB, {
              runId,
              eventType: "run_warning",
              payload: { code: "subrequest_limit", phase: "scoring", used: result.used },
            });
            break;
          } else if (result.kind === "run_budget") {
            await step.do("mark-run-budget-shortfall", async () =>
              markRunBudgetShortfall(this.env, runId),
            );
            await insertEvent(this.env.DB, {
              runId,
              eventType: "run_warning",
              payload: { code: "run_token_budget", tokensUsed: result.used },
            });
            break;
          } else if (result.kind === "resource") {
            await insertEvent(this.env.DB, {
              runId,
              eventType: "run_warning",
              payload: { code: "resource_limit", message: sanitizeErrorMessage(result.message) },
            });
            throw new Error(`Resource limit hit: ${sanitizeErrorMessage(result.message)}`);
          }
          if (scoringStep > 2_000) throw new Error("Scoring step limit exceeded.");
        }
      } else {
        await step.do("mark-extraction-disabled", async () =>
          markExtractionDisabled(this.env, runId),
        );
        await insertEvent(this.env.DB, {
          runId,
          eventType: "run_warning",
          payload: { code: "extraction_disabled" },
        });
      }

      await step.do("quote-warning", async () => emitQuoteWarningIfNeeded(this.env, runId));
      const counts = await step.do("summarize-scoring", async () =>
        finalizeScoringCounts(this.env, runId, enrichedCounts),
      );

      await updateRunPause(this.env.DB, runId, { pausedUntil: null, reason: null });
      await updateRunStatus(this.env.DB, runId, "completed", counts);
      await releaseRunBudgetHold(this.env.DB, runId);
      await insertEvent(this.env.DB, {
        runId,
        eventType: "run_scored",
        payload: {
          ...counts,
          discoveryDetailsFailures: detailsFailures,
          enrichmentBatches: batchIndex,
          boundarySpentCredits: boundary.spent,
        },
      });
      return counts;
    } catch (error) {
      const message = sanitizeErrorMessage(
        error instanceof Error ? error.message : String(error),
      );
      try {
        await updateRunPause(this.env.DB, runId, { pausedUntil: null, reason: null });
        if (error instanceof SubrequestBudgetExceeded) {
          await insertEvent(this.env.DB, {
            runId,
            eventType: "run_warning",
            payload: {
              code: "subrequest_limit",
              message,
              used: error.used,
              limit: error.limit,
            },
          });
        }
        await updateRunStatus(this.env.DB, runId, "failed");
        await insertEvent(this.env.DB, {
          runId,
          eventType: "run_failed",
          payload: {
            message,
            code: error instanceof SubrequestBudgetExceeded ? "subrequest_limit" : "run_error",
          },
        });
      } finally {
        try {
          await releaseRunBudgetHold(this.env.DB, runId);
        } catch (releaseError) {
          console.error(
            "release_budget_hold_failed",
            runId,
            releaseError instanceof Error ? releaseError.message : String(releaseError),
          );
        }
      }
      throw error;
    }
  }
}
