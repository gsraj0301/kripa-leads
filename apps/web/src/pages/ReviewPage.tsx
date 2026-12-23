import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type {
  Event as ReviewEvent,
  Prospect,
  ReviewProspect,
  ReviewProspectListResponse,
} from "@kripa/shared";
import { useAppData } from "../context";
import {
  REVIEW_FILTERS,
  apiJson,
  formatDate,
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

const EMPTY_EDIT_DRAFT = { phone: "", email: "", website: "" };
type Feedback = { tone: "info" | "ok" | "error"; text: string } | null;
type ReviewAction = "approve" | "reject" | "reset";
type ReviewDialogState = { prospect: ReviewProspect; action: ReviewAction } | null;

function bandLabel(
  band: string | null,
  labels: Record<string, string> | undefined,
  fallback: string,
): string {
  if (!band) return "";
  return labels?.[band] ?? fallback;
}

export function ReviewPage() {
  const { settings, me, refreshRuns } = useAppData();
  const isAdmin = me.role === "admin";
  const [prospects, setProspects] = useState<ReviewProspect[]>([]);
  const [loading, setLoading] = useState(true);
  const [reviewStatus, setReviewStatus] = useState("all");
  const [reviewManual, setReviewManual] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState(EMPTY_EDIT_DRAFT);
  const [historyProspectId, setHistoryProspectId] = useState<string | null>(null);
  const [historyEvents, setHistoryEvents] = useState<ReviewEvent[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [reviewDialog, setReviewDialog] = useState<ReviewDialogState>(null);
  const [dialogNote, setDialogNote] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);

  const loadProspects = useCallback(async (status: string, manual: boolean) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (status !== "all") params.set("status", status);
      if (manual) params.set("manual", "1");
      const query = params.toString();
      const body = await apiJson<ReviewProspectListResponse>(
        `/api/review/prospects${query ? `?${query}` : ""}`,
      );
      setProspects(body.prospects);
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not load the review queue.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProspects(reviewStatus, reviewManual);
  }, [reviewStatus, reviewManual, loadProspects]);

  const loadHistory = useCallback(async (prospect: ReviewProspect) => {
    setHistoryLoading(true);
    try {
      const body = await apiJson<{ events: ReviewEvent[] }>(
        `/api/runs/${prospect.runId}/events?prospectId=${encodeURIComponent(prospect.id)}`,
      );
      setHistoryEvents(body.events);
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not load the prospect history.",
      });
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const startEdit = (prospect: ReviewProspect) => {
    setEditingId(prospect.id);
    setEditDraft({
      phone: prospect.phone ?? "",
      email: prospect.email ?? "",
      website: prospect.website ?? "",
    });
  };

  const saveContact = async (prospect: ReviewProspect) => {
    setBusyAction(`contact-${prospect.id}`);
    setFeedback(null);
    try {
      await apiJson(`/api/runs/${prospect.runId}/prospects/${prospect.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          phone: editDraft.phone.trim() || null,
          email: editDraft.email.trim() || null,
          website: editDraft.website.trim() || null,
          needsManualContactResearch: prospect.needsManualContactResearch,
        }),
      });
      setEditingId(null);
      await loadProspects(reviewStatus, reviewManual);
      if (historyProspectId === prospect.id) await loadHistory(prospect);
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

  const toggleManualResearch = async (prospect: ReviewProspect) => {
    setBusyAction(`flag-${prospect.id}`);
    setFeedback(null);
    try {
      await apiJson(`/api/runs/${prospect.runId}/prospects/${prospect.id}`, {
        method: "PATCH",
        body: JSON.stringify({ needsManualContactResearch: !prospect.needsManualContactResearch }),
      });
      await loadProspects(reviewStatus, reviewManual);
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not update the research flag.",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const openReviewDialog = (prospect: ReviewProspect, action: ReviewAction) => {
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
    setDialogError(null);
    try {
      await apiJson(`/api/runs/${prospect.runId}/prospects/${prospect.id}/${action}`, {
        method: "POST",
        body: JSON.stringify({ note: dialogNote.trim() || undefined }),
      });
      setReviewDialog(null);
      await loadProspects(reviewStatus, reviewManual);
      if (historyProspectId === prospect.id) await loadHistory(prospect);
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

  const toggleHistory = async (prospect: ReviewProspect) => {
    if (historyProspectId === prospect.id) {
      setHistoryProspectId(null);
      return;
    }
    setHistoryProspectId(prospect.id);
    setHistoryEvents([]);
    await loadHistory(prospect);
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
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="eyebrow">{isAdmin ? "Admin review" : "Reviewer"}</div>
          <h1 className="mt-1 text-2xl sm:text-3xl">Review queue</h1>
          <p className="mt-1 text-sm text-[color:var(--text-dim)]">
            {isAdmin
              ? "Every scored, below-bar, not-assessed, qualified, and rejected prospect across all runs. Approve only the leads worth contacting."
              : "Every scored, below-bar, not-assessed, qualified, and rejected prospect across all runs. Update contacts and flag what needs manual research; an admin approves or rejects leads."}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => void loadProspects(reviewStatus, reviewManual)}
          disabled={loading}
        >
          Refresh
        </button>
      </div>

      {feedback && (
        <div
          className={`msg ${feedback.tone === "error" ? "msg-error" : feedback.tone === "ok" ? "msg-ok" : "msg-info"}`}
          role={feedback.tone === "error" ? "alert" : "status"}
        >
          {feedback.text}
        </div>
      )}

      <section className="card p-4" aria-label="Review prospects">
        <div className="flex flex-wrap items-center gap-2">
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

        {loading && (
          <div className="mt-4 space-y-3">
            <div className="skeleton skeleton-title" />
            <div className="skeleton skeleton-text" style={{ width: "60%" }} />
            <div className="skeleton skeleton-text" style={{ width: "45%" }} />
          </div>
        )}

        {!loading && prospects.length === 0 && (
          <div className="empty-state">
            <div className="empty-state-title">No prospects match this filter</div>
            <p className="empty-state-body">
              Try a different filter or turn on &ldquo;Needs manual research&rdquo; to see more.
            </p>
          </div>
        )}

        {!loading && prospects.length > 0 && (
          <div className="mt-4 space-y-3">
            {prospects.map((prospect) => {
              const editing = editingId === prospect.id;
              const notScoredText = notScoredTextOf(prospect);
              const email = scoringEmailOf(prospect);
              const busy = busyAction !== null;
              const segmentLabel =
                settings.segments.find((segment) => segment.id === prospect.segmentId)?.label ??
                prospect.segmentId;
              return (
                <article key={prospect.id} className="card p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="text-base font-semibold">{prospect.name}</h3>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-[color:var(--text-dim)]">
                        {isAdmin ? (
                          <Link to={`/runs/${prospect.runId}`} className="underline">
                            {prospect.runAreaText}
                          </Link>
                        ) : (
                          <span>{prospect.runAreaText}</span>
                        )}
                        <span>· {segmentLabel}</span>
                        <span>· {formatDate(prospect.runCreatedAt)}</span>
                        <span className="chip chip-neutral">
                          {prospect.runMode === "demo" ? "Demo" : "Full"}
                        </span>
                        <span className={runStatusChipClass(prospect.runStatus)}>
                          {runStatusLabel(prospect.runStatus)}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                        {prospect.website ? (
                          <a href={prospect.website} target="_blank" rel="noreferrer" className="underline">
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
                      onClick={() => void toggleHistory(prospect)}
                    >
                      {historyProspectId === prospect.id ? "Hide history" : "History"}
                    </button>
                    {isAdmin && prospect.status !== "qualified" && (
                      <button
                        type="button"
                        className="btn btn-gold btn-sm"
                        onClick={() => openReviewDialog(prospect, "approve")}
                        disabled={busy}
                      >
                        Approve
                      </button>
                    )}
                    {isAdmin && prospect.status !== "rejected" && (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => openReviewDialog(prospect, "reject")}
                        disabled={busy}
                      >
                        Reject
                      </button>
                    )}
                    {isAdmin && (prospect.status === "qualified" || prospect.status === "rejected") && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => openReviewDialog(prospect, "reset")}
                        disabled={busy}
                      >
                        Reset
                      </button>
                    )}
                  </div>

                  {!isAdmin && !prospect.needsManualContactResearch && (
                    <p className="mt-2 text-xs text-[color:var(--text-dim)]">
                      Flag a lead for manual research if the contact details need a human check. Approving and
                      rejecting is limited to admins.
                    </p>
                  )}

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
                      {notScoredText}. If you checked this business yourself, an admin can approve it with a note.
                    </p>
                  )}

                  {prospect.status !== "not_scored" && (
                    <ExplainPanel prospect={prospect as Prospect} settings={settings} />
                  )}

                  {historyProspectId === prospect.id && (
                    <div className="mt-3 rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3 text-xs">
                      <div className="mb-1 font-semibold text-[color:var(--text)]">History</div>
                      {historyLoading ? (
                        <p className="text-[color:var(--text-dim)]">Loading history…</p>
                      ) : historyEvents.length === 0 ? (
                        <p className="text-[color:var(--text-dim)]">No events recorded.</p>
                      ) : (
                        <ul className="space-y-1">
                          {historyEvents.map((event) => (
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
              Note{" "}
              {reviewDialog?.prospect.status === "not_scored" && reviewDialog.action === "approve"
                ? "(required)"
                : "(optional)"}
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
    </div>
  );
}
