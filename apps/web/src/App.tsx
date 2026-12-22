import { useCallback, useEffect, useMemo, useState } from "react";
import {
  boundaryFromGeocodeCandidate,
  estimateDiscoveryCredits,
  estimateExtractionRun,
  prioritizeDiscoveryCategories,
  type Event as ReviewEvent,
  type GeocodeCandidate,
  type MeResponse,
  type Prospect,
  type Run,
  type Settings,
  type ExportableStatus,
  type ProspectNarrative,
  type ScoreExplanation,
  buildProspectNarrative,
  type Verdict,
} from "@kripa/shared";
import { EXPORTABLE_STATUSES as EXPORTABLE_STATUS_LIST } from "@kripa/shared";
import { buildExportWorkbook, buildProspectsRows, downloadWorkbook, exportFilename } from "./export";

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
  if (status === "completed") return "chip chip-ok";
  if (status === "failed") return "chip chip-urgent";
  if (status === "discovering") return "chip chip-brand";
  if (status === "enriching") return "chip chip-brand";
  if (status === "scoring") return "chip chip-brand";
  if (status === "planned") return "chip chip-warn";
  return "chip chip-neutral";
}

function prospectStatusClass(status: string): string {
  if (status === "qualified") return "chip chip-brand";
  if (status === "rejected") return "chip chip-urgent";
  if (status === "below_floor") return "chip chip-warn";
  if (status === "not_scored") return "chip chip-neutral";
  if (status === "scored") return "chip chip-brand";
  return "chip chip-neutral";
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

function verdictColor(verdict: Verdict): string {
  switch (verdict) {
    case "reach_out":
      return "chip chip-ok";
    case "review":
      return "chip chip-warn";
    case "skip":
      return "chip chip-urgent";
    case "cannot_assess":
      return "chip chip-neutral";
  }
}

function verdictLabel(verdict: Verdict): string {
  switch (verdict) {
    case "reach_out":
      return "Reach out";
    case "review":
      return "Review";
    case "skip":
      return "Skip";
    case "cannot_assess":
      return "Cannot assess";
  }
}

function scoringEmailOf(prospect: Prospect): string | null {
  const explain = prospect.scoreExplain as {
    contactability?: {
      reachableChannel?: {
        parts?: { email?: string | null };
      };
    };
  } | null;
  return explain?.contactability?.reachableChannel?.parts?.email ?? prospect.email ?? null;
}

function notScoredBreakdown(run: Run): Array<{ reason: string; count: number; label: string }> {
  if (!run.counts || run.counts.notScored === 0) return [];
  const reasonCounts: Record<string, number> = {};
  if (run.counts.extractionFailures > 0) reasonCounts.extraction_failed = run.counts.extractionFailures;
  if (run.counts.skippedNoWebsite > 0) reasonCounts.no_website = run.counts.skippedNoWebsite;
  if (run.counts.enrichmentFailures > 0) reasonCounts.unreadable_website = run.counts.enrichmentFailures;
  const other = (run.counts.notScored ?? 0) - (reasonCounts.extraction_failed ?? 0) - (reasonCounts.no_website ?? 0) - (reasonCounts.unreadable_website ?? 0);
  if (other > 0) reasonCounts.other = other;
  const reasonLabels: Record<string, string> = {
    extraction_failed: "AI reading failed (retryable)",
    no_website: "No website listed",
    unreadable_website: "Website unreadable",
    other: "Other / insufficient text",
  };
  return Object.entries(reasonCounts).map(([reason, count]) => ({
    reason,
    count,
    label: reasonLabels[reason] ?? reason,
  }));
}

function ExplainPanel({ prospect, settings }: { prospect: Prospect; settings: Settings }) {
  const segment = settings.segments.find((s) => s.id === prospect.segmentId);
  if (!segment) {
    return <p className="mt-2 text-xs text-[color:var(--text-dim)]">No segment configuration found.</p>;
  }

  const narrative = buildProspectNarrative(
    {
      fitScore: prospect.fitScore,
      fitBand: prospect.fitBand,
      contactabilityScore: prospect.contactabilityScore,
      contactabilityBand: prospect.contactabilityBand,
      status: (prospect.status === "scored" || prospect.status === "below_floor" || prospect.status === "not_scored"
        ? prospect.status
        : "not_scored"),
      needsManualContactResearch: prospect.needsManualContactResearch,
      scoreExplain: prospect.scoreExplain as unknown as ScoreExplanation,
      confidence: null,
    },
    segment,
    settings.scoring,
    settings.narrative,
    prospect.scoreExplain as unknown as ScoreExplanation,
  );

  const verdictChip = (
    <span className={verdictColor(narrative.verdict)}>
      {verdictLabel(narrative.verdict)}
    </span>
  );

  return (
    <details className="mt-2 rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3 text-xs">
      <summary className="cursor-pointer font-medium text-[color:var(--text)] flex items-center gap-2">
        Why this score
        {verdictChip}
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-[color:var(--text)]">{narrative.summary}</p>

        {narrative.whyReachOut.length > 0 && (
          <div>
            <div className="mb-1 font-semibold text-[color:var(--text)]">Why reach out</div>
            <ul className="space-y-1">
              {narrative.whyReachOut.map((item, idx) => (
                <li key={idx} className="text-[color:var(--text-dim)]">
                  <span className="font-medium text-[color:var(--text)]">{item.label}</span>: {item.benefit}
                  {item.quote && (
                    <span className="ml-2 text-[color:var(--text-dim)]">
                      — “{item.quote}”{item.sourceUrl && ` (source: ${item.sourceUrl})`}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface)] p-2">
            <div className="mb-1 font-semibold text-[color:var(--text)]">{narrative.fit.label} — {narrative.fit.scoreText}</div>
            {narrative.fit.components.map((comp) => (
              <p key={comp.label} className="text-[color:var(--text-dim)]">
                <span className="font-medium text-[color:var(--text)]">{comp.label}</span>: {comp.finding}
                <span className="ml-2 text-[color:var(--text-dim)]">({comp.meaning})</span>
              </p>
            ))}
          </div>

          <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface)] p-2">
            <div className="mb-1 font-semibold text-[color:var(--text)]">{narrative.contact.label} — {narrative.contact.scoreText}</div>
            {narrative.contact.components.map((comp) => (
              <p key={comp.label} className="text-[color:var(--text-dim)]">
                <span className="font-medium text-[color:var(--text)]">{comp.label}</span>: {comp.finding}
                <span className="ml-2 text-[color:var(--text-dim)]">({comp.meaning})</span>
              </p>
            ))}
          </div>
        </div>

        {narrative.watchOuts.length > 0 && (
          <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface)] p-2 text-[color:var(--urgent)]">
            <div className="mb-1 font-semibold text-[color:var(--text)]">Watch out for</div>
            <ul className="space-y-1">
              {narrative.watchOuts.map((item, idx) => (
                <li key={idx} className="text-xs">• {item}</li>
              ))}
            </ul>
          </div>
        )}

        {narrative.notVerified.length > 0 && (
          <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface)] p-2 text-[color:var(--text-dim)]">
            <div className="mb-1 font-semibold text-[color:var(--text)]">What we couldn't verify</div>
            <ul className="space-y-1">
              {narrative.notVerified.map((item, idx) => (
                <li key={idx} className="text-xs">• {item}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-2">
          <div className="font-semibold text-[color:var(--text)]">Next step</div>
          <p className="text-[color:var(--text-dim)]">{narrative.nextStep}</p>
        </div>
      </div>
    </details>
  );
}

export function App() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [runs, setRuns] = useState<Run[]>([]);
  const [area, setArea] = useState("");
  const [countryCode, setCountryCode] = useState("in");
  const [geocodeCredits, setGeocodeCredits] = useState(0);
  const [candidates, setCandidates] = useState<GeocodeCandidate[]>([]);
  const [selectedPlaceId, setSelectedPlaceId] = useState("");
  const [segmentIds, setSegmentIds] = useState<string[]>([]);
  const [includeDelivered, setIncludeDelivered] = useState(false);
  const [runMode, setRunMode] = useState<"demo" | "full">("demo");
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
  const [preview, setPreview] = useState<{
    run: Run;
    rows: ReturnType<typeof buildProspectsRows>;
  } | null>(null);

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
  const demo = state.status === "ready" ? state.settings.demo : undefined;
  const demoActive = Boolean(demo?.enabled && runMode === "demo");
  const selectedSegments = enabledSegments.filter((segment) => segmentIds.includes(segment.id));
  const categories = demoActive
    ? prioritizeDiscoveryCategories(selectedSegments, demo!.maxCategories)
    : [...new Set(selectedSegments.flatMap((segment) => segment.categories))];
  const perCategoryResults = demoActive
    ? demo!.maxPlaceDetails
    : state.status === "ready"
      ? state.settings.discovery.maxResultsPerCategory
      : 0;
  const selectedCandidate = candidates.find((candidate) => candidate.placeId === selectedPlaceId);
  const selectedBoundary = selectedCandidate ? boundaryFromGeocodeCandidate(selectedCandidate) : null;
  const boundaryReserve = state.status === "ready" && selectedBoundary?.kind !== "polygon" ? state.settings.discovery.boundaryCreditReserve : 0;
  const estimate =
    state.status === "ready"
      ? estimateDiscoveryCredits(categories.length, perCategoryResults, boundaryReserve)
      : null;

  const extractionEstimate =
    state.status === "ready"
      ? estimateExtractionRun({
          categories: categories.length,
          maxResultsPerCategory: perCategoryResults,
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
      setGeocodeCredits(typeof body.creditsUsed === "number" ? body.creditsUsed : 0);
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
          mode: runMode,
          boundary: boundaryFromGeocodeCandidate(selectedCandidate),
          geocodeCredits,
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

  const handlePreview = async (runId: string) => {
    if (state.status !== "ready") return;
    const run = runs.find((r) => r.id === runId);
    if (!run) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/runs/${runId}/prospects`);
      if (!response.ok) throw new Error(await readError(response));
      const body = (await response.json()) as { prospects: Prospect[] };
      const exportable = body.prospects.filter((prospect) =>
        EXPORTABLE_STATUSES.has(prospect.status as ExportableStatus),
      );
      if (exportable.length === 0) {
        setMessage(
          "No exportable prospects to preview (unscored, below-floor, and rejected prospects are excluded).",
        );
        return;
      }
      setPreview({ run, rows: buildProspectsRows(exportable, state.settings) });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Preview failed.");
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
      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-[color:var(--brand-dark)]/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Export preview"
        >
          <div className="my-8 w-full max-w-6xl rounded-m border border-[color:var(--rule)] bg-[var(--surface)] shadow-lg">
            <div className="flex items-center justify-between gap-3 border-b border-[color:var(--rule)] px-4 py-3">
              <div>
                <div className="font-semibold text-[color:var(--text)]">Export preview</div>
                <div className="text-xs text-[color:var(--text-dim)]">
                  {preview.run.areaText} · {preview.rows.length} prospect(s) · preview only
                </div>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPreview(null)}>
                Close
              </button>
            </div>
            <div className="max-h-[70vh] overflow-auto">
              <table className="w-full border-collapse text-sm">
                <thead className="sticky top-0 bg-[var(--surface-2)] text-left text-xs text-[color:var(--text-dim)]">
                  <tr>
                    <th className="px-3 py-2">Rank</th>
                    <th className="px-3 py-2">Name</th>
                    <th className="px-3 py-2">Fit</th>
                    <th className="px-3 py-2">Contact</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Why reach out</th>
                    <th className="px-3 py-2">Evidence</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr key={row.rank} className="border-t border-[color:var(--rule)] align-top">
                      <td className="px-3 py-2 tabular-nums">{row.rank}</td>
                      <td className="px-3 py-2">
                        <div className="font-medium text-[color:var(--text)]">{row.name}</div>
                        <div className="text-xs text-[color:var(--text-dim)]">
                          {row.city ?? row.address ?? ""}
                        </div>
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {row.fitScore ?? "—"}{" "}
                        <span className="text-xs text-[color:var(--text-dim)]">{row.fitBand ?? ""}</span>
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        {row.contactabilityScore ?? "—"}{" "}
                        <span className="text-xs text-[color:var(--text-dim)]">
                          {row.contactabilityBand ?? ""}
                        </span>
                      </td>
                      <td className="px-3 py-2">{row.status}</td>
                      <td className="max-w-xs px-3 py-2 text-[color:var(--text)]">{row.whyReachOut}</td>
                      <td className="max-w-sm px-3 py-2 text-xs text-[color:var(--text-dim)]">
                        {row.verifiedTags}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="border-t border-[color:var(--rule)] px-4 py-3 text-xs text-[color:var(--text-dim)]">
              Preview only. Nothing is marked delivered, exported, or written to the audit log.
            </div>
          </div>
        </div>
      )}
      <nav className="navbar">
        <div className="navbar-inner">
          <a href="/" className="navbar-brand">
            <span className="navbar-brand-mark">Kripa Leads</span>
            <span className="navbar-brand-desc">Discovery & qualification</span>
          </a>
          <div className="navbar-actions">
            {state.status === "ready" && (
              <>
                <div className="text-right text-sm hidden sm:block">
                  <div className="font-medium text-[color:var(--text)]">{state.me.email}</div>
                  <div className="text-xs uppercase tracking-wide text-[color:var(--text-dim)]">
                    {state.me.mode === "dev" ? "local dev session" : "Cloudflare Access"}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </nav>

      <main className="wrap space-y-6 py-8">
        {state.status === "loading" && (
          <div className="space-y-4">
            <div className="skeleton skeleton-title"></div>
            <div className="skeleton skeleton-text" style={{ width: "40%" }}></div>
            <div className="skeleton skeleton-text" style={{ width: "70%" }}></div>
            <div className="skeleton skeleton-text" style={{ width: "55%" }}></div>
          </div>
        )}

        {state.status === "error" && (
          <div className="msg msg-error">{state.message}</div>
        )}

        {state.status === "ready" && (
          <>
            {state.settings.provisional && (
              <div className="msg msg-warn">
                <div className="text-sm font-semibold">Provisional configuration</div>
                <p className="mt-1 text-sm">
                  {state.settings.provisionalReason ??
                    "Weights, floor, and retention are pending Kripa's approval."}
                </p>
              </div>
            )}

            {message && <div className="msg msg-info">{message}</div>}

            {state.settings.approved && (
              <div className="msg msg-ok">Configuration approved.</div>
            )}

            <section className="grid gap-4 sm:grid-cols-3">
              <div className="card p-4">
                <div className="text-xs uppercase tracking-wide text-[color:var(--text-dim)]">
                  Config version
                </div>
                <div className="mt-1 text-2xl font-semibold">
                  {state.settings.configVersion}
                </div>
              </div>
              <div className="card p-4">
                <div className="text-xs uppercase tracking-wide text-[color:var(--text-dim)]">
                  Enabled segments
                </div>
                <div className="mt-1 text-2xl font-semibold">{enabledSegments.length}</div>
              </div>
              <div className="card p-4">
                <div className="text-xs uppercase tracking-wide text-[color:var(--text-dim)]">Daily budget</div>
                <div className="mt-1 text-2xl font-semibold">
                  {state.settings.discovery.dailyCreditBudget}
                </div>
              </div>
            </section>

            <section className="card">
              <div className="border-b border-[color:var(--rule)] px-4 py-3">
                <h2 className="text-sm font-semibold text-[color:var(--text)]">Plan a run</h2>
              </div>
              <div className="space-y-4 p-4">
                <div className="flex flex-wrap items-end gap-2">
                  <label className="min-w-64 flex-1 text-sm">
                    <span className="mb-1 block font-medium text-[color:var(--text)]">Area</span>
                    <input
                      value={area}
                      onChange={(event) => setArea(event.target.value)}
                      placeholder="Chennai"
                      className="input"
                    />
                  </label>
                  <label className="w-28 text-sm">
                    <span className="mb-1 block font-medium text-[color:var(--text)]">Country</span>
                    <input
                      value={countryCode}
                      onChange={(event) => setCountryCode(event.target.value.toLowerCase())}
                      maxLength={2}
                      className="input uppercase"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => void geocode()}
                    disabled={busy || area.trim().length < 2}
                    className="btn btn-ghost"
                  >
                    Find area
                  </button>
                </div>

                {candidates.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs uppercase tracking-wide text-[color:var(--text-dim)]">
                      Resolved candidates
                    </div>
                    {candidates.map((candidate) => (
                      <label
                        key={candidate.placeId}
                        className="flex cursor-pointer items-start gap-2 rounded-s border border-[color:var(--rule)] p-2 text-sm"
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
                          <span className="ml-2 text-xs text-[color:var(--text-dim)]">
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
                  <div className="mb-1 text-xs uppercase tracking-wide text-[color:var(--text-dim)]">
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

                <label className="flex items-center gap-2 text-sm text-[color:var(--text)]">
                  <input
                    type="checkbox"
                    checked={includeDelivered}
                    onChange={(event) => setIncludeDelivered(event.target.checked)}
                  />
                  Include companies already delivered
                </label>

                <div className="mt-3 border border-[color:var(--rule)] rounded-s p-3">
                  <div className="text-xs uppercase tracking-wide text-[color:var(--text-dim)] mb-2">
                    Run mode
                  </div>
                  <div className="flex gap-2">
                    <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                      <input
                        type="radio"
                        name="runMode"
                        checked={runMode === "demo"}
                        onChange={() => setRunMode("demo")}
                        className="form-radio"
                      />
                      Demo (free tier)
                    </label>
                    <label
                      className={`flex items-center gap-2 text-sm cursor-pointer select-none ${state.settings.demo?.enabled ? "opacity-50 pointer-events-none" : ""}`}
                      title={
                        state.settings.demo?.enabled
                          ? "Full-tier runs require Workers Paid. Keep Demo for the free plan."
                          : undefined
                      }
                    >
                      <input
                        type="radio"
                        name="runMode"
                        checked={runMode === "full"}
                        onChange={() => setRunMode("full")}
                        disabled={state.settings.demo?.enabled}
                        className="form-radio"
                      />
                      Full (production)
                    </label>
                  </div>
                  <p className="text-[color:var(--text-dim)] text-xs mt-1">
                    Demo runs are capped to stay within the Workers Free subrequest limit.
                  </p>
                </div>

                {estimate && extractionEstimate && (
                  <p className="text-sm text-[color:var(--text-dim)]">
                    Up to <span className="font-semibold">{estimate.total}</span> credits for{" "}
                    {categories.length} categories,{" "}
                    {demoActive ? `${perCategoryResults} place details total` : `${perCategoryResults} results each`}. Model calls are capped at ~{extractionEstimate.tokens.toLocaleString()}{" "}
                    tokens (~{extractionEstimate.calls} calls, ~{extractionEstimate.minutes} min at a{" "}
                    {Math.max(1, state.settings.extraction.minIntervalMs / 1000)}s interval), plus enrichment.{" "}
                    The run aborts before exceeding the daily budget.
                  </p>
                )}

                {expectedRaw != null && (
                  <p className="text-sm text-[color:var(--text-dim)]">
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
                  className="btn btn-gold"
                >
                  Create plan
                </button>
              </div>
            </section>

            <section className="card">
              <div className="flex items-center justify-between border-b border-[color:var(--rule)] px-4 py-3">
                <h2 className="text-sm font-semibold text-[color:var(--text)]">Runs</h2>
                <button
                  type="button"
                  onClick={() => void refreshRuns()}
                  className="text-xs font-medium text-[color:var(--text-dim)] hover:text-[color:var(--text)]"
                >
                  Refresh
                </button>
              </div>
              {runs.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state-title">No runs yet</div>
                  <p className="empty-state-body">
                    Resolve an area, choose segments, and create a plan to start
                    discovering businesses.
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-[color:var(--rule)]">
                  {runs.map((run) => (
                    <li key={run.id} className="px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-medium">{run.areaText}</div>
                          <div className="text-xs text-[color:var(--text-dim)]">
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
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-medium border border-[color:var(--rule)] ${
                              run.mode === "demo"
                                ? "bg-[color:var(--surface-2)] text-[color:var(--text-dim)]"
                                : "bg-[color:var(--brand)] text-[color:var(--brand-ink)]"
                            }`}
                          >
                            {run.mode}
                          </span>
                          {run.status === "planned" && (
                            <button
                              type="button"
                              onClick={() => void startRun(run.id)}
                              disabled={busy}
                                className="btn btn-brand btn-sm"
                            >
                              Start
                            </button>
                          )}
                          {run.status !== "planned" && hasReviewableProspects(run) && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handlePreview(run.id)}
                                disabled={busy}
                                className="btn btn-ghost btn-sm"
                                title="Preview the export rows without recording a delivery"
                              >
                                Preview
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleExport(run.id)}
                                disabled={busy || !state.settings.exports.enabled}
                                className="btn btn-brand btn-sm"
                                title={
                                  !state.settings.exports.enabled
                                    ? "Exports disabled pending Kripa sign-off"
                                    : undefined
                                }
                              >
                                Export to Excel
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="mt-3 rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3 text-xs">
                        <div className="font-semibold text-[color:var(--text)] mb-2">What happened in this run</div>
                        <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-4 text-[color:var(--text-dim)]">
                          <span>raw <span className="font-medium text-[color:var(--text)]">{run.counts.raw}</span></span>
                          <span>valid <span className="font-medium text-[color:var(--text)]">{run.counts.valid}</span></span>
                          <span>enriched <span className="font-medium text-[color:var(--text)]">{run.counts.enriched}</span></span>
                          <span>pages <span className="font-medium text-[color:var(--text)]">{run.counts.pagesFetched}</span></span>
                          <span>scored <span className="font-medium text-[color:var(--text)]">{run.counts.scored}</span></span>
                          <span>below floor <span className="font-medium text-[color:var(--text)]">{run.counts.belowFloor}</span></span>
                          <span>not scored <span className="font-medium text-[color:var(--text)]">{run.counts.notScored}</span></span>
                          <span>qualified <span className="font-medium text-[color:var(--text)]">{run.counts.qualified}</span></span>
                          <span>rejected <span className="font-medium text-[color:var(--text)]">{run.counts.rejected}</span></span>
                          <span>site failures <span className="font-medium text-[color:var(--text)]">{run.counts.enrichmentFailures}</span></span>
                          <span>no website <span className="font-medium text-[color:var(--text)]">{run.counts.skippedNoWebsite}</span></span>
                          <span>extraction failures <span className="font-medium text-[color:var(--text)]">{run.counts.extractionFailures}</span></span>
                          <span>quote failures <span className="font-medium text-[color:var(--text)]">{run.counts.quoteFailures}/{run.counts.quoteChecks}</span></span>
                          <span>tokens <span className="font-medium text-[color:var(--text)]">{run.counts.tokensUsed}</span></span>
                          <span>credits <span className="font-medium text-[color:var(--text)]">{run.counts.creditsUsed}</span></span>
                        </div>
                        {run.counts.notScored > 0 ? (
                          <div className="mt-3 pt-3 border-t border-[color:var(--rule)]">
                            <div className="font-medium text-[color:var(--text)] mb-1">Why not scored ({run.counts.notScored})</div>
                            <div className="flex flex-wrap gap-2 text-[color:var(--text-dim)]">
                              {notScoredBreakdown(run).map((item) => (
                                <span key={item.reason} className="rounded-s bg-[var(--surface)] px-2 py-0.5">
                                  {item.label}: <span className="font-medium text-[color:var(--text)]">{item.count}</span>
                                </span>
                              ))}
                            </div>
                          </div>
                        ) : null}
                        {run.counts.extractionFailures > 0 ? (
                          <div className="mt-3 p-2 rounded-s bg-[color:var(--warn)]/10 border border-[color:var(--warn)]/30">
                            <div className="font-medium text-[color:var(--warn)]">
                              {run.counts.extractionFailures} AI reading failures — likely a temporary service limit.
                            </div>
                            <div className="text-[color:var(--text-dim)] text-xs mt-1">
                              These prospects were not scored due to a service limit. They can be retried once the limit resets.
                            </div>
                          </div>
                        ) : null}
                      </div>
                      {hasReviewableProspects(run) && (
                        <button
                          type="button"
                          onClick={() => void toggleProspects(run.id)}
                          className="btn btn-ghost btn-sm mt-2"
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
                                    ? "btn btn-brand btn-sm"
                                    : "btn btn-ghost btn-sm"
                                }
                              >
                                {label}
                              </button>
                            ))}
                            <label className="ml-auto flex items-center gap-2 text-xs text-[color:var(--text-dim)]">
                              <input
                                type="checkbox"
                                checked={reviewManual}
                                onChange={(event) => setReviewManual(event.target.checked)}
                              />
                              Needs manual research
                            </label>
                          </div>

                          {prospectsLoading === run.id && (
                            <div className="space-y-3">
                              <div className="skeleton skeleton-title"></div>
                              <div className="skeleton skeleton-text" style={{ width: "60%" }}></div>
                              <div className="skeleton skeleton-text" style={{ width: "45%" }}></div>
                              <div className="skeleton skeleton-text" style={{ width: "70%" }}></div>
                            </div>
                          )}
                          {prospectsByRun[run.id]?.length === 0 && (
                            <div className="empty-state" style={{ padding: "clamp(32px, 6vw, 56px) var(--gut)" }}>
                              <div className="empty-state-title">No prospects match this filter</div>
                              <p className="empty-state-body">
                                Try a different status filter or turn on "Needs manual research" to see more.
                              </p>
                            </div>
                          )}

                          {prospectsByRun[run.id]?.map((prospect) => {
                            const editing = editingId === prospect.id;
                            const events = (eventsByRun[run.id] ?? []).filter(
                              (event) => event.prospectId === prospect.id,
                            );
                            const notScoredText =
                              prospect.status === "not_scored" && prospect.scoreExplain
                                ? `${(prospect.scoreExplain as { reason?: string; detail?: string }).reason ?? "Cannot assess fit"}${(prospect.scoreExplain as { reason?: string; detail?: string }).detail ? ` — ${(prospect.scoreExplain as { reason?: string; detail?: string }).detail}` : ""}`
                                : null;
                            return (
                              <div
                                key={prospect.id}
                                className="card p-3"
                              >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <div>
                                    <div className="text-sm font-medium">{prospect.name}</div>
                                    <div className="text-xs text-[color:var(--text-dim)]">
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
                                    <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                                      {prospect.phone ? `phone ${prospect.phone}` : "no phone"} ·{" "}
                                      {scoringEmailOf(prospect) ? `email ${scoringEmailOf(prospect)}` : "no email"}
                                    </div>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1 text-xs">
                                    <span
                                      className={`rounded-full px-2 py-0.5 font-medium ${prospectStatusClass(prospect.status)}`}
                                    >
                                      {prospect.status}
                                    </span>
                                    <span className="chip chip-ok">
                                      fit {prospect.fitScore ?? "—"} {prospect.fitBand ?? ""}
                                    </span>
                                    <span className="chip chip-brand">
                                      contact {prospect.contactabilityScore ?? "—"}{" "}
                                      {prospect.contactabilityBand ?? ""}
                                    </span>
                                    {prospect.needsManualContactResearch && (
                                      <span className="chip chip-warn">manual research</span>
                                    )}
                                  </div>
                                </div>

                                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                                  <button
                                    type="button"
                                    onClick={() => startEdit(prospect)}
                                    className="btn btn-ghost btn-sm"
                                  >
                                    Edit contact
                                  </button>
                                  {prospect.status !== "qualified" && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void reviewProspect(run.id, prospect, "approve")
                                      }
                                      className="btn btn-gold btn-sm"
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
                                      className="btn btn-danger btn-sm"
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
                                      className="btn btn-ghost btn-sm"
                                    >
                                      Reset
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => void toggleManualResearch(run.id, prospect)}
                                    className="btn btn-ghost btn-sm"
                                  >
                                    {prospect.needsManualContactResearch
                                      ? "Clear research flag"
                                      : "Flag research"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void toggleHistory(run.id, prospect.id)}
                                    className="btn btn-ghost btn-sm"
                                  >
                                    {historyProspectId === prospect.id
                                      ? "Hide history"
                                      : "History"}
                                  </button>
                                </div>

                                {editing && (
                                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                                    <label className="text-xs">
                                      <span className="mb-1 block font-medium text-[color:var(--text)]">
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
                                        className="input input-sm"
                                      />
                                    </label>
                                    <label className="text-xs">
                                      <span className="mb-1 block font-medium text-[color:var(--text)]">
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
                                        className="input input-sm"
                                      />
                                    </label>
                                    <label className="text-xs">
                                      <span className="mb-1 block font-medium text-[color:var(--text)]">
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
                                        className="input input-sm"
                                      />
                                    </label>
                                    <div className="flex gap-2 sm:col-span-3">
                                      <button
                                        type="button"
                                        onClick={() => void saveContact(run.id, prospect)}
                                        className="btn btn-brand btn-sm"
                                      >
                                        Save contact
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingId(null)}
                                        className="btn btn-ghost btn-sm"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {notScoredText && (
                                  <p className="mt-2 text-[color:var(--text-dim)]">{notScoredText}</p>
                                )}
                                {prospect.status !== "not_scored" && (
                                  <ExplainPanel prospect={prospect} settings={state.settings} />
                                )}

                                {historyProspectId === prospect.id && (
                                  <div className="mt-2 rounded-s border border-[color:var(--rule)] bg-[var(--surface)] p-2 text-xs">
                                    <div className="mb-1 font-semibold text-[color:var(--text)]">
                                      History
                                    </div>
                                    {events.length === 0 ? (
                                      <p className="text-[color:var(--text-dim)]">No events recorded.</p>
                                    ) : (
                                      <ul className="space-y-1">
                                        {events.map((event) => (
                                          <li key={event.id} className="text-[color:var(--text-dim)]">
                                            <span className="font-medium text-[color:var(--text)]">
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

            <section className="card">
              <div className="border-b border-[color:var(--rule)] px-4 py-3">
                <h2 className="text-sm font-semibold text-[color:var(--text)]">Segments</h2>
              </div>
              <ul className="divide-y divide-[color:var(--rule)]">
                {state.settings.segments.map((segment) => (
                  <li key={segment.id} className="flex items-start justify-between gap-4 px-4 py-3">
                    <div>
                      <div className="text-sm font-medium">{segment.label}</div>
                      <div className="text-xs text-[color:var(--text-dim)]">{segment.buyer}</div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {segment.categories.map((category) => (
                          <span
                            key={category}
                            className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[color:var(--text-dim)]"
                          >
                            {category}
                          </span>
                        ))}
                      </div>
                    </div>
                    <span
                      className={segment.enabled ? "chip chip-ok" : "chip chip-neutral"}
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
