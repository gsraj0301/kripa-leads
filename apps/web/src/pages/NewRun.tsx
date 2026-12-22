import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  boundaryFromGeocodeCandidate,
  estimateDiscoveryCredits,
  estimateExtractionRun,
  prioritizeDiscoveryCategories,
  type GeocodeCandidate,
  type RunResponse,
} from "@kripa/shared";
import { useAppData } from "../context";
import { apiJson } from "../helpers";

type GeocodeResponse = { candidates: GeocodeCandidate[]; creditsUsed: number };

const STEPS = ["Where", "Business type", "Review & create"] as const;

export function NewRunPage() {
  const { settings, refreshRuns } = useAppData();
  const navigate = useNavigate();

  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [area, setArea] = useState("");
  const [countryCode, setCountryCode] = useState(settings.discovery.defaultCountryCode ?? "in");
  const [geocodeCredits, setGeocodeCredits] = useState(0);
  const [candidates, setCandidates] = useState<GeocodeCandidate[]>([]);
  const [selectedPlaceId, setSelectedPlaceId] = useState("");
  const [segmentIds, setSegmentIds] = useState<string[]>(() =>
    settings.segments.filter((segment) => segment.enabled).map((segment) => segment.id),
  );
  const [includeDelivered, setIncludeDelivered] = useState(false);
  const demoAvailable = settings.demo?.enabled ?? true;
  const [runMode, setRunMode] = useState<"demo" | "full">(demoAvailable ? "demo" : "full");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enabledSegments = settings.segments.filter((segment) => segment.enabled);
  const selectedSegments = enabledSegments.filter((segment) => segmentIds.includes(segment.id));
  const selectedCandidate = candidates.find((candidate) => candidate.placeId === selectedPlaceId);
  const demoActive = demoAvailable && runMode === "demo";
  const demo = settings.demo;

  const categories = useMemo(() => {
    if (demoActive && demo) {
      return prioritizeDiscoveryCategories(selectedSegments, demo.maxCategories);
    }
    return [...new Set(selectedSegments.flatMap((segment) => segment.categories))];
  }, [selectedSegments, demoActive, demo]);

  const perCategoryResults = demoActive && demo ? demo.maxPlaceDetails : settings.discovery.maxResultsPerCategory;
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not search for the area.");
    } finally {
      setBusy(false);
    }
  };

  const toggleSegment = (id: string) => {
    setSegmentIds((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  };

  const createPlan = async () => {
    if (!selectedCandidate || selectedSegments.length === 0) return;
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
          boundary: boundaryFromGeocodeCandidate(selectedCandidate),
          geocodeCredits,
        }),
      });
      await refreshRuns();
      navigate(`/runs/${body.run.id}`, {
        state: { notice: "Plan created. Start discovery when you are ready." },
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the plan.");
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

          <div className="mt-4 space-y-2">
            {enabledSegments.map((segment) => (
              <label
                key={segment.id}
                className={`choice-row ${segmentIds.includes(segment.id) ? "choice-row-selected" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={segmentIds.includes(segment.id)}
                  onChange={() => toggleSegment(segment.id)}
                />
                <span>
                  <span className="block font-medium">{segment.label}</span>
                  <span className="block text-xs text-[color:var(--text-dim)]">{segment.buyer}</span>
                </span>
              </label>
            ))}
          </div>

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
              <label className={`choice-row ${runMode === "demo" ? "choice-row-selected" : ""}`}>
                <input
                  type="radio"
                  name="runMode"
                  checked={runMode === "demo"}
                  onChange={() => setRunMode("demo")}
                />
                <span>
                  <span className="block font-medium">Demo</span>
                  <span className="block text-xs text-[color:var(--text-dim)]">
                    Small real sample (usually about 4–5 businesses). Works on the free plan.
                  </span>
                </span>
              </label>
              <label
                className={`choice-row ${runMode === "full" ? "choice-row-selected" : ""} ${
                  demoAvailable ? "opacity-50" : ""
                }`}
              >
                <input
                  type="radio"
                  name="runMode"
                  checked={runMode === "full"}
                  onChange={() => setRunMode("full")}
                  disabled={demoAvailable}
                />
                <span>
                  <span className="block font-medium">Full</span>
                  <span className="block text-xs text-[color:var(--text-dim)]">
                    {demoAvailable
                      ? "Requires the Cloudflare Workers Paid plan."
                      : "Production-scale run with more results and longer processing."}
                  </span>
                </span>
              </label>
            </div>
          </fieldset>

          <div className="mt-5 rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3 text-sm">
            <p className="text-[color:var(--text)]">
              {demoActive ? (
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
              The run stops safely before exceeding the daily budget.
            </p>
            {selectedCandidate && (
              <details className="mt-2 text-xs text-[color:var(--text-dim)]">
                <summary className="cursor-pointer">Estimated usage details</summary>
                <p className="mt-1">
                  Up to {estimate.total} map credits of the {settings.discovery.dailyCreditBudget} daily limit;
                  AI reading up to ~{extractionEstimate.tokens.toLocaleString()} tokens in ~{extractionEstimate.calls}{" "}
                  calls (about {extractionEstimate.minutes} min at a {Math.max(1, settings.extraction.minIntervalMs / 1000)}s
                  interval), plus website checks.
                </p>
              </details>
            )}
          </div>

          <div className="mt-5 flex justify-between gap-2">
            <button type="button" className="btn btn-ghost" onClick={() => setStep(1)} disabled={busy}>
              Back
            </button>
            <button
              type="button"
              className="btn btn-gold"
              disabled={busy || !selectedCandidate || selectedSegments.length === 0}
              onClick={() => void createPlan()}
            >
              {busy ? "Creating plan…" : "Create plan"}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
