import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import {
  EXPORTABLE_STATUSES,
  type Event as ReviewEvent,
  type ExportableStatus,
  type Prospect,
  type Run,
  type UsageResponse,
} from "@kripa/shared";
import { useAppData } from "../context";
import {
  REVIEWABLE_STATUS_VALUES,
  REVIEW_FILTERS,
  ApiRequestError,
  apiJson,
  formatDate,
  hasReviewableProspects,
  notScoredBreakdown,
  notScoredTextOf,
  prospectStatusChipClass,
  prospectStatusLabel,
  reviewEventLabel,
  runStatusChipClass,
  runStatusLabel,
  scoringEmailOf,
} from "../helpers";
import { ExplainPanel } from "../components/ExplainPanel";
import { Modal } from "../components/Modal";
import { buildExportWorkbook, buildProspectsRows, downloadWorkbook, exportFilename } from "../export";

const EXPORTABLE_SET = new Set<string>(EXPORTABLE_STATUSES);
const EMPTY_EDIT_DRAFT = { phone: "", email: "", website: "" };

type Feedback = { tone: "info" | "ok" | "error"; text: string } | null;
type ReviewAction = "approve" | "reject" | "reset";
type ReviewDialogState = { prospect: Prospect; action: ReviewAction } | null;

function bandLabel(
  band: string | null,
  labels: Record<string, string> | undefined,
  fallback: string,
): string {
  if (!band) return "";
  return labels?.[band] ?? fallback;
}

function runWarningCopy(event: ReviewEvent): { title: string; detail: string } {
  const payload = event.payload;
  const code = typeof payload.code === "string" ? payload.code : "run_warning";
  const message = typeof payload.message === "string" ? payload.message : null;
  switch (code) {
    case "subrequest_limit":
      return {
        title: "External request limit reached",
        detail:
          message ??
          `The run stopped before exceeding its request budget${typeof payload.used === "number" ? ` (${payload.used} used)` : ""}.`,
      };
    case "groq_daily_quota":
      return {
        title: "Paused for the daily AI allowance",
        detail:
          message ??
          `AI reading paused until the UTC reset${typeof payload.pausedUntil === "string" ? ` at ${formatDate(payload.pausedUntil)}` : ""}. The run resumes automatically.`,
      };
    case "run_token_budget":
      return {
        title: "Run AI token budget reached",
        detail: "Remaining prospects could not be assessed and were left as not assessed.",
      };
    case "resource_limit":
      return {
        title: "AI service resource limit",
        detail: message ?? "The AI service reached a resource limit. Try again later.",
      };
    case "extraction_disabled":
      return {
        title: "AI reading is turned off",
        detail: "Prospects were left as not assessed because extraction is disabled in Settings.",
      };
    case "quote_failure_rate":
      return {
        title: "Some evidence quotes failed verification",
        detail: `${String(payload.quoteFailures ?? 0)} of ${String(payload.quoteChecks ?? 0)} quotes could not be verified and were not used as evidence.`,
      };
    default:
      return {
        title: code.replace(/_/g, " "),
        detail: message ?? "The run reported a notice.",
      };
  }
}

