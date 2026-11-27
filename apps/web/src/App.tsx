import { useCallback, useEffect, useMemo, useState } from "react";
import {
  estimateDiscoveryCredits,
  estimateExtractionRun,
  type Event as ReviewEvent,
  type GeocodeCandidate,
  type MeResponse,
  type Prospect,
  type Run,
  type Settings,
  type ExportableStatus,
} from "@kripa/shared";
import { EXPORTABLE_STATUSES as EXPORTABLE_STATUS_LIST } from "@kripa/shared";
import { buildExportWorkbook, downloadWorkbook, exportFilename } from "./export";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; me: MeResponse["actor"]; settings: Settings }
  | { status: "error"; message: string };

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: string } };
    return body.error?.message ?? `Request failed (${response.status}).`;
  } catch {
    return `Request failed (${response.status}).`;
  }
}

function statusClass(status: string): string {
  if (status === "completed") return "bg-emerald-100 text-emerald-800";
  if (status === "failed") return "bg-red-100 text-red-800";
  if (status === "discovering") return "bg-sky-100 text-sky-800";
  if (status === "enriching") return "bg-indigo-100 text-indigo-800";
  if (status === "scoring") return "bg-violet-100 text-violet-800";
  if (status === "planned") return "bg-amber-100 text-amber-800";
  return "bg-slate-100 text-slate-600";
}

function prospectStatusClass(status: string): string {
  if (status === "qualified") return "bg-emerald-100 text-emerald-800";
  if (status === "rejected") return "bg-red-100 text-red-800";
  if (status === "below_floor") return "bg-amber-100 text-amber-800";
  if (status === "not_scored") return "bg-slate-200 text-slate-700";
  if (status === "scored") return "bg-sky-100 text-sky-800";
  return "bg-slate-100 text-slate-600";
}

function hasReviewableProspects(run: Run): boolean {
  const counts = run.counts;
  return (
    counts.scored > 0 ||
    counts.belowFloor > 0 ||
    counts.notScored > 0 ||
    counts.qualified > 0 ||
    counts.rejected > 0
  );
}

const REVIEW_FILTERS = [
  ["all", "All"],
  ["scored", "Scored"],
  ["below_floor", "Below floor"],
  ["not_scored", "Not scored"],
  ["qualified", "Qualified"],
  ["rejected", "Rejected"],
] as const;

const REVIEWABLE_STATUS_VALUES = [
  "scored",
  "below_floor",
  "not_scored",
  "qualified",
  "rejected",
] as const;

const EXPORTABLE_STATUSES = new Set(EXPORTABLE_STATUS_LIST);

const EMPTY_EDIT_DRAFT = { phone: "", email: "", website: "" };

interface ExplainComponent {
  points: number;
  max: number;
  observation: string;
  reason: string;
}

interface ExplainData {
  reason?: string;
  detail?: string;
  fit?: {
    serviceFit: ExplainComponent;
    size: ExplainComponent;
    tenure: ExplainComponent;
    geography: ExplainComponent;
    negativeFlags?: Array<{ id: string; mode: string; points: number; applied: boolean }>;
    total?: number;
  };
  contactability?: {
    reachableChannel: ExplainComponent;
    workingSite: ExplainComponent;
    contactPath: ExplainComponent;
    freshness: ExplainComponent;
    total?: number;
  };
  tags?: Array<{ id: string; points: number; present: boolean; verified: boolean; quote: string | null }>;
}

function componentLabel(key: string): string {
  return key.replace(/([A-Z])/g, " $1").replace(/^./, (value) => value.toUpperCase());
}

