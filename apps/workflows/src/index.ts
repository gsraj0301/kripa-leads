import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { ensureSettings, insertEvent, updateRunStatus } from "@kripa/db";
import {
  type EnrichmentConfig,
  type RunCounts,
  createBudgetedFetch,
  type DemoConfig,
  DEMO_DEFAULTS,
  DemoBudgetExceeded,
} from "@kripa/shared";
import type { EnrichmentBatchResult } from "./enrichment";
import type { ScoringStepResult } from "./scoring";
import { discoverRun } from "./discovery";
import { enrichBatch, finalizeEnrichmentCounts } from "./enrichment";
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
    outsideBoundary: 0,
    invalid: 0,
    duplicatePlaceIds: 0,
    duplicateCompanyKeys: 0,
  };
}

export class LeadRunWorkflow extends WorkflowEntrypoint<WorkflowEnv, LeadRunParams> {
  async run(event: WorkflowEvent<LeadRunParams>, step: WorkflowStep) {
    const runId = event.payload?.runId;
    if (!runId) throw new Error("Workflow payload is missing runId.");

    try {
      // Load run configuration once: whether demo mode is enabled, the demo caps,
      // and the enrichment config. One shared budgeted fetch counts every external
      // call across discovery, enrichment and scoring within this Workflow instance.
      const runConfig = await step.do("load-run-config", async () => {
        const settings = await ensureSettings(this.env.DB);
        return {
          demoEnabled: settings.demo?.enabled ?? true,
          demo: settings.demo,
          enrichment: settings.enrichment,
        };
      });

      const budgetEnabled = runConfig.demoEnabled;
      const demo = runConfig.demo ?? DEMO_DEFAULTS;
      const budgetedFetch = createBudgetedFetch(
        budgetEnabled ? demo.externalSubrequestBudget : Infinity,
      );

      const demoStepConfig: WorkflowStepConfig = budgetEnabled
        ? { retries: { limit: 0, delay: 0 } }
        : { retries: { limit: 5, delay: 1000 } };

      const discovered = await step.do(
        "discover",
        demoStepConfig,
        async () => {
          await updateRunStatus(this.env.DB, runId, "discovering");
          try {
            return await discoverRun(this.env, runId, {
              fetchImpl: budgetedFetch.fetch,
              maxCategories: budgetEnabled ? demo.maxCategories : undefined,
              maxPlaceDetails: budgetEnabled ? demo.maxPlaceDetails : undefined,
            });
          } catch (error) {
            if (error instanceof DemoBudgetExceeded) {
              await insertEvent(this.env.DB, {
                runId,
                eventType: "run_warning",
                payload: { code: "demo_limit", phase: "discovery", message: error.message },
              });
              return { ...zeroRunCounts(), detailsFailures: 0 };
            }
            throw error;
          }
        },
      );

      const { detailsFailures, ...baseCounts } = discovered;

      await updateRunStatus(this.env.DB, runId, "enriching");

      let batchIndex = 0;
      for (;;) {
        const result: EnrichmentBatchResult = await step.do(
          `enrich-batch-${batchIndex}`,
          demoStepConfig,
          async () => {
            const demoConfig: EnrichmentConfig = budgetEnabled
              ? {
                  ...runConfig.enrichment,
                  maxPagesPerProspect: demo.maxPagesPerProspect,
                  maxRedirects: demo.maxRedirects,
                }
              : runConfig.enrichment;
            return enrichBatch(
              this.env,
              runId,
              demoConfig,
              budgetEnabled ? demo.maxWebsites : 20,
              budgetedFetch.fetch,
            );
          },
        );
        batchIndex += 1;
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
            demoStepConfig,
            async () =>
              scoreNextProspect(this.env, runId, scoringContext, budgetedFetch.fetch),
          );
          scoringStep += 1;
          if (result.kind === "done") break;
          if (result.kind === "processed" && result.usage !== null) {
            extractionCount += 1;
            if (budgetEnabled && extractionCount >= demo.maxExtractions) break;
          }
          if (result.kind === "quota") {
            await step.sleepUntil(`quota-wait-${scoringStep}`, result.retryAt);
          } else if (result.kind === "demo_budget") {
            await insertEvent(this.env.DB, {
              runId,
              eventType: "run_warning",
              payload: { code: "demo_limit", phase: "scoring", used: result.used },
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
              payload: { code: "resource_limit", message: result.message },
            });
            throw new Error(`Resource limit hit: ${result.message}`);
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

      await updateRunStatus(this.env.DB, runId, "completed", counts);
      await insertEvent(this.env.DB, {
        runId,
        eventType: "run_scored",
        payload: {
          ...counts,
          discoveryDetailsFailures: detailsFailures,
          enrichmentBatches: batchIndex,
        },
      });
      return counts;
    } catch (error) {
      if (error instanceof DemoBudgetExceeded) {
        await insertEvent(this.env.DB, {
          runId,
          eventType: "run_warning",
          payload: { code: "demo_limit", message: error.message },
        });
        await updateRunStatus(this.env.DB, runId, "completed");
        return {};
      }
      await updateRunStatus(this.env.DB, runId, "failed");
      await insertEvent(this.env.DB, {
        runId,
        eventType: "run_failed",
        payload: {
          message: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  }
}