function ProgressStages({ status }: { status: string }) {
  const stages = [
    { key: "discovering", label: "Finding businesses", detail: "Searching the area for matching places." },
    { key: "enriching", label: "Checking websites", detail: "Reading each business's own website." },
    { key: "scoring", label: "Scoring prospects", detail: "Matching website evidence to fit and contactability." },
  ];
  const order = ["discovering", "enriching", "scoring"];
  const currentIndex = status === "running" ? 0 : Math.max(0, order.indexOf(status));
  return (
    <ol className="stage-list" aria-label="Run progress">
      {stages.map((stage, index) => {
        const stateClass = index < currentIndex ? "done" : index === currentIndex ? "current" : "upcoming";
        return (
          <li key={stage.key} className={`stage-item stage-${stateClass}`}>
            <span className="stage-dot" aria-hidden="true">
              {index < currentIndex ? "✓" : index + 1}
            </span>
            <span>
              <span className="font-medium">{stage.label}</span>
              <span className="block text-xs text-[color:var(--text-dim)]">{stage.detail}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function SummaryCard({ label, value, help }: { label: string; value: number; help: string }) {
  return (
    <div className="card p-3">
      <div className="eyebrow">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      <p className="mt-1 text-xs text-[color:var(--text-dim)]">{help}</p>
    </div>
  );
}

export function RunDetailPage() {
  const { id } = useParams();
  const runId = id ?? "";
  const location = useLocation();
  const initialNotice = (location.state as { notice?: string } | null)?.notice;
  const { runs, refreshRuns, settings, me } = useAppData();
  const run = runs.find((item) => item.id === runId);
  const isAdmin = me.role === "admin";

  const [feedback, setFeedback] = useState<Feedback>(() =>
    initialNotice ? { tone: "info", text: initialNotice } : null,
  );
  const [prospects, setProspects] = useState<Prospect[]>([]);
  const [prospectsLoading, setProspectsLoading] = useState(false);
  const [reviewStatus, setReviewStatus] = useState<string>("all");
  const [reviewManual, setReviewManual] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState(EMPTY_EDIT_DRAFT);
  const [historyProspectId, setHistoryProspectId] = useState<string | null>(null);
  const [events, setEvents] = useState<ReviewEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [startOpen, setStartOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [preview, setPreview] = useState<{ rows: ReturnType<typeof buildProspectsRows> } | null>(null);
  const [reviewDialog, setReviewDialog] = useState<ReviewDialogState>(null);
  const [dialogNote, setDialogNote] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [usage, setUsage] = useState<UsageResponse["usage"] | null>(null);
  const [startShortfall, setStartShortfall] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelNote, setCancelNote] = useState("");

  const fetchProspects = useCallback(async (currentRunId: string, status: string, manual: boolean) => {
    setProspectsLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("status", status === "all" ? REVIEWABLE_STATUS_VALUES.join(",") : status);
      if (manual) params.set("manual", "1");
      const body = await apiJson<{ prospects: Prospect[] }>(
        `/api/runs/${currentRunId}/prospects?${params.toString()}`,
      );
      setProspects(body.prospects);
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not load prospects.",
      });
    } finally {
      setProspectsLoading(false);
    }
  }, []);

  const loadEvents = useCallback(async (currentRunId: string) => {
    setEventsLoading(true);
    try {
      const body = await apiJson<{ events: ReviewEvent[] }>(`/api/runs/${currentRunId}/events`);
      setEvents(body.events);
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not load history.",
      });
    } finally {
      setEventsLoading(false);
    }
  }, []);

  const refreshUsage = useCallback(async () => {
    try {
      const body = await apiJson<UsageResponse>("/api/usage");
      setUsage(body.usage);
    } catch {
      // The run itself still renders; the API enforces budget on actions.
    }
  }, []);

  const canReview = run ? hasReviewableProspects(run) : false;
  const showResultsSection =
    run !== undefined &&
    (canReview || run.status === "completed" || run.status === "exported");

  useEffect(() => {
    if (!runId || !showResultsSection) return;
    void fetchProspects(runId, reviewStatus, reviewManual);
  }, [runId, showResultsSection, run?.updatedAt, reviewStatus, reviewManual, fetchProspects]);

  useEffect(() => {
    setHistoryProspectId(null);
    setEvents([]);
    setEditingId(null);
    setStartShortfall(false);
    setFeedback((current) => current ?? null);
  }, [runId]);

  useEffect(() => {
    if (!runId) return;
    void loadEvents(runId);
  }, [runId, run?.updatedAt, loadEvents]);

  useEffect(() => {
    if (!runId) return;
    void refreshUsage();
  }, [runId, run?.updatedAt, refreshUsage]);

  if (!run) {
    return (
      <div className="card mx-auto max-w-xl p-6 text-center">
        <h1 className="text-2xl">Run not found</h1>
        <p className="mt-2 text-sm text-[color:var(--text-dim)]">
          This run may have been removed or the link is incorrect.
        </p>
        <Link to="/runs" className="btn btn-gold mt-4">
          Back to runs
        </Link>
      </div>
    );
  }

  const counts = run.counts;
  const active = ["discovering", "enriching", "scoring", "running"].includes(run.status);
  const isPlanned = run.status === "planned";
  const isQueued = run.status === "queued";
  const isPaused = run.status === "paused";
  const isCancelled = run.status === "cancelled";
  const isFinished = ["completed", "exported"].includes(run.status);
  const runEvents = events.filter((event) => event.prospectId === null);
  const failedEvent = [...runEvents].reverse().find((event) => event.eventType === "run_failed");
  const failureMessage =
    typeof failedEvent?.payload.message === "string"
      ? failedEvent.payload.message
      : run.queueLastError;
  const latestWarnings = Object.values(
    Object.fromEntries(
      runEvents
        .filter((event) => event.eventType === "run_warning")
        .map((event) => [String(event.payload.code ?? event.id), event]),
    ),
  );
  const geoUsage = usage?.geoapify ?? null;
  const segmentLabels = run.segmentIds
    .map((segmentId) => settings.segments.find((segment) => segment.id === segmentId)?.label ?? segmentId)
    .join(", ");
  const notScoredItems = notScoredBreakdown(run);
  const hasExportable = counts.scored + counts.qualified > 0;
  const startRun = async (queueIfInsufficient = false) => {
    setBusyAction("start");
    setStartOpen(false);
    setFeedback(null);
    try {
      const body = await apiJson<{ run: Run }>(`/api/runs/${run.id}/start`, {
        method: "POST",
        body: JSON.stringify({ queueIfInsufficient }),
      });
      await refreshRuns();
      await refreshUsage();
      setStartShortfall(false);
      setFeedback({
        tone: "info",
        text:
          body.run.status === "queued"
            ? "Run queued. It will start automatically when budget is available after the next UTC reset."
            : "Discovery started. This page updates as the run progresses.",
      });
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === "credit_budget_shortfall") {
        setStartShortfall(true);
      }
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not start the run.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const cancelRun = async () => {
    setBusyAction("cancel");
    setFeedback(null);
    try {
      await apiJson(`/api/runs/${run.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ note: cancelNote.trim() || undefined }),
      });
      setCancelOpen(false);
      setCancelNote("");
      await refreshRuns();
      await refreshUsage();
      setFeedback({
        tone: "ok",
        text: isQueued ? "Queued run cancelled. It will not start automatically." : "Run cancelled.",
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not cancel the run.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const startEdit = (prospect: Prospect) => {
    setEditingId(prospect.id);
    setEditDraft({
      phone: prospect.phone ?? "",
      email: prospect.email ?? "",
      website: prospect.website ?? "",
    });
  };

  const saveContact = async (prospect: Prospect) => {
    setBusyAction(`contact-${prospect.id}`);
    setFeedback(null);
    try {
      await apiJson(`/api/runs/${run.id}/prospects/${prospect.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          phone: editDraft.phone.trim() || null,
          email: editDraft.email.trim() || null,
          website: editDraft.website.trim() || null,
          needsManualContactResearch: prospect.needsManualContactResearch,
        }),
      });
      setEditingId(null);
      await fetchProspects(run.id, reviewStatus, reviewManual);
      if (historyProspectId) await loadEvents(run.id);
      setFeedback({ tone: "ok", text: "Contact details updated." });
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not update contact details.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const toggleManualResearch = async (prospect: Prospect) => {
    setBusyAction(`flag-${prospect.id}`);
    setFeedback(null);
    try {
      await apiJson(`/api/runs/${run.id}/prospects/${prospect.id}`, {
        method: "PATCH",
        body: JSON.stringify({ needsManualContactResearch: !prospect.needsManualContactResearch }),
      });
      await fetchProspects(run.id, reviewStatus, reviewManual);
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not update the research flag.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const openReviewDialog = (prospect: Prospect, action: ReviewAction) => {
    setReviewDialog({ prospect, action });
    setDialogNote("");
    setDialogError(null);
  };

  const submitReview = async () => {
    if (!reviewDialog) return;
    const { prospect, action } = reviewDialog;
    if (action === "approve" && prospect.status === "not_scored" && dialogNote.trim().length === 0) {
      setDialogError("Add a short note explaining why this un-assessed lead should be approved.");
      return;
    }
    setBusyAction("review");
    setFeedback(null);
    setDialogError(null);
    try {
      await apiJson(`/api/runs/${run.id}/prospects/${prospect.id}/${action}`, {
        method: "POST",
        body: JSON.stringify({ note: dialogNote.trim() || undefined }),
      });
      setReviewDialog(null);
      await fetchProspects(run.id, reviewStatus, reviewManual);
      if (historyProspectId) await loadEvents(run.id);
      await refreshRuns();
      setFeedback({
        tone: "ok",
        text:
          action === "approve"
            ? `${prospect.name} marked qualified.`
            : action === "reject"
              ? `${prospect.name} rejected and added to the do-not-contact list.`
              : `${prospect.name} returned to review.`,
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not update the prospect.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const toggleHistory = async (prospectId: string) => {
    if (historyProspectId === prospectId) {
      setHistoryProspectId(null);
      return;
    }
    setHistoryProspectId(prospectId);
    await loadEvents(run.id);
  };

  const handlePreview = async () => {
    setBusyAction("preview");
    setFeedback(null);
    try {
      const body = await apiJson<{ prospects: Prospect[] }>(`/api/runs/${run.id}/prospects`);
      const exportable = body.prospects.filter((prospect) =>
        EXPORTABLE_SET.has(prospect.status as ExportableStatus),
      );
      if (exportable.length === 0) {
        setFeedback({
          tone: "info",
          text: "No scored or qualified prospects to preview yet.",
        });
        return;
      }
      setPreview({ rows: buildProspectsRows(exportable, settings) });
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Preview failed.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExport = async () => {
    setExportOpen(false);
    setBusyAction("export");
    setFeedback(null);
    try {
      const result = await apiJson<{
        rowCount: number;
        filename: string;
        exportedCompanyKeys: string[];
      }>(`/api/runs/${run.id}/export`, { method: "POST", body: "{}" });
      const body = await apiJson<{ prospects: Prospect[] }>(`/api/runs/${run.id}/prospects`);
      const keys = new Set(result.exportedCompanyKeys);
      const exported = body.prospects.filter(
        (prospect) =>
          EXPORTABLE_SET.has(prospect.status as ExportableStatus) && keys.has(prospect.companyKey),
      );
      if (exported.length === 0) {
        setFeedback({
          tone: "info",
          text: "No exportable prospects were returned for this run.",
        });
      } else {
        const workbook = buildExportWorkbook(exported, run, settings);
        downloadWorkbook(workbook, result.filename ?? exportFilename(run));
        setFeedback({
          tone: "ok",
          text: `Exported ${exported.length} prospect(s). They are now marked delivered and will be skipped in future runs unless you include delivered companies.`,
        });
      }
      await refreshRuns();
      await fetchProspects(run.id, reviewStatus, reviewManual);
      if (historyProspectId) await loadEvents(run.id);
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Export failed.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const actionTitle =
    reviewDialog?.action === "approve"
      ? "Approve this lead?"
      : reviewDialog?.action === "reject"
        ? "Reject this lead?"
        : "Return this lead to review?";
  const actionConfirm =
    reviewDialog?.action === "approve"
      ? "Approve"
      : reviewDialog?.action === "reject"
        ? "Reject"
        : "Reset";

  return (
    <div className="space-y-6">
      <div>
        <Link to="/runs" className="text-sm text-[color:var(--text-dim)] hover:text-[color:var(--text)]">
          ← All runs
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl sm:text-3xl">{run.areaText}</h1>
              <span className={runStatusChipClass(run.status)}>{runStatusLabel(run.status)}</span>
              <span className="chip chip-neutral">{run.mode === "demo" ? "Demo run" : "Full run"}</span>
            </div>
            <p className="mt-1 text-sm text-[color:var(--text-dim)]">
              {run.resolvedLabel ?? "Area"} · {segmentLabels} · Planned {formatDate(run.createdAt)}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void refreshRuns().catch(() => undefined)}
          >
            Refresh
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`msg ${feedback.tone === "error" ? "msg-error" : feedback.tone === "ok" ? "msg-ok" : "msg-info"}`}
          role={feedback.tone === "error" ? "alert" : "status"}
        >
          {feedback.text}
        </div>
      )}

      {isPlanned && (
        <section className="card p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold">Ready when you are</h2>
              <p className="mt-1 text-sm text-[color:var(--text-dim)]">
                This plan is saved and has a hold for its estimated credits. Start discovery to find businesses
                and check their websites. Starting uses today&apos;s data budget.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {startShortfall && (
                <button
                  type="button"
                  className="btn btn-brand"
                  disabled={busyAction !== null}
                  onClick={() => void startRun(true)}
                >
                  Queue for next reset
                </button>
              )}
              <button
                type="button"
                className="btn btn-gold"
                disabled={busyAction !== null}
                onClick={() => setStartOpen(true)}
              >
                Start discovery
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busyAction !== null}
                onClick={() => setCancelOpen(true)}
              >
                Cancel
              </button>
            </div>
          </div>
        </section>
      )}

      {isQueued && (
        <section className="card p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold">Queued for the next budget reset</h2>
              <p className="mt-1 text-sm text-[color:var(--text-dim)]">
                There was not enough Geoapify budget today. This run starts automatically after the UTC reset
                {run.nextAttemptAt ? ` around ${formatDate(run.nextAttemptAt)}` : ""}.
              </p>
              <div className="mt-2 flex flex-wrap gap-2 text-xs text-[color:var(--text-dim)]">
                {run.queueRequiredCredits !== null && (
                  <span className="chip chip-neutral">Needs up to {run.queueRequiredCredits} credits</span>
                )}
                <span className="chip chip-neutral">Queue attempts: {run.queueAttempts}</span>
                {run.queuedAt && <span className="chip chip-neutral">Queued {formatDate(run.queuedAt)}</span>}
              </div>
              {run.queueLastError && (
                <p className="mt-2 rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-2 text-xs text-[color:var(--text-dim)]">
                  Last queue check: {run.queueLastError}
                </p>
              )}
            </div>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busyAction !== null}
              onClick={() => setCancelOpen(true)}
            >
              Cancel queued run
            </button>
          </div>
        </section>
      )}

      {isPaused && (
        <section className="card p-5">
          <h2 className="text-lg font-semibold">Paused for the daily AI allowance</h2>
          <p className="mt-1 text-sm text-[color:var(--text-dim)]">
            {run.pauseReason ??
              "The daily Groq token allowance is used up. This run resumes automatically after the UTC reset."}
          </p>
          {run.pausedUntil && (
            <p className="mt-2 text-sm">
              Expected to resume around <strong>{formatDate(run.pausedUntil)}</strong>. Progress is saved, and the
              run will continue from the next prospect.
            </p>
          )}
        </section>
      )}

      {active && (
        <section className="card p-5">
          <h2 className="text-lg font-semibold">Working on your run</h2>
          <p className="mt-1 text-sm text-[color:var(--text-dim)]">
            This usually takes a few minutes. You can leave this page and come back.
          </p>
          <div className="mt-4">
            <ProgressStages status={run.status} />
          </div>
        </section>
      )}

      {run.status === "failed" && (
        <div className="msg msg-error">
          <div className="font-semibold">This run stopped with an error.</div>
          <p className="mt-1 text-sm">
            {failureMessage ??
              "You can create a new run or try again with a wider area. If the problem continues, check the technical details below."}
          </p>
          <p className="mt-1 text-sm">
            Any unused budget hold was released. Create a new run or try again with a wider area.
          </p>
        </div>
      )}

      {isCancelled && (
        <div className="msg msg-info">
          <div className="font-semibold">This run was cancelled.</div>
          <p className="mt-1 text-sm">It will not start or spend any more credits.</p>
        </div>
      )}

      {latestWarnings.length > 0 && (
        <section className="card p-4" aria-label="Run notices">
          <h2 className="text-base font-semibold">Run notices</h2>
          <ul className="mt-2 space-y-2 text-sm">
            {latestWarnings.map((event) => {
              const copy = runWarningCopy(event);
              return (
                <li key={event.id} className="rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3">
                  <div className="font-medium">{copy.title}</div>
                  <div className="mt-0.5 text-xs text-[color:var(--text-dim)]">
                    {copy.detail} · {formatDate(event.createdAt)}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section aria-label="Run summary">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <SummaryCard label="Businesses found" value={counts.raw} help="Matching places returned by the search." />
          <SummaryCard label="Contact details" value={counts.valid} help="At least one phone, email, or website." />
          <SummaryCard label="Websites checked" value={counts.enriched} help="Pages fetched from the business site." />
          <SummaryCard label="Scored" value={counts.scored} help="Above the fit bar and ready to review." />
          <SummaryCard label="Below bar" value={counts.belowFloor} help="Fit score was under the floor." />
          <SummaryCard label="Not assessed" value={counts.notScored} help="Couldn't read enough website text." />
          <SummaryCard label="Qualified" value={counts.qualified} help="Approved by a person." />
          <SummaryCard label="Rejected" value={counts.rejected} help="Rejected and added to do-not-contact." />
        </div>
      </section>

      {counts.notScored > 0 && (
        <section className="card p-4">
          <h2 className="text-base font-semibold">Why some businesses were not assessed</h2>
          <div className="mt-2 flex flex-wrap gap-2 text-sm text-[color:var(--text-dim)]">
            {notScoredItems.map((item) => (
              <span key={item.reason} className="chip chip-neutral">
                {item.label}: {item.count}
              </span>
            ))}
          </div>
          {counts.extractionFailures > 0 && (
            <p className="mt-3 text-sm text-[color:var(--text-dim)]">
              Some AI readings failed because of a temporary service limit. Those businesses can be retried later
              by running the search again.
            </p>
          )}
        </section>
      )}

      <details className="card p-4">
        <summary className="cursor-pointer text-sm font-semibold">Technical details</summary>
        <div className="mt-3 grid gap-2 text-xs text-[color:var(--text-dim)] sm:grid-cols-2 lg:grid-cols-4">
          {geoUsage && (
            <>
              <span>Today credits used: <strong className="text-[color:var(--text)]">{geoUsage.used}/{geoUsage.dailyBudget}</strong></span>
              <span>Today credits held: <strong className="text-[color:var(--text)]">{geoUsage.held}</strong></span>
              <span>Credits available today: <strong className="text-[color:var(--text)]">{geoUsage.available}</strong></span>
            </>
          )}
          {usage && (
            <span>AI tokens used today: <strong className="text-[color:var(--text)]">{usage.groq.used.toLocaleString()}/{usage.groq.dailyTokenBudget.toLocaleString()}</strong></span>
          )}
          <span>Raw results: <strong className="text-[color:var(--text)]">{counts.raw}</strong></span>
          <span>Valid contacts: <strong className="text-[color:var(--text)]">{counts.valid}</strong></span>
          <span>Enriched: <strong className="text-[color:var(--text)]">{counts.enriched}</strong></span>
          <span>Pages fetched: <strong className="text-[color:var(--text)]">{counts.pagesFetched}</strong></span>
          <span>Scored: <strong className="text-[color:var(--text)]">{counts.scored}</strong></span>
          <span>Below floor: <strong className="text-[color:var(--text)]">{counts.belowFloor}</strong></span>
          <span>Not scored: <strong className="text-[color:var(--text)]">{counts.notScored}</strong></span>
          <span>Exported: <strong className="text-[color:var(--text)]">{counts.exported}</strong></span>
          <span>Site failures: <strong className="text-[color:var(--text)]">{counts.enrichmentFailures}</strong></span>
          <span>No website: <strong className="text-[color:var(--text)]">{counts.skippedNoWebsite}</strong></span>
          <span>Extraction failures: <strong className="text-[color:var(--text)]">{counts.extractionFailures}</strong></span>
          <span>Quote failures: <strong className="text-[color:var(--text)]">{counts.quoteFailures}/{counts.quoteChecks}</strong></span>
          <span>Tokens used: <strong className="text-[color:var(--text)]">{counts.tokensUsed}</strong></span>
          <span>Credits used: <strong className="text-[color:var(--text)]">{counts.creditsUsed}</strong></span>
          <span>Outside boundary: <strong className="text-[color:var(--text)]">{counts.outsideBoundary}</strong></span>
          <span>Dropped delivered: <strong className="text-[color:var(--text)]">{counts.droppedDelivered}</strong></span>
          <span>Dropped suppressed: <strong className="text-[color:var(--text)]">{counts.droppedSuppressed}</strong></span>
          <span>Invalid: <strong className="text-[color:var(--text)]">{counts.invalid}</strong></span>
        </div>
      </details>

      {showResultsSection && (
        <section className="card p-4" aria-label="Review prospects">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Review prospects</h2>
              <p className="mt-1 text-sm text-[color:var(--text-dim)]">
                Approve the ones worth contacting. Reject the rest. Nothing is sent automatically.
              </p>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {REVIEW_FILTERS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setReviewStatus(value)}
                className={reviewStatus === value ? "btn btn-brand btn-sm" : "btn btn-ghost btn-sm"}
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

          {prospectsLoading && (
            <div className="mt-4 space-y-3">
              <div className="skeleton skeleton-title" />
              <div className="skeleton skeleton-text" style={{ width: "60%" }} />
              <div className="skeleton skeleton-text" style={{ width: "45%" }} />
            </div>
          )}

          {!prospectsLoading && prospects.length === 0 && (
            <div className="empty-state">
              <div className="empty-state-title">No prospects match this filter</div>
              <p className="empty-state-body">
                Try a different filter or turn on &ldquo;Needs manual research&rdquo; to see more.
              </p>
            </div>
          )}

          {!prospectsLoading && prospects.length > 0 && (
            <div className="mt-4 space-y-3">
              {prospects.map((prospect) => {
                const editing = editingId === prospect.id;
                const prospectEvents = events.filter((event) => event.prospectId === prospect.id);
                const notScoredText = notScoredTextOf(prospect);
                const email = scoringEmailOf(prospect);
                const busy = busyAction !== null;
                return (
                  <article key={prospect.id} className="card p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 className="text-base font-semibold">{prospect.name}</h3>
                        <div className="mt-1 text-xs text-[color:var(--text-dim)]">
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
                            "No website listed"
                          )}
                          {prospect.city ? ` · ${prospect.city}` : ""}
                        </div>
                        <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                          {prospect.phone ? `Phone ${prospect.phone}` : "No phone"} ·{" "}
                          {email ? `Email ${email}` : "No email"}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-xs">
                        <span className={prospectStatusChipClass(prospect.status)}>
                          {prospectStatusLabel(prospect.status)}
                        </span>
                        <span className="chip chip-ok">
                          Fit {prospect.fitScore ?? "—"}
                          {prospect.fitBand
                            ? ` · ${bandLabel(prospect.fitBand, settings.narrative.fitBandLabels, prospect.fitBand)}`
                            : ""}
                        </span>
                        <span className="chip chip-brand">
                          Contact {prospect.contactabilityScore ?? "—"}
                          {prospect.contactabilityBand
                            ? ` · ${bandLabel(
                                prospect.contactabilityBand,
                                settings.narrative.contactabilityBandLabels,
                                prospect.contactabilityBand,
                              )}`
                            : ""}
                        </span>
                        {prospect.needsManualContactResearch && (
                          <span className="chip chip-warn">Manual research</span>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => startEdit(prospect)}
                        disabled={busy}
                      >
                        Edit contact
                      </button>
                      {prospect.status !== "qualified" && (
                        <button
                          type="button"
                          className="btn btn-gold btn-sm"
                          onClick={() => openReviewDialog(prospect, "approve")}
                          disabled={busy}
                        >
                          Approve
                        </button>
                      )}
                      {prospect.status !== "rejected" && (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => openReviewDialog(prospect, "reject")}
                          disabled={busy}
                        >
                          Reject
                        </button>
                      )}
                      {(prospect.status === "qualified" || prospect.status === "rejected") && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => openReviewDialog(prospect, "reset")}
                          disabled={busy}
                        >
                          Reset
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void toggleManualResearch(prospect)}
                        disabled={busy}
                      >
                        {prospect.needsManualContactResearch ? "Clear research flag" : "Flag research"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => void toggleHistory(prospect.id)}
                      >
                        {historyProspectId === prospect.id ? "Hide history" : "History"}
                      </button>
                    </div>

                    {editing && (
                      <div className="mt-3 grid gap-2 sm:grid-cols-3">
                        <label className="text-xs">
                          <span className="mb-1 block font-medium">Phone</span>
                          <input
                            value={editDraft.phone}
                            onChange={(event) =>
                              setEditDraft((current) => ({ ...current, phone: event.target.value }))
                            }
                            className="input input-sm"
                          />
                        </label>
                        <label className="text-xs">
                          <span className="mb-1 block font-medium">Email</span>
                          <input
                            value={editDraft.email}
                            onChange={(event) =>
                              setEditDraft((current) => ({ ...current, email: event.target.value }))
                            }
                            className="input input-sm"
                          />
                        </label>
                        <label className="text-xs">
                          <span className="mb-1 block font-medium">Website</span>
                          <input
                            value={editDraft.website}
                            onChange={(event) =>
                              setEditDraft((current) => ({ ...current, website: event.target.value }))
                            }
                            className="input input-sm"
                          />
                        </label>
                        <div className="flex gap-2 sm:col-span-3">
                          <button
                            type="button"
                            className="btn btn-brand btn-sm"
                            onClick={() => void saveContact(prospect)}
                            disabled={busy}
                          >
                            {busyAction === `contact-${prospect.id}` ? "Saving…" : "Save contact"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setEditingId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    {notScoredText && (
                      <p className="mt-3 rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-2 text-xs text-[color:var(--text-dim)]">
                        {notScoredText}. If you checked this business yourself, you can approve it with a note.
                      </p>
                    )}

                    {prospect.status !== "not_scored" && (
                      <ExplainPanel prospect={prospect} settings={settings} />
                    )}

                    {historyProspectId === prospect.id && (
                      <div className="mt-3 rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3 text-xs">
                        <div className="mb-1 font-semibold text-[color:var(--text)]">History</div>
                        {eventsLoading ? (
                          <p className="text-[color:var(--text-dim)]">Loading history…</p>
                        ) : prospectEvents.length === 0 ? (
                          <p className="text-[color:var(--text-dim)]">No events recorded.</p>
                        ) : (
                          <ul className="space-y-1">
                            {prospectEvents.map((event) => (
                              <li key={event.id} className="text-[color:var(--text-dim)]">
                                <span className="font-medium text-[color:var(--text)]">
                                  {reviewEventLabel(event.eventType)}
                                </span>{" "}
                                {formatDate(event.createdAt)}
                                {event.actorEmail ? ` · ${event.actorEmail}` : ""}
                                {typeof event.payload.note === "string" && event.payload.note
                                  ? ` — ${event.payload.note}`
                                  : ""}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {isFinished && (
        <section className="card p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Export reviewed leads</h2>
              <p className="mt-1 text-sm text-[color:var(--text-dim)]">
                Download an Excel sheet of scored and qualified prospects, with evidence quotes and sources.
              </p>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void handlePreview()}
              disabled={busyAction !== null || !hasExportable}
            >
              {busyAction === "preview" ? "Loading preview…" : "Preview rows"}
            </button>
            {isAdmin && (
              <button
                type="button"
                className="btn btn-gold"
                onClick={() => setExportOpen(true)}
                disabled={busyAction !== null || !settings.exports.enabled || !hasExportable}
              >
                {busyAction === "export" ? "Preparing Excel…" : "Download Excel"}
              </button>
            )}
          </div>

          {!hasExportable && (
            <p className="mt-2 text-xs text-[color:var(--text-dim)]">
              There are no scored or qualified prospects to export from this run yet.
            </p>
          )}
          {!settings.exports.enabled && (
            <p className="mt-2 text-xs text-[color:var(--text-dim)]">
              Excel export is currently turned off. An admin can enable it in Settings.
            </p>
          )}
          {!isAdmin && (
            <p className="mt-2 text-xs text-[color:var(--text-dim)]">
              Only an admin can download the Excel file. You can still preview the rows.
            </p>
          )}
          {isAdmin && settings.exports.enabled && hasExportable && (
            <p className="mt-2 text-xs text-[color:var(--text-dim)]">
              Downloading marks these businesses as delivered. Future runs will skip them unless
              &ldquo;Include companies already delivered&rdquo; is checked.
            </p>
          )}
        </section>
      )}

      <Modal
        open={cancelOpen}
        title={isQueued ? "Cancel this queued run?" : "Cancel this run?"}
        subtitle={run.areaText}
        onClose={() => setCancelOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCancelOpen(false)}>
              Keep run
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busyAction !== null}
              onClick={() => void cancelRun()}
            >
              {busyAction === "cancel" ? "Cancelling…" : "Cancel run"}
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-sm text-[color:var(--text-dim)]">
          <p>
            {isQueued
              ? "This removes the run from the automatic queue. It will not start at the next reset."
              : "This cancels the planned run. Credits already spent on planning stay counted, and any held credits are released."}
          </p>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-[color:var(--text)]">Note (optional)</span>
            <textarea
              className="input min-h-[4rem]"
              value={cancelNote}
              onChange={(event) => setCancelNote(event.target.value)}
              maxLength={500}
              placeholder="For example: reducing scope for today's budget"
            />
          </label>
        </div>
      </Modal>

      <Modal
        open={startOpen}
        title="Start discovery?"
        subtitle={run.areaText}
        onClose={() => setStartOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStartOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-gold btn-sm" onClick={() => void startRun()}>
              Start discovery
            </button>
          </div>
        }
      >
        <p className="text-sm text-[color:var(--text-dim)]">
          The tool will search for matching businesses, check their websites, and score them. This uses real
          provider data from today&apos;s budget.
        </p>
      </Modal>

      <Modal
        open={exportOpen}
        title="Download this Excel file?"
        subtitle={`${run.areaText} · ${counts.scored + counts.qualified} prospect(s)`}
        onClose={() => setExportOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExportOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-gold btn-sm" onClick={() => void handleExport()}>
              Download Excel
            </button>
          </div>
        }
      >
        <p className="text-sm text-[color:var(--text-dim)]">
          This records an export and marks the included businesses as delivered. They will be skipped in future
          runs unless you choose to include delivered companies. Only scored and qualified prospects are
          exported; rejected and not-assessed leads are excluded.
        </p>
      </Modal>

      <Modal
        open={reviewDialog !== null}
        title={actionTitle}
        subtitle={reviewDialog?.prospect.name}
        onClose={() => setReviewDialog(null)}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReviewDialog(null)}>
              Cancel
            </button>
            <button
              type="button"
              className={reviewDialog?.action === "reject" ? "btn btn-danger btn-sm" : "btn btn-gold btn-sm"}
              onClick={() => void submitReview()}
              disabled={busyAction !== null}
            >
              {actionConfirm}
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-sm text-[color:var(--text-dim)]">
          {reviewDialog?.action === "approve" && (
            <p>
              Approving marks this lead as qualified so it can be included in the export.
              {reviewDialog.prospect.status === "not_scored"
                ? " This lead was not scored automatically, so a note is required explaining why you are approving it."
                : ""}
            </p>
          )}
          {reviewDialog?.action === "reject" && (
            <p>
              Rejecting removes this lead from export and adds it to the do-not-contact list for future runs.
            </p>
          )}
          {reviewDialog?.action === "reset" && (
            <p>Resetting returns this lead to the review list so you can decide again.</p>
          )}
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-[color:var(--text)]">
              Note {reviewDialog?.prospect.status === "not_scored" && reviewDialog.action === "approve" ? "(required)" : "(optional)"}
            </span>
            <textarea
              className="input min-h-[5rem]"
              value={dialogNote}
              onChange={(event) => {
                setDialogNote(event.target.value);
                setDialogError(null);
              }}
              maxLength={500}
              placeholder="For example: verified by phone call…"
            />
          </label>
          {dialogError && <p className="text-sm text-[color:var(--urgent)]">{dialogError}</p>}
        </div>
      </Modal>

      <Modal
        open={preview !== null}
        title="Export preview"
        subtitle={`${run.areaText} · ${preview?.rows.length ?? 0} prospect(s) · preview only`}
        onClose={() => setPreview(null)}
        wide
        footer={
          <div className="flex justify-end">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPreview(null)}>
              Close
            </button>
          </div>
        }
      >
        <div className="overflow-auto">
          <table className="w-full border-collapse text-sm">
            <thead className="bg-[var(--surface-2)] text-left text-xs text-[color:var(--text-dim)]">
              <tr>
                <th className="px-3 py-2">#</th>
                <th className="px-3 py-2">Business</th>
                <th className="px-3 py-2">Fit</th>
                <th className="px-3 py-2">Contact</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Why reach out</th>
                <th className="px-3 py-2">Evidence</th>
              </tr>
            </thead>
            <tbody>
              {(preview?.rows ?? []).map((row) => (
                <tr key={row.rank} className="border-t border-[color:var(--rule)] align-top">
                  <td className="px-3 py-2 tabular-nums">{row.rank}</td>
                  <td className="px-3 py-2">
                    <div className="font-medium">{row.name}</div>
                    <div className="text-xs text-[color:var(--text-dim)]">{row.city ?? row.address ?? ""}</div>
                  </td>
                  <td className="px-3 py-2 tabular-nums">{row.fitScore ?? "—"}</td>
                  <td className="px-3 py-2 tabular-nums">{row.contactabilityScore ?? "—"}</td>
                  <td className="px-3 py-2">{prospectStatusLabel(row.status)}</td>
                  <td className="max-w-xs px-3 py-2">{row.whyReachOut}</td>
                  <td className="max-w-sm px-3 py-2 text-xs text-[color:var(--text-dim)]">{row.verifiedTags}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-[color:var(--text-dim)]">
          Preview only. Nothing is marked delivered, exported, or written to the audit log.
        </p>
      </Modal>
    </div>
  );
}