function ExplainPanel({ prospect }: { prospect: Prospect }) {
  const explain = prospect.scoreExplain as unknown as ExplainData;
  if (!explain.fit || !explain.contactability) {
    return (
      <p className="mt-2 text-xs text-slate-500">
        {explain.reason ?? "No score explanation."}
        {explain.detail ? ` ${explain.detail}` : ""}
      </p>
    );
  }

  const fitComponents = ["serviceFit", "size", "tenure", "geography"] as const;
  const contactComponents = ["reachableChannel", "workingSite", "contactPath", "freshness"] as const;
  const evidence = (explain.tags ?? []).filter((tag) => tag.present && tag.verified);

  return (
    <details className="mt-2 rounded border border-slate-200 bg-slate-50 p-2 text-xs">
      <summary className="cursor-pointer font-medium text-slate-700">Why this score</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div>
          <div className="mb-1 font-semibold text-slate-700">Fit</div>
          {fitComponents.map((key) => {
            const component = explain.fit?.[key];
            if (!component) return null;
            return (
              <p key={key} className="text-slate-600">
                <span className="font-medium text-slate-700">{componentLabel(key)}</span>{" "}
                {component.points}/{component.max} · {component.observation} · {component.reason}
              </p>
            );
          })}
        </div>
        <div>
          <div className="mb-1 font-semibold text-slate-700">Contactability</div>
          {contactComponents.map((key) => {
            const component = explain.contactability?.[key];
            if (!component) return null;
            return (
              <p key={key} className="text-slate-600">
                <span className="font-medium text-slate-700">{componentLabel(key)}</span>{" "}
                {component.points}/{component.max} · {component.observation} · {component.reason}
              </p>
            );
          })}
        </div>
      </div>
      {evidence.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 font-semibold text-slate-700">Verified evidence</div>
          <ul className="space-y-1">
            {evidence.map((tag) => (
              <li key={tag.id} className="text-slate-600">
                <span className="font-medium text-slate-700">{tag.id}</span> ({tag.points} pts):{" "}
                “{tag.quote}”
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  );
}

export function App() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [runs, setRuns] = useState<Run[]>([]);
  const [area, setArea] = useState("");
  const [countryCode, setCountryCode] = useState("in");
  const [candidates, setCandidates] = useState<GeocodeCandidate[]>([]);
  const [selectedPlaceId, setSelectedPlaceId] = useState("");
  const [segmentIds, setSegmentIds] = useState<string[]>([]);
  const [includeDelivered, setIncludeDelivered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const [prospectsByRun, setProspectsByRun] = useState<Record<string, Prospect[]>>({});
  const [prospectsLoading, setProspectsLoading] = useState<string | null>(null);
  const [reviewStatus, setReviewStatus] = useState<string>("all");
  const [reviewManual, setReviewManual] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState(EMPTY_EDIT_DRAFT);
  const [eventsByRun, setEventsByRun] = useState<Record<string, ReviewEvent[]>>({});
  const [historyProspectId, setHistoryProspectId] = useState<string | null>(null);

  const refreshRuns = useCallback(async () => {
    const response = await fetch("/api/runs");
    if (!response.ok) return;
    const body = (await response.json()) as { runs: Run[] };
    setRuns(body.runs);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const [meResponse, settingsResponse] = await Promise.all([
          fetch("/api/me"),
          fetch("/api/settings"),
          refreshRuns(),
        ]);

        if (meResponse.status === 401 || settingsResponse.status === 401) {
          throw new Error("Sign in through Cloudflare Access to continue.");
        }
        if (!meResponse.ok) throw new Error(`Session request failed (${meResponse.status}).`);
        if (!settingsResponse.ok) {
          throw new Error(`Settings request failed (${settingsResponse.status}).`);
        }

        const me = (await meResponse.json()) as MeResponse;
        const { settings } = (await settingsResponse.json()) as { settings: Settings };
        if (!cancelled) {
          setState({ status: "ready", me: me.actor, settings });
          setCountryCode(settings.discovery.defaultCountryCode ?? "in");
          setSegmentIds((current) =>
            current.length > 0
              ? current
              : settings.segments.filter((segment) => segment.enabled).map((segment) => segment.id),
          );
        }
      } catch (error) {
        if (!cancelled) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : "Could not load the app.",
          });
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [refreshRuns]);

  const hasActiveRun = runs.some(
    (run) =>
      run.status === "planned" ||
      run.status === "discovering" ||
      run.status === "enriching" ||
      run.status === "scoring",
  );

  useEffect(() => {
    if (!hasActiveRun) return;
    const timer = setInterval(() => void refreshRuns(), 3_000);
    return () => clearInterval(timer);
  }, [hasActiveRun, refreshRuns]);

  const enabledSegments = state.status === "ready" ? state.settings.segments.filter((s) => s.enabled) : [];
  const selectedSegments = enabledSegments.filter((segment) => segmentIds.includes(segment.id));
  const categories = [...new Set(selectedSegments.flatMap((segment) => segment.categories))];
  const estimate =
    state.status === "ready"
      ? estimateDiscoveryCredits(
          categories.length,
          state.settings.discovery.maxResultsPerCategory,
        )
      : null;

  const extractionEstimate =
    state.status === "ready"
      ? estimateExtractionRun({
          categories: categories.length,
          maxResultsPerCategory: state.settings.discovery.maxResultsPerCategory,
          runTokenBudget: state.settings.extraction.runTokenBudget,
          estimatedTokensPerProspect: state.settings.extraction.estimatedTokensPerProspect,
          minIntervalMs: state.settings.extraction.minIntervalMs,
        })
      : null;

  let expectedRaw: number | null = null;
  let expectedEnriched: number | null = null;
  let expectedScored: number | null = null;
  let expectedAboveFloor: number | null = null;
  let sRuns = "";
  let sCities = "";
  if (state.status === "ready") {
    const py = state.settings.planYields;
    expectedRaw = Math.ceil(100 * py.rawPerValid);
    expectedEnriched = Math.round(100 * py.enrichedPerValid);
    expectedScored = Math.round(expectedEnriched * py.scoredPerEnriched);
    expectedAboveFloor = Math.round(expectedScored * py.aboveFloorPerScored);
    sRuns = py.observedRuns === 1 ? "" : "s";
    sCities = py.observedCities === 1 ? "" : "s";
  }

  const selectedCandidate = candidates.find((candidate) => candidate.placeId === selectedPlaceId);

  const geocode = async () => {
    setMessage(null);
    setBusy(true);
    try {
      const response = await fetch("/api/geocode", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ area, countryCode: countryCode || undefined }),
      });
      if (!response.ok) throw new Error(await readError(response));
      const body = (await response.json()) as {
        candidates: GeocodeCandidate[];
        creditsUsed: number;
      };
      setCandidates(body.candidates);
      setSelectedPlaceId(body.candidates[0]?.placeId ?? "");
      if (body.candidates.length === 0) setMessage("No matching area found. Try a wider name.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Geocoding failed.");
    } finally {
      setBusy(false);
    }
  };

  const createPlan = async () => {
    if (!selectedCandidate) return;
    setMessage(null);
    setBusy(true);
    try {
      const response = await fetch("/api/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          areaText: area,
          resolvedPlaceId: selectedCandidate.placeId,
          resolvedLabel: selectedCandidate.label,
          segmentIds,
          includePreviouslyDelivered: includeDelivered,
        }),
      });
      if (!response.ok) throw new Error(await readError(response));
      await refreshRuns();
      setMessage("Run planned. Start it when you are ready to spend Geoapify credits.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not create the run.");
    } finally {
      setBusy(false);
    }
  };

  const fetchProspects = useCallback(
    async (runId: string, status: string, manual: boolean) => {
      setProspectsLoading(runId);
      try {
        const params = new URLSearchParams();
        params.set(
          "status",
          status === "all" ? REVIEWABLE_STATUS_VALUES.join(",") : status,
        );
        if (manual) params.set("manual", "1");
        const suffix = params.toString();
        const response = await fetch(
          `/api/runs/${runId}/prospects${suffix ? `?${suffix}` : ""}`,
        );
        if (!response.ok) throw new Error(await readError(response));
        const body = (await response.json()) as { prospects: Prospect[] };
        setProspectsByRun((current) => ({ ...current, [runId]: body.prospects }));
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not load prospects.");
      } finally {
        setProspectsLoading(null);
      }
    },
    [],
  );

  useEffect(() => {
    if (!openRunId) return;
    void fetchProspects(openRunId, reviewStatus, reviewManual);
  }, [openRunId, reviewStatus, reviewManual, fetchProspects]);

  const toggleProspects = (runId: string) => {
    if (openRunId === runId) {
      setOpenRunId(null);
      setHistoryProspectId(null);
      return;
    }
    setOpenRunId(runId);
    setEditingId(null);
    setHistoryProspectId(null);
  };

  const loadEvents = useCallback(async (runId: string) => {
    try {
      const response = await fetch(`/api/runs/${runId}/events`);
      if (!response.ok) throw new Error(await readError(response));
      const body = (await response.json()) as { events: ReviewEvent[] };
      setEventsByRun((current) => ({ ...current, [runId]: body.events }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not load history.");
    }
  }, []);

  const invalidateEvents = (runId: string) => {
    setEventsByRun((current) => {
      const next = { ...current };
      delete next[runId];
      return next;
    });
    if (historyProspectId) void loadEvents(runId);
  };

  const startEdit = (prospect: Prospect) => {
    setEditingId(prospect.id);
    setEditDraft({
      phone: prospect.phone ?? "",
      email: prospect.email ?? "",
      website: prospect.website ?? "",
    });
  };

  const saveContact = async (runId: string, prospect: Prospect) => {
    setMessage(null);
    try {
      const response = await fetch(`/api/runs/${runId}/prospects/${prospect.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          phone: editDraft.phone.trim() || null,
          email: editDraft.email.trim() || null,
          website: editDraft.website.trim() || null,
          needsManualContactResearch: prospect.needsManualContactResearch,
        }),
      });
      if (!response.ok) throw new Error(await readError(response));
      setEditingId(null);
      invalidateEvents(runId);
      await fetchProspects(runId, reviewStatus, reviewManual);
      await refreshRuns();
      setMessage("Contact details updated.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update contact details.");
    }
  };

  const toggleManualResearch = async (runId: string, prospect: Prospect) => {
    setMessage(null);
    try {
      const response = await fetch(`/api/runs/${runId}/prospects/${prospect.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          needsManualContactResearch: !prospect.needsManualContactResearch,
        }),
      });
      if (!response.ok) throw new Error(await readError(response));
      invalidateEvents(runId);
      await fetchProspects(runId, reviewStatus, reviewManual);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update the research flag.");
    }
  };

  const reviewProspect = async (
    runId: string,
    prospect: Prospect,
    action: "approve" | "reject" | "reset",
  ) => {
    setMessage(null);
    try {
      const response = await fetch(
        `/api/runs/${runId}/prospects/${prospect.id}/${action}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        },
      );
      if (!response.ok) throw new Error(await readError(response));
      invalidateEvents(runId);
      await fetchProspects(runId, reviewStatus, reviewManual);
      await refreshRuns();
      setMessage(
        action === "approve"
          ? "Prospect qualified."
          : action === "reject"
            ? "Prospect rejected."
            : "Prospect returned to review.",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update the prospect.");
    }
  };

  const toggleHistory = async (runId: string, prospectId: string) => {
    if (historyProspectId === prospectId) {
      setHistoryProspectId(null);
      return;
    }
    setHistoryProspectId(prospectId);
    if (eventsByRun[runId]) return;
    await loadEvents(runId);
  };

  const startRun = async (runId: string) => {
    setMessage(null);
    setBusy(true);
    try {
      const response = await fetch(`/api/runs/${runId}/start`, { method: "POST" });
      if (!response.ok) throw new Error(await readError(response));
      await refreshRuns();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not start the run.");
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (runId: string) => {
    if (state.status !== "ready") return;
    const settings = state.settings;
    if (!settings.exports.enabled) return;
    const run = runs.find((r) => r.id === runId);
    if (!run) return;
    setBusy(true);
    try {
      const exportResponse = await fetch(`/api/runs/${runId}/export`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!exportResponse.ok) {
        const body = await exportResponse.json().catch(() => ({}));
        const message =
          body.error?.message ??
          (exportResponse.status === 403
            ? "Exports are disabled pending Kripa sign-off."
            : "Export could not be recorded.");
        throw new Error(message);
      }
      const exportResult = (await exportResponse.json()) as {
        rowCount: number;
        filename: string;
        exportedCompanyKeys: string[];
      };
      const keys = new Set(exportResult.exportedCompanyKeys);
      const response = await fetch(`/api/runs/${runId}/prospects`);
      if (!response.ok) throw new Error(await readError(response));
      const body = (await response.json()) as { prospects: Prospect[] };
      const prospects = body.prospects.filter(
        (prospect) =>
          EXPORTABLE_STATUSES.has(prospect.status as ExportableStatus) &&
            keys.has(prospect.companyKey),
      );
      if (prospects.length === 0) {
        setMessage(
          "No exportable prospects for this run (unscored, rejected, delivered, or suppressed prospects are excluded).",
        );
        return;
      }
      const workbook = buildExportWorkbook(prospects, run, settings);
      downloadWorkbook(workbook, exportResult.filename ?? exportFilename(run));
      setMessage(`Exported ${prospects.length} prospect(s).`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Export failed.");
    } finally {
      setBusy(false);
    }
  };

  const toggleSegment = (id: string) => {
    setSegmentIds((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  };

  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Kripa Leads</h1>
            <p className="text-sm text-slate-500">Discovery and qualification console</p>
          </div>
          {state.status === "ready" && (
            <div className="text-right text-sm">
              <div className="font-medium text-slate-700">{state.me.email}</div>
              <div className="text-xs uppercase tracking-wide text-slate-400">
                {state.me.mode === "dev" ? "local dev session" : "Cloudflare Access"}
              </div>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 px-6 py-8">
        {state.status === "loading" && (
          <p className="text-sm text-slate-500">Loading configuration...</p>
        )}

        {state.status === "error" && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            {state.message}
          </div>
        )}

        {state.status === "ready" && (
          <>
            {state.settings.provisional && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-4">
                <div className="text-sm font-semibold text-amber-900">
                  Provisional configuration
                </div>
                <p className="mt-1 text-sm text-amber-800">
                  {state.settings.provisionalReason ??
                    "Weights, floor, and retention are pending Kripa's approval."}
                </p>
              </div>
            )}

            {message && (
              <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-700">
                {message}
              </div>
            )}

            {state.settings.approved && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
                Configuration approved.
              </div>
            )}

            <section className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <div className="text-xs uppercase tracking-wide text-slate-400">
                  Config version
                </div>
                <div className="mt-1 text-2xl font-semibold">
                  {state.settings.configVersion}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <div className="text-xs uppercase tracking-wide text-slate-400">
                  Enabled segments
                </div>
                <div className="mt-1 text-2xl font-semibold">{enabledSegments.length}</div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-4">
                <div className="text-xs uppercase tracking-wide text-slate-400">Daily budget</div>
                <div className="mt-1 text-2xl font-semibold">
                  {state.settings.discovery.dailyCreditBudget}
                </div>
              </div>
            </section>

            <section className="rounded-lg border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-4 py-3">
                <h2 className="text-sm font-semibold text-slate-700">Plan a run</h2>
              </div>
              <div className="space-y-4 p-4">
                <div className="flex flex-wrap items-end gap-2">
                  <label className="min-w-64 flex-1 text-sm">
                    <span className="mb-1 block font-medium text-slate-700">Area</span>
                    <input
                      value={area}
                      onChange={(event) => setArea(event.target.value)}
                      placeholder="Chennai"
                      className="w-full rounded border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-500"
                    />
                  </label>
                  <label className="w-28 text-sm">
                    <span className="mb-1 block font-medium text-slate-700">Country</span>
                    <input
                      value={countryCode}
                      onChange={(event) => setCountryCode(event.target.value.toLowerCase())}
                      maxLength={2}
                      className="w-full rounded border border-slate-300 px-3 py-2 text-sm uppercase outline-none focus:border-slate-500"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => void geocode()}
                    disabled={busy || area.trim().length < 2}
                    className="rounded bg-slate-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-40"
                  >
                    Find area
                  </button>
                </div>

                {candidates.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs uppercase tracking-wide text-slate-400">
                      Resolved candidates
                    </div>
                    {candidates.map((candidate) => (
                      <label
                        key={candidate.placeId}
                        className="flex cursor-pointer items-start gap-2 rounded border border-slate-200 p-2 text-sm"
                      >
                        <input
                          type="radio"
                          name="place"
                          checked={selectedPlaceId === candidate.placeId}
                          onChange={() => setSelectedPlaceId(candidate.placeId)}
                          className="mt-1"
                        />
                        <span>
                          <span className="font-medium">{candidate.label}</span>
                          <span className="ml-2 text-xs text-slate-500">
                            {candidate.resultType ?? "place"}
                            {candidate.confidence !== null
                              ? ` · ${Math.round(candidate.confidence * 100)}%`
                              : ""}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                )}

                <div>
                  <div className="mb-1 text-xs uppercase tracking-wide text-slate-400">
                    Segments
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {enabledSegments.map((segment) => (
                      <label key={segment.id} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={segmentIds.includes(segment.id)}
                          onChange={() => toggleSegment(segment.id)}
                        />
                        {segment.label}
                      </label>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={includeDelivered}
                    onChange={(event) => setIncludeDelivered(event.target.checked)}
                  />
                  Include companies already delivered
                </label>

                {estimate && extractionEstimate && (
                  <p className="text-sm text-slate-600">
                    Up to <span className="font-semibold">{estimate.total}</span> credits for{" "}
                    {categories.length} categories, {state.settings.discovery.maxResultsPerCategory}{" "}
                    results each. Model calls are capped at ~{extractionEstimate.tokens.toLocaleString()}{" "}
                    tokens (~{extractionEstimate.calls} calls, ~{extractionEstimate.minutes} min at a{" "}
                    {Math.max(1, state.settings.extraction.minIntervalMs / 1000)}s interval), plus enrichment.{" "}
                    The run aborts before exceeding the daily budget.
                  </p>
                )}

                {expectedRaw != null && (
                  <p className="text-sm text-slate-600">
                    At observed yields ({state.settings.planYields.observedRuns} run{sRuns} /{" "}
                    {state.settings.planYields.observedCities} city{sCities}), a target of 100 valid
                    prospects needs ~{expectedRaw} raw and yields ~{expectedEnriched} enriched, ~
                    {expectedScored} scored, ~{expectedAboveFloor} above floor.
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => void createPlan()}
                  disabled={busy || !selectedCandidate || segmentIds.length === 0}
                  className="rounded bg-emerald-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-40"
                >
                  Create plan
                </button>
              </div>
            </section>

            <section className="rounded-lg border border-slate-200 bg-white">
              <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                <h2 className="text-sm font-semibold text-slate-700">Runs</h2>
                <button
                  type="button"
                  onClick={() => void refreshRuns()}
                  className="text-xs font-medium text-slate-500 hover:text-slate-800"
                >
                  Refresh
                </button>
              </div>
              {runs.length === 0 ? (
                <p className="px-4 py-6 text-sm text-slate-500">
                  No runs yet. Resolve an area, choose segments, and create a plan.
                </p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {runs.map((run) => (
                    <li key={run.id} className="px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-medium">{run.areaText}</div>
                          <div className="text-xs text-slate-500">
                            {run.resolvedLabel ?? "unresolved"} ·{" "}
                            {new Date(run.createdAt).toLocaleString()}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(run.status)}`}
                          >
                            {run.status}
                          </span>
                          {run.status === "planned" && (
                            <button
                              type="button"
                              onClick={() => void startRun(run.id)}
                              disabled={busy}
                              className="rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40"
                            >
                              Start
                            </button>
                          )}
                          {run.status !== "planned" && hasReviewableProspects(run) && (
                              <button
                                type="button"
                                onClick={() => void handleExport(run.id)}
                                disabled={busy || !state.settings.exports.enabled}
                                className="rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40"
                                title={
                                  !state.settings.exports.enabled
                                    ? "Exports disabled pending Kripa sign-off"
                                    : undefined
                                }
                              >
                                Export to Excel
                              </button>
                            )}
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                        <span>raw {run.counts.raw}</span>
                        <span>valid {run.counts.valid}</span>
                        <span>enriched {run.counts.enriched}</span>
                        <span>pages {run.counts.pagesFetched}</span>
                        <span>scored {run.counts.scored}</span>
                        {run.counts.belowFloor > 0 && (
                          <span>below floor {run.counts.belowFloor}</span>
                        )}
                        {run.counts.notScored > 0 && (
                          <span>not scored {run.counts.notScored}</span>
                        )}
                        {run.counts.qualified > 0 && (
                          <span className="text-emerald-700">
                            qualified {run.counts.qualified}
                          </span>
                        )}
                        {run.counts.rejected > 0 && (
                          <span className="text-red-600">rejected {run.counts.rejected}</span>
                        )}
                        {run.counts.enrichmentFailures > 0 && (
                          <span className="text-red-600">
                            site failures {run.counts.enrichmentFailures}
                          </span>
                        )}
                        {run.counts.skippedNoWebsite > 0 && (
                          <span>no website {run.counts.skippedNoWebsite}</span>
                        )}
                        {run.counts.extractionFailures > 0 && (
                          <span className="text-red-600">
                            extraction failures {run.counts.extractionFailures}
                          </span>
                        )}
                        {run.counts.quoteFailures > 0 && (
                          <span className="text-amber-700">
                            quote failures {run.counts.quoteFailures}/{run.counts.quoteChecks}
                          </span>
                        )}
                        <span>tokens {run.counts.tokensUsed}</span>
                        <span>delivered dropped {run.counts.droppedDelivered}</span>
                        <span>credits {run.counts.creditsUsed}</span>
                        <span>segments {run.segmentIds.join(", ")}</span>
                      </div>
                      {hasReviewableProspects(run) && (
                        <button
                          type="button"
                          onClick={() => void toggleProspects(run.id)}
                          className="mt-2 rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          {openRunId === run.id ? "Hide review" : "Review prospects"}
                        </button>
                      )}
                      {openRunId === run.id && (
                        <div className="mt-3 space-y-3">
                          <div className="flex flex-wrap items-center gap-2">
                            {REVIEW_FILTERS.map(([value, label]) => (
                              <button
                                key={value}
                                type="button"
                                onClick={() => setReviewStatus(value)}
                                className={
                                  reviewStatus === value
                                    ? "rounded-full bg-slate-900 px-2.5 py-1 text-xs font-medium text-white"
                                    : "rounded-full border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                }
                              >
                                {label}
                              </button>
                            ))}
                            <label className="ml-auto flex items-center gap-2 text-xs text-slate-600">
                              <input
                                type="checkbox"
                                checked={reviewManual}
                                onChange={(event) => setReviewManual(event.target.checked)}
                              />
                              Needs manual research
                            </label>
                          </div>

                          {prospectsLoading === run.id && (
                            <p className="text-xs text-slate-500">Loading prospects...</p>
                          )}
                          {prospectsByRun[run.id]?.length === 0 && (
                            <p className="text-xs text-slate-500">
                              No prospects match this filter.
                            </p>
                          )}

                          {prospectsByRun[run.id]?.map((prospect) => {
                            const editing = editingId === prospect.id;
                            const events = (eventsByRun[run.id] ?? []).filter(
                              (event) => event.prospectId === prospect.id,
                            );
                            return (
                              <div
                                key={prospect.id}
                                className="rounded border border-slate-200 p-3"
                              >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div>
                                    <div className="text-sm font-medium">{prospect.name}</div>
                                    <div className="text-xs text-slate-500">
                                      {prospect.website ? (
                                        <a
                                          href={prospect.website}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="underline"
                                        >
                                          {prospect.website}
                                        </a>
                                      ) : (
                                        "no website"
                                      )}
                                      {prospect.city ? ` · ${prospect.city}` : ""}
                                    </div>
                                    <div className="mt-1 text-xs text-slate-500">
                                      {prospect.phone ? `phone ${prospect.phone}` : "no phone"} ·{" "}
                                      {prospect.email ? `email ${prospect.email}` : "no email"}
                                    </div>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1 text-xs">
                                    <span
                                      className={`rounded-full px-2 py-0.5 font-medium ${prospectStatusClass(prospect.status)}`}
                                    >
                                      {prospect.status}
                                    </span>
                                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-medium text-emerald-800">
                                      fit {prospect.fitScore ?? "—"} {prospect.fitBand ?? ""}
                                    </span>
                                    <span className="rounded-full bg-sky-100 px-2 py-0.5 font-medium text-sky-800">
                                      contact {prospect.contactabilityScore ?? "—"}{" "}
                                      {prospect.contactabilityBand ?? ""}
                                    </span>
                                    {prospect.needsManualContactResearch && (
                                      <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-800">
                                        manual research
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                                  <button
                                    type="button"
                                    onClick={() => startEdit(prospect)}
                                    className="rounded border border-slate-300 px-2 py-1 font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    Edit contact
                                  </button>
                                  {prospect.status !== "qualified" && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void reviewProspect(run.id, prospect, "approve")
                                      }
                                      className="rounded bg-emerald-700 px-2 py-1 font-medium text-white hover:bg-emerald-800"
                                    >
                                      Approve
                                    </button>
                                  )}
                                  {prospect.status !== "rejected" && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void reviewProspect(run.id, prospect, "reject")
                                      }
                                      className="rounded bg-red-700 px-2 py-1 font-medium text-white hover:bg-red-800"
                                    >
                                      Reject
                                    </button>
                                  )}
                                  {(prospect.status === "qualified" ||
                                    prospect.status === "rejected") && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void reviewProspect(run.id, prospect, "reset")
                                      }
                                      className="rounded border border-slate-300 px-2 py-1 font-medium text-slate-700 hover:bg-slate-50"
                                    >
                                      Reset
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => void toggleManualResearch(run.id, prospect)}
                                    className="rounded border border-slate-300 px-2 py-1 font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    {prospect.needsManualContactResearch
                                      ? "Clear research flag"
                                      : "Flag research"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void toggleHistory(run.id, prospect.id)}
                                    className="rounded border border-slate-300 px-2 py-1 font-medium text-slate-700 hover:bg-slate-50"
                                  >
                                    {historyProspectId === prospect.id
                                      ? "Hide history"
                                      : "History"}
                                  </button>
                                </div>

                                {editing && (
                                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                                    <label className="text-xs">
                                      <span className="mb-1 block font-medium text-slate-700">
                                        Phone
                                      </span>
                                      <input
                                        value={editDraft.phone}
                                        onChange={(event) =>
                                          setEditDraft((current) => ({
                                            ...current,
                                            phone: event.target.value,
                                          }))
                                        }
                                        className="w-full rounded border border-slate-300 px-2 py-1 text-sm outline-none focus:border-slate-500"
                                      />
                                    </label>
                                    <label className="text-xs">
                                      <span className="mb-1 block font-medium text-slate-700">
                                        Email
                                      </span>
                                      <input
                                        value={editDraft.email}
                                        onChange={(event) =>
                                          setEditDraft((current) => ({
                                            ...current,
                                            email: event.target.value,
                                          }))
                                        }
                                        className="w-full rounded border border-slate-300 px-2 py-1 text-sm outline-none focus:border-slate-500"
                                      />
                                    </label>
                                    <label className="text-xs">
                                      <span className="mb-1 block font-medium text-slate-700">
                                        Website
                                      </span>
                                      <input
                                        value={editDraft.website}
                                        onChange={(event) =>
                                          setEditDraft((current) => ({
                                            ...current,
                                            website: event.target.value,
                                          }))
                                        }
                                        className="w-full rounded border border-slate-300 px-2 py-1 text-sm outline-none focus:border-slate-500"
                                      />
                                    </label>
                                    <div className="flex gap-2 sm:col-span-3">
                                      <button
                                        type="button"
                                        onClick={() => void saveContact(run.id, prospect)}
                                        className="rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white"
                                      >
                                        Save contact
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingId(null)}
                                        className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </div>
                                )}

                                <ExplainPanel prospect={prospect} />

                                {historyProspectId === prospect.id && (
                                  <div className="mt-2 rounded border border-slate-200 bg-white p-2 text-xs">
                                    <div className="mb-1 font-semibold text-slate-700">
                                      History
                                    </div>
                                    {events.length === 0 ? (
                                      <p className="text-slate-500">No events recorded.</p>
                                    ) : (
                                      <ul className="space-y-1">
                                        {events.map((event) => (
                                          <li key={event.id} className="text-slate-600">
                                            <span className="font-medium text-slate-700">
                                              {event.eventType}
                                            </span>{" "}
                                            {new Date(event.createdAt).toLocaleString()}
                                            {event.actorEmail ? ` · ${event.actorEmail}` : ""}
                                          </li>
                                        ))}
                                      </ul>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-lg border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-4 py-3">
                <h2 className="text-sm font-semibold text-slate-700">Segments</h2>
              </div>
              <ul className="divide-y divide-slate-100">
                {state.settings.segments.map((segment) => (
                  <li key={segment.id} className="flex items-start justify-between gap-4 px-4 py-3">
                    <div>
                      <div className="text-sm font-medium">{segment.label}</div>
                      <div className="text-xs text-slate-500">{segment.buyer}</div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {segment.categories.map((category) => (
                          <span
                            key={category}
                            className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600"
                          >
                            {category}
                          </span>
                        ))}
                      </div>
                    </div>
                    <span
                      className={
                        segment.enabled
                          ? "rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800"
                          : "rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500"
                      }
                    >
                      {segment.enabled ? "enabled" : "disabled"}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
