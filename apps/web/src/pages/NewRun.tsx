import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  boundaryFromGeocodeCandidate,
  budgetVerdict,
  estimateDiscoveryCredits,
  estimateExtractionRun,
  prioritizeDiscoveryCategories,
  type GeocodeCandidate,
  type RunResponse,
  type UsageResponse,
} from "@kripa/shared";
import { useAppData } from "../context";
import { apiJson, formatDate } from "../helpers";

type GeocodeResponse = { candidates: GeocodeCandidate[]; creditsUsed: number };
type RunMode = "demo" | "full";

const STEPS = ["Where", "Business type", "Review & create"] as const;

export function NewRunPage() {
  const { settings, refreshRuns } = useAppData();
  const navigate = useNavigate();

  const fullAvailable = settings.full?.enabled ?? false;
  const demoAvailable = settings.demo?.enabled ?? false;

  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [area, setArea] = useState("");
  const [countryCode, setCountryCode] = useState(settings.discovery.defaultCountryCode ?? "in");
  const [geocodeCredits, setGeocodeCredits] = useState(0);
  const [candidates, setCandidates] = useState<GeocodeCandidate[]>([]);
  const [selectedPlaceId, setSelectedPlaceId] = useState("");
  const [segmentIds, setSegmentIds] = useState<string[]>([]);
  const [typeSearch, setTypeSearch] = useState("");
  const [includeDelivered, setIncludeDelivered] = useState(false);
  const [runMode, setRunMode] = useState<RunMode>(fullAvailable ? "full" : "demo");
  const [queueIfInsufficient, setQueueIfInsufficient] = useState(false);
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshUsage = useCallback(async () => {
    try {
      const body = await apiJson<UsageResponse>("/api/usage");
      setUsage(body);
      setUsageError(null);
    } catch (err) {
      setUsageError(err instanceof Error ? err.message : "Could not load today's budget usage.");
    }
  }, []);

  useEffect(() => {
    void refreshUsage();
  }, [refreshUsage]);

  const enabledSegments = settings.segments.filter((segment) => segment.enabled);
  const filteredSegments = enabledSegments.filter((segment) => {
    const query = typeSearch.trim().toLowerCase();
    if (!query) return true;
    return (
      segment.label.toLowerCase().includes(query) ||
      segment.buyer.toLowerCase().includes(query) ||
      segment.id.toLowerCase().includes(query) ||
      segment.categories.some((category) => category.toLowerCase().includes(query))
    );
  });
  const selectedSegments = enabledSegments.filter((segment) => segmentIds.includes(segment.id));
  const overlappingCategories = useMemo(() => {
    const owners = new Map<string, string[]>();
    for (const segment of selectedSegments) {
      for (const category of segment.categories) {
        const current = owners.get(category) ?? [];
        current.push(segment.label);
        owners.set(category, current);
      }
    }
    return [...owners.entries()].filter(([, labels]) => labels.length > 1);
  }, [selectedSegments]);
  const selectedCandidate = candidates.find((candidate) => candidate.placeId === selectedPlaceId);
  const isDemo = runMode === "demo";
  const modeAvailable = isDemo ? demoAvailable : fullAvailable;
  const demo = settings.demo;

  const categories = useMemo(() => {
    if (isDemo) {
      return prioritizeDiscoveryCategories(selectedSegments, demo.maxCategories);
    }
    return [...new Set(selectedSegments.flatMap((segment) => segment.categories))];
  }, [selectedSegments, isDemo, demo]);

  const perCategoryResults = isDemo ? demo.maxPlaceDetails : settings.discovery.maxResultsPerCategory;
  const selectedBoundary = selectedCandidate ? boundaryFromGeocodeCandidate(selectedCandidate) : null;
  const boundaryReserve =
    selectedBoundary && selectedBoundary.kind !== "polygon" ? settings.discovery.boundaryCreditReserve : 0;
  const estimate = estimateDiscoveryCredits(categories.length, perCategoryResults, boundaryReserve);
  const extractionEstimate = estimateExtractionRun({
    categories: categories.length,
    maxResultsPerCategory: perCategoryResults,
    runTokenBudget: settings.extraction.runTokenBudget,
    estimatedTokensPerProspect: settings.extraction.estimatedTokensPerProspect,
    minIntervalMs: settings.extraction.minIntervalMs,
  });
  const geoapifyUsage = usage?.usage.geoapify ?? null;
  const groqUsage = usage?.usage.groq ?? null;
  const verdict =
    selectedCandidate && geoapifyUsage && groqUsage
      ? budgetVerdict({
          mode: runMode,
          estimate,
          extraction: extractionEstimate,
          geoapify: geoapifyUsage,
          groq: groqUsage,
        })
      : null;
  const requiresQueue = verdict !== null && !verdict.canRunToday;
  const queuePossible =
    verdict !== null && geoapifyUsage !== null && verdict.queuedRequirement <= geoapifyUsage.dailyBudget;
  const canSubmit =
    !busy &&
    modeAvailable &&
    !!selectedCandidate &&
    selectedSegments.length > 0 &&
    (!requiresQueue || (queuePossible && queueIfInsufficient));

  const geocode = async () => {
    setError(null);
    setBusy(true);
    try {
      const body = await apiJson<GeocodeResponse>("/api/geocode", {
        method: "POST",
        body: JSON.stringify({ area, countryCode: countryCode || undefined }),
      });
      setCandidates(body.candidates);
      setSelectedPlaceId(body.candidates[0]?.placeId ?? "");
      setGeocodeCredits(typeof body.creditsUsed === "number" ? body.creditsUsed : 0);
      if (body.candidates.length === 0) {
        setError("No matching area found. Try a wider or simpler place name.");
      }
      await refreshUsage();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not search for the area.");
      await refreshUsage();
    } finally {
      setBusy(false);
    }
  };

  const toggleSegment = (id: string) => {
    setSegmentIds((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  };

  const selectAllSegments = () => {
    setSegmentIds(enabledSegments.map((segment) => segment.id));
  };

  const clearSegments = () => {
    setSegmentIds([]);
  };

  const createPlan = async () => {
    if (!selectedCandidate || selectedSegments.length === 0 || !canSubmit) return;
    setError(null);
    setBusy(true);
    try {
      const body = await apiJson<RunResponse>("/api/runs", {
        method: "POST",
        body: JSON.stringify({
          areaText: area,
          resolvedPlaceId: selectedCandidate.placeId,
          resolvedLabel: selectedCandidate.label,
          segmentIds,
          includePreviouslyDelivered: includeDelivered,
          mode: runMode,
          queueIfInsufficient: Boolean(requiresQueue && queueIfInsufficient),
          boundary: boundaryFromGeocodeCandidate(selectedCandidate),
          geocodeCredits,
        }),
      });
      await refreshRuns();
      navigate(`/runs/${body.run.id}`, {
        state: {
          notice:
            body.run.status === "queued"
              ? "Run queued. It will start automatically at the next UTC reset if budget is still available."
              : "Plan created. Start discovery when you are ready.",
        },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the plan.");
      await refreshUsage();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <Link to="/" className="text-sm text-[color:var(--text-dim)] hover:text-[color:var(--text)]">
          ← Dashboard
        </Link>
        <h1 className="mt-2 text-2xl sm:text-3xl">Plan a new run</h1>
        <p className="mt-1 text-sm text-[color:var(--text-dim)]">
          Three quick steps: pick the area, choose the business type, then create the plan.
        </p>
      </div>

      <ol className="wizard-steps" aria-label="Progress">
        {STEPS.map((label, index) => (
          <li
            key={label}
            className={
              index === step ? "wizard-step wizard-step-active" : index < step ? "wizard-step wizard-step-done" : "wizard-step"
            }
            aria-current={index === step ? "step" : undefined}
          >
            <span className="wizard-step-num">{index + 1}</span>
            <span>{label}</span>
          </li>
        ))}
      </ol>

      {!fullAvailable && !demoAvailable && (
        <div className="msg msg-warn" role="status">
          No run mode is enabled. An admin can enable Full or Demo in Settings.
        </div>
      )}

      {error && (
        <div className="msg msg-error" role="alert">
          {error}
        </div>
      )}

      {step === 0 && (
        <section className="card p-5">
          <h2 className="text-lg font-semibold">Where should we look?</h2>
          <p className="mt-1 text-sm text-[color:var(--text-dim)]">
            Enter a city, town, or district. Then choose the best match.
          </p>

          <form
            className="mt-4 flex flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void geocode();
            }}
          >
            <label className="min-w-[16rem] flex-1">
              <span className="mb-1 block text-xs font-medium text-[color:var(--text-dim)]">Area</span>
              <input
                value={area}
                onChange={(event) => setArea(event.target.value)}
                placeholder="For example: Chennai"
                className="input"
                autoFocus
              />
            </label>
            <label className="w-28">
              <span className="mb-1 block text-xs font-medium text-[color:var(--text-dim)]">Country</span>
              <input
                value={countryCode}
                onChange={(event) => setCountryCode(event.target.value.toLowerCase())}
                maxLength={2}
                className="input uppercase"
                aria-label="Country code"
              />
            </label>
            <button type="submit" disabled={busy || area.trim().length < 2} className="btn btn-brand">
              {busy ? "Searching…" : "Find area"}
            </button>
          </form>

          {candidates.length > 0 && (
            <div className="mt-5 space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-[color:var(--text-dim)]">
                Choose the area
              </div>
              {candidates.map((candidate) => (
                <label
                  key={candidate.placeId}
                  className={`choice-row ${selectedPlaceId === candidate.placeId ? "choice-row-selected" : ""}`}
                >
                  <input
                    type="radio"
                    name="place"
                    checked={selectedPlaceId === candidate.placeId}
                    onChange={() => setSelectedPlaceId(candidate.placeId)}
                  />
                  <span>
                    <span className="font-medium">{candidate.label}</span>
                    <span className="ml-2 text-xs text-[color:var(--text-dim)]">
                      {candidate.resultType ?? "place"}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}

          <div className="mt-5 flex justify-end">
            <button
              type="button"
              className="btn btn-gold"
              disabled={!selectedCandidate}
              onClick={() => setStep(1)}
            >
              Continue
            </button>
          </div>
        </section>
      )}

      {step === 1 && (
        <section className="card p-5">
          <h2 className="text-lg font-semibold">Which businesses do you want?</h2>
          <p className="mt-1 text-sm text-[color:var(--text-dim)]">
            Select one or more business types. You can change this for every run.
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <label className="min-w-[14rem] flex-1">
              <span className="sr-only">Search business types</span>
              <input
                className="input"
                value={typeSearch}
                onChange={(event) => setTypeSearch(event.target.value)}
                placeholder="Search business types, categories, or customers"
              />
            </label>
            <button type="button" className="btn btn-ghost btn-sm" onClick={selectAllSegments}>
              Select all
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={clearSegments}
              disabled={segmentIds.length === 0}
            >
              Clear
            </button>
          </div>
          <p className="mt-2 text-xs text-[color:var(--text-dim)]">
            {selectedSegments.length} of {enabledSegments.length} enabled type
            {enabledSegments.length === 1 ? "" : "s"} selected. Nothing is selected by default.
          </p>

          <div className="mt-3 max-h-[24rem] space-y-2 overflow-y-auto pr-1">
            {filteredSegments.length === 0 && (
              <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-4 text-sm text-[color:var(--text-dim)]">
                No enabled business types match “{typeSearch.trim()}”. Clear the search or ask an admin to add
                the type in Settings.
              </div>
            )}
            {filteredSegments.map((segment) => (
              <label
                key={segment.id}
                className={`choice-row ${segmentIds.includes(segment.id) ? "choice-row-selected" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={segmentIds.includes(segment.id)}
                  onChange={() => toggleSegment(segment.id)}
                />
                <span className="min-w-0">
                  <span className="block font-medium">{segment.label}</span>
                  <span className="block text-xs text-[color:var(--text-dim)]">{segment.buyer}</span>
                  <span className="mt-1 flex flex-wrap gap-1">
                    {segment.categories.map((category) => (
                      <span
                        key={category}
                        className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[color:var(--text-dim)]"
                      >
                        {category}
                      </span>
                    ))}
                  </span>
                </span>
              </label>
            ))}
          </div>

          {overlappingCategories.length > 0 && (
            <div className="msg msg-info mt-4" role="status">
              Some selected types share category keys, so the first selected matching type owns a shared
              prospect:{" "}
              {overlappingCategories
                .slice(0, 4)
                .map(([category, labels]) => `${category} (${[...new Set(labels)].join(" / ")})`)
                .join("; ")}
              {overlappingCategories.length > 4 ? "; …" : ""}.
            </div>
          )}

          <details className="mt-5">
            <summary className="cursor-pointer text-sm font-medium">Advanced options</summary>
            <label className="mt-3 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={includeDelivered}
                onChange={(event) => setIncludeDelivered(event.target.checked)}
                className="mt-1"
              />
              <span>
                Include companies already exported in earlier runs
                <span className="block text-xs text-[color:var(--text-dim)]">
                  Usually leave this unchecked. Exported companies are skipped so you don&apos;t contact them twice.
                </span>
              </span>
            </label>
          </details>

          <div className="mt-5 flex justify-between gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setStep(0)}>
              Back
            </button>
            <button
              type="button"
              className="btn btn-gold"
              disabled={selectedSegments.length === 0}
              onClick={() => setStep(2)}
            >
              Continue
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="card p-5">
          <h2 className="text-lg font-semibold">Review the plan</h2>
          <p className="mt-1 text-sm text-[color:var(--text-dim)]">
            Check the details below. Creating the plan does not start spending yet.
          </p>

          <dl className="summary-grid mt-4">
            <div>
              <dt>Area</dt>
              <dd>{selectedCandidate?.label ?? "—"}</dd>
            </div>
            <div>
              <dt>Business type</dt>
              <dd>{selectedSegments.map((segment) => segment.label).join(", ") || "—"}</dd>
            </div>
            <div>
              <dt>Include delivered</dt>
              <dd>{includeDelivered ? "Yes" : "No"}</dd>
            </div>
          </dl>

          <fieldset className="mt-5">
            <legend className="text-sm font-semibold">Run mode</legend>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <label
                className={`choice-row ${runMode === "full" ? "choice-row-selected" : ""} ${
                  fullAvailable ? "" : "opacity-50"
                }`}
              >
                <input
                  type="radio"
                  name="runMode"
                  checked={runMode === "full"}
                  onChange={() => setRunMode("full")}
                  disabled={!fullAvailable}
                />
                <span>
                  <span className="block font-medium">Full</span>
                  <span className="block text-xs text-[color:var(--text-dim)]">
                    {fullAvailable
                      ? "Production-scale run with all categories and longer processing."
                      : "Disabled in Settings."}
                  </span>
                </span>
              </label>
              <label
                className={`choice-row ${runMode === "demo" ? "choice-row-selected" : ""} ${
                  demoAvailable ? "" : "opacity-50"
                }`}
              >
                <input
                  type="radio"
                  name="runMode"
                  checked={runMode === "demo"}
                  onChange={() => setRunMode("demo")}
                  disabled={!demoAvailable}
                />
                <span>
                  <span className="block font-medium">Demo</span>
                  <span className="block text-xs text-[color:var(--text-dim)]">
                    {demoAvailable
                      ? "Small real sample (usually about 4–5 businesses). Works on the free plan."
                      : "Disabled in Settings."}
                  </span>
                </span>
              </label>
            </div>
          </fieldset>

          {usageError && (
            <div className="msg msg-warn mt-4" role="status">
              {usageError} The server will still enforce today&apos;s budget when you create the plan.
            </div>
          )}

          {usage && geoapifyUsage && groqUsage && (
            <div className="mt-4 grid gap-3 sm:grid-cols-3">
              <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3 text-sm">
                <div className="text-xs font-semibold uppercase tracking-wide text-[color:var(--text-dim)]">
                  Data budget today
                </div>
                <div className="mt-1 font-medium">
                  {geoapifyUsage.available} of {geoapifyUsage.dailyBudget} credits available
                </div>
                <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                  {geoapifyUsage.used} used · {geoapifyUsage.held} held by open runs
                </div>
              </div>
              <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3 text-sm">
                <div className="text-xs font-semibold uppercase tracking-wide text-[color:var(--text-dim)]">
                  AI tokens today
                </div>
                <div className="mt-1 font-medium">
                  {groqUsage.remaining.toLocaleString()} of {groqUsage.dailyTokenBudget.toLocaleString()} remaining
                </div>
                <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                  {groqUsage.used.toLocaleString()} used · resets {formatDate(geoapifyUsage.resetsAt)}
                </div>
              </div>
              <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3 text-sm">
                <div className="text-xs font-semibold uppercase tracking-wide text-[color:var(--text-dim)]">
                  Queued runs
                </div>
                <div className="mt-1 font-medium">{usage.usage.queuedRuns} waiting</div>
                <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                  Automatic starts at the next UTC reset.
                </div>
              </div>
            </div>
          )}

          <div className="mt-4 rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3 text-sm">
            <p className="text-[color:var(--text)]">
              {isDemo ? (
                <>
                  This demo run covers {categories.length} categor{categories.length === 1 ? "y" : "ies"} and checks
                  up to {perCategoryResults} places. It uses a small amount of today&apos;s data budget.
                </>
              ) : (
                <>
                  This full run covers {categories.length} categor{categories.length === 1 ? "y" : "ies"} with up to{" "}
                  {perCategoryResults} results each.
                </>
              )}
            </p>
            <p className="mt-1 text-xs text-[color:var(--text-dim)]">
              Estimated up to {estimate.total} map credits for planning and discovery. The run stops safely before
              exceeding the daily budget.
            </p>
            <details className="mt-2 text-xs text-[color:var(--text-dim)]">
              <summary className="cursor-pointer">Estimated usage details</summary>
              <p className="mt-1">
                Up to {verdict?.requiredCredits ?? estimate.total} map credits of the{" "}
                {settings.discovery.dailyCreditBudget} daily limit; AI reading up to ~
                {extractionEstimate.tokens.toLocaleString()} tokens in ~{extractionEstimate.calls} calls (about{" "}
                {extractionEstimate.minutes} min at a {Math.max(1, settings.extraction.minIntervalMs / 1000)}s interval),
                plus website checks.
              </p>
            </details>
          </div>

          {verdict && verdict.canRunToday && (
            <div className="msg msg-ok mt-4" role="status">
              Fits today&apos;s budget: up to {verdict.requiredCredits} credits required,{" "}
              {verdict.availableCredits} available.
              {verdict.ai.mayPauseForTokens && (
                <span className="block">
                  AI reading may need to pause until the next UTC reset because only{" "}
                  {verdict.ai.remainingTokens.toLocaleString()} tokens remain today. Paused runs resume automatically.
                </span>
              )}
            </div>
          )}

          {verdict && requiresQueue && (
            <div className="msg msg-warn mt-4" role="status">
              <div className="font-semibold">Not enough budget left today</div>
              <p className="mt-1">
                This run needs up to {verdict.requiredCredits} credits but only {verdict.availableCredits} are
                available today (short by {verdict.shortfallCredits}). Budget resets at {formatDate(verdict.resetsAt)}.
              </p>
              <p className="mt-1">
                {verdict.ai.mayPauseForTokens
                  ? `Only ${verdict.ai.remainingTokens.toLocaleString()} AI tokens remain today; queued work may pause at the AI allowance too.`
                  : "AI token allowance is sufficient for this estimate."}
              </p>
              {queuePossible ? (
                <label className="mt-2 flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={queueIfInsufficient}
                    onChange={(event) => setQueueIfInsufficient(event.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    Queue this run for the next UTC reset (needs up to {verdict.queuedRequirement} credits when it
                    starts). It starts automatically.
                  </span>
                </label>
              ) : (
                <p className="mt-2 text-sm">
                  Even when it executes this run needs up to {verdict.queuedRequirement} credits, which exceeds the
                  daily budget of {geoapifyUsage?.dailyBudget ?? settings.discovery.dailyCreditBudget}. Reduce the
                  business types or choose Demo.
                </p>
              )}
            </div>
          )}

          <div className="mt-5 flex justify-between gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setStep(1)} disabled={busy}>
              Back
            </button>
            <button
              type="button"
              className="btn btn-gold"
              disabled={!canSubmit}
              onClick={() => void createPlan()}
            >
              {busy
                ? "Creating plan…"
                : requiresQueue
                  ? "Queue for next reset"
                  : "Create plan"}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
