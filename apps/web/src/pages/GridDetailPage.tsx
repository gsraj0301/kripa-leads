import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type {
  DoNotContactResolution,
  Grid,
  GridAttemptCreate,
  GridBulkAddResponse,
  GridCandidatesResponse,
  GridLead,
  GridLeadListResponse,
  GridLeadMutationResponse,
  GridListResponse,
  GridMoveResponse,
  GridResponse,
} from "@kripa/shared";
import { attemptOutcomes } from "@kripa/shared";
import { useAppData } from "../context";
import { ApiRequestError, apiJson, formatDate } from "../helpers";
import { Modal } from "../components/Modal";

type Feedback = { tone: "info" | "ok" | "error"; text: string } | null;

type CandidateFilters = {
  runId: string;
  segmentId: string;
  fitBand: string;
  minFitScore: string;
  maxFitScore: string;
};

const EMPTY_FILTERS: CandidateFilters = {
  runId: "",
  segmentId: "",
  fitBand: "",
  minFitScore: "",
  maxFitScore: "",
};

function localDateTimeValue(date = new Date()): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function currentLeadFromError(error: unknown): GridLead | null {
  if (!(error instanceof ApiRequestError)) return null;
  const details = error.details as { currentLead?: GridLead | null } | undefined;
  return details?.currentLead ?? null;
}

function stageChipClass(kind: string): string {
  if (kind === "positive") return "chip chip-brand";
  if (kind === "opt_out") return "chip chip-urgent";
  if (kind === "snooze") return "chip chip-warn";
  if (kind === "initial") return "chip chip-neutral";
  return "chip chip-ok";
}

function hiddenLabel(lead: GridLead): string {
  if (lead.pendingDoNotContact) return "Pending do-not-contact review";
  if (lead.hiddenReason === "do_not_contact" || lead.suppressed) return "Do not contact";
  if (lead.snoozedUntil) return `Snoozed until ${formatDate(lead.snoozedUntil)}`;
  return lead.hiddenReason ? lead.hiddenReason.replace(/_/g, " ") : "Hidden";
}

export function GridDetailPage() {
  const { id = "" } = useParams();
  const { settings, me, runs } = useAppData();
  const isAdmin = me.role === "admin";
  const [grid, setGrid] = useState<Grid | null>(null);
  const [leads, setLeads] = useState<GridLead[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [showHidden, setShowHidden] = useState(true);
  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState("");

  const [addOpen, setAddOpen] = useState(false);
  const [filters, setFilters] = useState<CandidateFilters>(EMPTY_FILTERS);
  const [candidateData, setCandidateData] = useState<GridCandidatesResponse | null>(null);
  const [candidateLoading, setCandidateLoading] = useState(false);
  const [candidateError, setCandidateError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [movingProspectId, setMovingProspectId] = useState<string | null>(null);

  const [attemptLead, setAttemptLead] = useState<GridLead | null>(null);
  const [attemptDraft, setAttemptDraft] = useState({
    attemptDate: localDateTimeValue(),
    channel: "call" as "call" | "email",
    outcomeKey: "no_response",
    note: "",
  });
  const [attemptError, setAttemptError] = useState<string | null>(null);
  const [attemptSaving, setAttemptSaving] = useState(false);

  const [editLead, setEditLead] = useState<GridLead | null>(null);
  const [editDraft, setEditDraft] = useState<{ serviceInterestKeys: string[]; followUpDate: string }>({
    serviceInterestKeys: [],
    followUpDate: "",
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);

  const [moveLead, setMoveLead] = useState<GridLead | null>(null);
  const [moveTargets, setMoveTargets] = useState<Grid[]>([]);
  const [moveTargetId, setMoveTargetId] = useState("");
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moveSaving, setMoveSaving] = useState(false);

  const [removeLead, setRemoveLead] = useState<GridLead | null>(null);
  const [removeSaving, setRemoveSaving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const outcomes = useMemo(
    () => attemptOutcomes(settings.qualification),
    [settings.qualification],
  );
  const outcomeByKey = (key: string) =>
    settings.qualification.outcomes.find((outcome) => outcome.key === key);
  const serviceLabel = (key: string) =>
    settings.qualification.services.find((service) => service.key === key)?.label ?? key;
  const segmentLabel = (key: string) =>
    settings.segments.find((segment) => segment.id === key)?.label ?? key;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [gridBody, leadBody] = await Promise.all([
        apiJson<GridResponse>(`/api/grids/${id}`),
        apiJson<GridLeadListResponse>(`/api/grids/${id}/leads`),
      ]);
      setGrid(gridBody.grid);
      setLeads(leadBody.leads);
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not load this calling grid.",
      });
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const replaceLead = useCallback((next: GridLead) => {
    setLeads((current) => current.map((lead) => (lead.id === next.id ? next : lead)));
    setAttemptLead((current) => (current && current.id === next.id ? next : current));
    setEditLead((current) => (current && current.id === next.id ? next : current));
    setMoveLead((current) => (current && current.id === next.id ? next : current));
    setRemoveLead((current) => (current && current.id === next.id ? next : current));
  }, []);

  const sortAttempts = (lead: GridLead) => lead;

  const filteredLeads = leads.filter((lead) => {
    if (!showHidden && lead.hidden) return false;
    if (stageFilter && lead.stageKey !== stageFilter) return false;
    if (search.trim()) {
      const needle = search.trim().toLowerCase();
      const haystack = `${lead.name} ${lead.city ?? ""} ${lead.phone ?? ""} ${lead.email ?? ""} ${lead.runAreaText}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    return true;
  });

  const openAttempt = (lead: GridLead) => {
    setAttemptDraft({
      attemptDate: localDateTimeValue(),
      channel: "call",
      outcomeKey: outcomes[0]?.key ?? "no_response",
      note: "",
    });
    setAttemptError(null);
    setAttemptLead(lead);
  };

  const logAttempt = async () => {
    if (!attemptLead) return;
    setAttemptSaving(true);
    setAttemptError(null);
    try {
      const body: GridAttemptCreate = {
        expectedRevision: attemptLead.revision,
        expectedUpdatedAt: attemptLead.updatedAt,
        attemptDate: new Date(attemptDraft.attemptDate).toISOString(),
        channel: attemptDraft.channel,
        outcomeKey: attemptDraft.outcomeKey,
        note: attemptDraft.note.trim() || undefined,
      };
      const response = await apiJson<GridLeadMutationResponse>(
        `/api/grids/${id}/leads/${attemptLead.id}/attempts`,
        { method: "POST", body: JSON.stringify(body) },
      );
      replaceLead(response.lead);
      setGrid(response.grid);
      setAttemptLead(null);
      setFeedback({ tone: "ok", text: "Attempt logged." });
      await load();
    } catch (error) {
      const current = currentLeadFromError(error);
      if (current) {
        replaceLead(current);
        setAttemptError(
          `This lead changed before your entry saved. The latest version is loaded and your note is still here — review the stage, then save again. (${error instanceof Error ? error.message : "Conflict"})`,
        );
      } else {
        setAttemptError(error instanceof Error ? error.message : "Could not log the attempt.");
      }
    } finally {
      setAttemptSaving(false);
    }
  };

  const openEdit = (lead: GridLead) => {
    setEditDraft({
      serviceInterestKeys: [...lead.serviceInterestKeys],
      followUpDate: lead.followUpDate ?? "",
    });
    setEditError(null);
    setEditLead(lead);
  };

  const saveEdit = async () => {
    if (!editLead) return;
    setEditSaving(true);
    setEditError(null);
    try {
      const response = await apiJson<GridLeadMutationResponse>(`/api/grids/${id}/leads/${editLead.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedRevision: editLead.revision,
          expectedUpdatedAt: editLead.updatedAt,
          serviceInterestKeys: editDraft.serviceInterestKeys,
          followUpDate: editDraft.followUpDate || null,
        }),
      });
      replaceLead(response.lead);
      setGrid(response.grid);
      setEditLead(null);
      setFeedback({ tone: "ok", text: "Service interest and follow-up saved." });
      await load();
    } catch (error) {
      const current = currentLeadFromError(error);
      if (current) {
        replaceLead(current);
        setEditError(
          "This lead changed while you were editing. The latest version is loaded and your choices are preserved — review them, then save again.",
        );
      } else {
        setEditError(error instanceof Error ? error.message : "Could not save the lead.");
      }
    } finally {
      setEditSaving(false);
    }
  };

  const openMove = async (lead: GridLead) => {
    setMoveLead(lead);
    setMoveTargetId("");
    setMoveError(null);
    try {
      const body = await apiJson<GridListResponse>("/api/grids");
      setMoveTargets(body.grids.filter((item) => item.status === "active" && item.id !== grid?.id));
    } catch (error) {
      setMoveError(error instanceof Error ? error.message : "Could not load other grids.");
    }
  };

  const saveMove = async () => {
    if (!moveLead || !moveTargetId) {
      setMoveError("Choose a target grid.");
      return;
    }
    setMoveSaving(true);
    setMoveError(null);
    try {
      const response = await apiJson<GridMoveResponse>(`/api/grids/${id}/leads/${moveLead.id}/move`, {
        method: "POST",
        body: JSON.stringify({
          targetGridId: moveTargetId,
          expectedRevision: moveLead.revision,
          expectedUpdatedAt: moveLead.updatedAt,
        }),
      });
      setMoveLead(null);
      setGrid(response.targetGrid);
      setFeedback({
        tone: "ok",
        text: `Moved to ${response.targetGrid.name}. Call history was preserved.`,
      });
      await load();
    } catch (error) {
      const current = currentLeadFromError(error);
      if (current) {
        replaceLead(current);
        setMoveError("This lead changed while the move was being prepared. Latest version loaded — try again.");
      } else {
        setMoveError(error instanceof Error ? error.message : "Could not move the lead.");
      }
    } finally {
      setMoveSaving(false);
    }
  };

  const saveRemove = async () => {
    if (!removeLead) return;
    setRemoveSaving(true);
    setRemoveError(null);
    try {
      await apiJson<GridResponse>(`/api/grids/${id}/leads/${removeLead.id}`, {
        method: "DELETE",
        body: JSON.stringify({
          expectedRevision: removeLead.revision,
          expectedUpdatedAt: removeLead.updatedAt,
        }),
      });
      setRemoveLead(null);
      setFeedback({ tone: "ok", text: "Removed from this grid. Call history remains in reports." });
      await load();
    } catch (error) {
      const current = currentLeadFromError(error);
      if (current) {
        replaceLead(current);
        setRemoveError("This lead changed before removal. Latest version loaded — try again.");
      } else {
        setRemoveError(error instanceof Error ? error.message : "Could not remove the lead.");
      }
    } finally {
      setRemoveSaving(false);
    }
  };

  const candidateFilterBody = (nextFilters = filters) => {
    const body: Record<string, string | number> = {};
    if (nextFilters.runId) body.runId = nextFilters.runId;
    if (nextFilters.segmentId) body.segmentId = nextFilters.segmentId;
    if (nextFilters.fitBand) body.fitBand = nextFilters.fitBand;
    if (nextFilters.minFitScore !== "") body.minFitScore = Number(nextFilters.minFitScore);
    if (nextFilters.maxFitScore !== "") body.maxFitScore = Number(nextFilters.maxFitScore);
    return body;
  };

  const loadCandidates = async (nextFilters = filters) => {
    setCandidateLoading(true);
    setCandidateError(null);
    try {
      const body = await apiJson<GridCandidatesResponse>(`/api/grids/${id}/candidates`, {
        method: "POST",
        body: JSON.stringify(candidateFilterBody(nextFilters)),
      });
      setCandidateData(body);
      setSelected((current) => {
        const eligible = new Set(body.candidates.filter((c) => c.eligible).map((c) => c.prospectId));
        return new Set([...current].filter((prospectId) => eligible.has(prospectId)));
      });
    } catch (error) {
      setCandidateError(error instanceof Error ? error.message : "Could not load approved candidates.");
    } finally {
      setCandidateLoading(false);
    }
  };

  const openAdd = () => {
    setAddOpen(true);
    setSelected(new Set());
    setCandidateData(null);
    setCandidateError(null);
    setFeedback(null);
    void loadCandidates(filters);
  };

  const selectAllEligible = () => {
    if (!candidateData) return;
    const eligible = candidateData.candidates.filter((c) => c.eligible);
    if (eligible.length > 500) {
      setCandidateError("More than 500 eligible leads. Use filters to narrow the list before selecting all.");
      return;
    }
    setSelected(new Set(eligible.map((c) => c.prospectId)));
  };

  const addSelected = async () => {
    if (selected.size === 0) return;
    setAdding(true);
    setCandidateError(null);
    try {
      const body = {
        ...candidateFilterBody(),
        prospectIds: [...selected],
      };
      const result = await apiJson<GridBulkAddResponse>(`/api/grids/${id}/leads/bulk`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setGrid(result.grid);
      const skipped =
        result.skippedExisting +
        result.skippedSnoozed +
        result.skippedSuppressed +
        result.skippedDuplicate;
      setFeedback({
        tone: "ok",
        text: `Added ${result.added} lead${result.added === 1 ? "" : "s"}${
          skipped > 0 ? `; skipped ${skipped} (existing ${result.skippedExisting}, snoozed ${result.skippedSnoozed}, suppressed ${result.skippedSuppressed}, other-grid ${result.skippedDuplicate})` : ""
        }.`,
      });
      setAddOpen(false);
      await load();
    } catch (error) {
      setCandidateError(error instanceof Error ? error.message : "Could not add the selected leads.");
      await loadCandidates();
    } finally {
      setAdding(false);
    }
  };

  const moveCandidate = async (conflict: NonNullable<GridCandidatesResponse["candidates"][number]["duplicate"]>, name: string) => {
    if (!window.confirm(`Move ${name} from ${conflict.otherGridName} to this grid? Call history will be preserved.`)) {
      return;
    }
    setMovingProspectId(conflict.prospectId);
    setCandidateError(null);
    try {
      await apiJson<GridMoveResponse>(
        `/api/grids/${conflict.otherGridId}/leads/${conflict.otherLeadId}/move`,
        {
          method: "POST",
          body: JSON.stringify({
            targetGridId: id,
            expectedRevision: conflict.otherRevision,
            expectedUpdatedAt: conflict.otherUpdatedAt,
          }),
        },
      );
      setFeedback({
        tone: "ok",
        text: `Moved ${name} from ${conflict.otherGridName} to this grid. Call history was preserved.`,
      });
      await Promise.all([loadCandidates(), load()]);
    } catch (error) {
      setCandidateError(
        error instanceof Error
          ? `${error.message} Refresh the candidate list to load the latest grid assignment.`
          : "Could not move the lead. Refresh and try again.",
      );
    } finally {
      setMovingProspectId(null);
    }
  };

  if (loading && !grid) {
    return (
      <div className="space-y-4">
        <div className="skeleton h-16 w-1/2" />
        <div className="skeleton h-48 w-full" />
        <div className="skeleton h-48 w-full" />
      </div>
    );
  }

  if (!grid) {
    return (
      <div className="card mx-auto max-w-xl p-6 text-center">
        <h1 className="text-2xl">Grid unavailable</h1>
        <p className="mt-2 text-sm text-[color:var(--text-dim)]">
          {feedback?.text ?? "This grid does not exist or is not assigned to you."}
        </p>
        <Link to="/grids" className="btn btn-gold mt-4">
          Back to calling grids
        </Link>
      </div>
    );
  }

  const readOnly = grid.status !== "active";
  const stageOptions = settings.qualification.outcomes.filter((outcome) =>
    leads.some((lead) => lead.stageKey === outcome.key),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/grids" className="text-xs text-[color:var(--text-dim)] underline">
            ← Calling grids
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h1 className="text-2xl sm:text-3xl">{grid.name}</h1>
            <span className={grid.status === "active" ? "chip chip-ok" : "chip chip-neutral"}>
              {grid.status === "active" ? "Active" : "Archived"}
            </span>
            {grid.pendingDoNotContactCount > 0 && (
              <span className="chip chip-urgent">{grid.pendingDoNotContactCount} opt-out pending</span>
            )}
          </div>
          <p className="mt-1 max-w-3xl text-sm text-[color:var(--text-dim)]">
            {grid.description || "No description."}
          </p>
          <div className="mt-2 flex flex-wrap gap-1">
            {grid.segmentIds.map((segmentId) => (
              <span key={segmentId} className="chip chip-neutral">
                {segmentLabel(segmentId)}
              </span>
            ))}
            {grid.reviewerEmails.map((email) => (
              <span key={email} className="chip chip-neutral font-mono text-[10px]">
                {email}
              </span>
            ))}
          </div>
        </div>
        {isAdmin && !readOnly && (
          <button type="button" className="btn btn-gold" onClick={openAdd}>
            Add approved leads
          </button>
        )}
      </div>

      {readOnly && (
        <div className="msg msg-info">
          This grid is archived and read-only. Existing history is preserved; reactivate it from Calling grids if
          calling resumes.
        </div>
      )}

      {feedback && (
        <div
          className={`msg ${feedback.tone === "error" ? "msg-error" : feedback.tone === "ok" ? "msg-ok" : "msg-info"}`}
          role={feedback.tone === "error" ? "alert" : "status"}
        >
          {feedback.text}
        </div>
      )}

      <div className="card p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="field min-w-[14rem] flex-1">
            <span>Search leads</span>
            <input
              className="input"
              value={search}
              placeholder="Company, city, phone, email, run area"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label className="field min-w-[11rem]">
            <span>Stage</span>
            <select className="input" value={stageFilter} onChange={(event) => setStageFilter(event.target.value)}>
              <option value="">All stages</option>
              {stageOptions.map((outcome) => (
                <option key={outcome.key} value={outcome.key}>
                  {outcome.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2 pb-2 text-xs text-[color:var(--text-dim)]">
            <input type="checkbox" checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)} />
            Show snoozed / suppressed
          </label>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>
            Refresh
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-3 text-xs text-[color:var(--text-dim)]">
          <span>{leads.length} total</span>
          <span>{leads.filter((lead) => !lead.hidden).length} active</span>
          <span>{leads.filter((lead) => lead.hidden).length} hidden</span>
        </div>
      </div>

      {filteredLeads.length === 0 ? (
        <div className="card p-6 text-center">
          <h2 className="text-lg font-semibold">No leads in this view</h2>
          <p className="mt-1 text-sm text-[color:var(--text-dim)]">
            {leads.length === 0
              ? isAdmin
                ? "Add approved prospects from the review queue using Add approved leads."
                : "An admin has not added approved leads to this grid yet."
              : "Adjust the search, stage, or hidden filter."}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredLeads.map((lead) => (
            <article key={lead.id} className={`card p-5 ${lead.hidden ? "opacity-75" : ""}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold">{lead.name}</h2>
                    <span className={stageChipClass(lead.stageKind)}>{lead.stageLabel}</span>
                    {lead.hidden && <span className="chip chip-urgent">{hiddenLabel(lead)}</span>}
                    <span className="chip chip-neutral">Fit {lead.fitScore ?? "—"}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[color:var(--text-dim)]">
                    <span>{segmentLabel(lead.segmentId)}</span>
                    <span>{lead.runAreaText}</span>
                    {lead.city && <span>{lead.city}</span>}
                    <span>Added {formatDate(lead.addedAt)}</span>
                    {lead.lastAttemptAt && <span>Last attempt {formatDate(lead.lastAttemptAt)}</span>}
                    {lead.followUpDate && <span>Follow-up {lead.followUpDate}</span>}
                  </div>
                  <div className="mt-2 space-y-1 text-sm">
                    {lead.phone && (
                      <div>
                        <span className="text-xs text-[color:var(--text-dim)]">Phone: </span>
                        <a className="underline" href={`tel:${lead.phone}`}>{lead.phone}</a>
                      </div>
                    )}
                    {lead.email && (
                      <div>
                        <span className="text-xs text-[color:var(--text-dim)]">Email: </span>
                        <a className="underline" href={`mailto:${lead.email}`}>{lead.email}</a>
                      </div>
                    )}
                    {lead.website && (
                      <div>
                        <span className="text-xs text-[color:var(--text-dim)]">Website: </span>
                        <a className="underline" href={lead.website} target="_blank" rel="noreferrer">
                          {lead.website}
                        </a>
                      </div>
                    )}
                  </div>
                  {lead.serviceInterestKeys.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {lead.serviceInterestKeys.map((key) => (
                        <span key={key} className="chip chip-brand">
                          {serviceLabel(key)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {!readOnly && !lead.hidden && (
                    <button type="button" className="btn btn-gold btn-sm" onClick={() => openAttempt(lead)}>
                      Log attempt
                    </button>
                  )}
                  {!readOnly && (
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(lead)}>
                      Services &amp; follow-up
                    </button>
                  )}
                  {isAdmin && !readOnly && (
                    <>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => void openMove(lead)}>
                        Move
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setRemoveError(null);
                          setRemoveLead(lead);
                        }}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </div>

              <details className="mt-4">
                <summary className="cursor-pointer text-sm font-medium">
                  Attempt history ({lead.attemptsCount})
                </summary>
                {lead.history.length === 0 ? (
                  <p className="mt-2 text-xs text-[color:var(--text-dim)]">No attempts logged yet.</p>
                ) : (
                  <ol className="mt-2 space-y-2">
                    {lead.history.map((attempt) => (
                      <li key={attempt.id} className="rounded border border-[color:var(--border)] p-3 text-sm">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{attempt.outcomeLabel}</span>
                          <span className="chip chip-neutral">{attempt.channel === "call" ? "Call" : "Email"}</span>
                          <span className="text-xs text-[color:var(--text-dim)]">
                            {formatDate(attempt.attemptDate)}
                          </span>
                          {attempt.voidedAt && <span className="chip chip-urgent">Voided (opt-out dismissed)</span>}
                        </div>
                        {attempt.note && <p className="mt-1 whitespace-pre-wrap text-sm">{attempt.note}</p>}
                        <div className="mt-1 text-[11px] text-[color:var(--text-dim)]">
                          {attempt.actorEmail ?? "Unknown"} · logged {formatDate(attempt.createdAt)}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </details>
            </article>
          ))}
        </div>
      )}

      <Modal
        open={addOpen}
        wide
        title="Add approved leads"
        subtitle="Only Approved prospects within this grid's business scope are shown. Duplicates and snoozed/suppressed companies are blocked."
        onClose={() => !adding && setAddOpen(false)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" disabled={adding} onClick={() => setAddOpen(false)}>
              Close
            </button>
            <button type="button" className="btn btn-ghost" disabled={candidateLoading} onClick={selectAllEligible}>
              Select all eligible
            </button>
            <button
              type="button"
              className="btn btn-gold"
              disabled={adding || selected.size === 0}
              onClick={() => void addSelected()}
            >
              {adding ? "Adding…" : `Add selected (${selected.size})`}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          {candidateError && (
            <div className="msg msg-error flex flex-wrap items-center justify-between gap-2" role="alert">
              <span>{candidateError}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadCandidates()}>
                Refresh candidates
              </button>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-5">
            <label className="field">
              <span>Run</span>
              <select
                className="input"
                value={filters.runId}
                onChange={(event) => setFilters((current) => ({ ...current, runId: event.target.value }))}
              >
                <option value="">Any run</option>
                {runs.map((run) => (
                  <option key={run.id} value={run.id}>
                    {run.areaText} · {run.mode}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Business type</span>
              <select
                className="input"
                value={filters.segmentId}
                onChange={(event) => setFilters((current) => ({ ...current, segmentId: event.target.value }))}
              >
                <option value="">All in grid scope</option>
                {settings.segments
                  .filter((segment) => grid.segmentIds.includes(segment.id))
                  .map((segment) => (
                    <option key={segment.id} value={segment.id}>
                      {segment.label}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              <span>Fit band</span>
              <select
                className="input"
                value={filters.fitBand}
                onChange={(event) => setFilters((current) => ({ ...current, fitBand: event.target.value }))}
              >
                <option value="">Any</option>
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
                <option value="below_floor">Below floor</option>
                <option value="excluded">Excluded</option>
              </select>
            </label>
            <label className="field">
              <span>Min fit</span>
              <input
                type="number"
                min={0}
                max={100}
                className="input"
                value={filters.minFitScore}
                onChange={(event) => setFilters((current) => ({ ...current, minFitScore: event.target.value }))}
              />
            </label>
            <label className="field">
              <span>Max fit</span>
              <input
                type="number"
                min={0}
                max={100}
                className="input"
                value={filters.maxFitScore}
                onChange={(event) => setFilters((current) => ({ ...current, maxFitScore: event.target.value }))}
              />
            </label>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[color:var(--text-dim)]">
              Approved companies in scope: {candidateData?.meta.totalApproved ?? 0}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={candidateLoading}
              onClick={() => void loadCandidates()}
            >
              {candidateLoading ? "Loading…" : "Apply filters"}
            </button>
          </div>
          {candidateData && (
            <div className="flex flex-wrap gap-2 text-xs">
              <span className="chip chip-ok">{candidateData.meta.eligible} eligible</span>
              <span className="chip chip-neutral">{candidateData.meta.excludedExisting} already in grid</span>
              <span className="chip chip-warn">{candidateData.meta.excludedSnoozed} snoozed</span>
              <span className="chip chip-urgent">{candidateData.meta.excludedSuppressed} suppressed</span>
              <span className="chip chip-warn">{candidateData.meta.excludedDuplicate} in another grid</span>
            </div>
          )}
          <div className="max-h-[26rem] space-y-2 overflow-y-auto pr-1">
            {candidateLoading ? (
              <div className="skeleton h-20 w-full" />
            ) : candidateData && candidateData.candidates.length === 0 ? (
              <p className="text-sm text-[color:var(--text-dim)]">No approved prospects match this scope and filter.</p>
            ) : (
              candidateData?.candidates.map((candidate) => (
                <div key={candidate.prospectId} className="choice-row">
                  <input
                    type="checkbox"
                    disabled={!candidate.eligible}
                    checked={selected.has(candidate.prospectId)}
                    onChange={(event) =>
                      setSelected((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(candidate.prospectId);
                        else next.delete(candidate.prospectId);
                        return next;
                      })
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{candidate.name}</span>
                      <span className="chip chip-neutral">Approved</span>
                      <span className="chip chip-neutral">Fit {candidate.fitScore ?? "—"}</span>
                      {candidate.fitBand && <span className="chip chip-neutral">{candidate.fitBand}</span>}
                    </div>
                    <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                      {segmentLabel(candidate.segmentId)} · {candidate.runAreaText}
                      {candidate.city ? ` · ${candidate.city}` : ""}
                    </div>
                    {candidate.excludedReason && (
                      <div className="mt-1 text-xs text-[color:var(--danger)]">{candidate.excludedReason}</div>
                    )}
                    {candidate.duplicate && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="text-xs text-[color:var(--text-dim)]">
                          {candidate.duplicate.otherGridName} · latest stage:{" "}
                          {candidate.duplicate.latestStageLabel}
                        </span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={movingProspectId === candidate.prospectId}
                          onClick={() => void moveCandidate(candidate.duplicate!, candidate.name)}
                        >
                          {movingProspectId === candidate.prospectId ? "Moving…" : "Move to this grid"}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </Modal>

      <Modal
        open={attemptLead !== null}
        title={`Log attempt — ${attemptLead?.name ?? ""}`}
        subtitle="Attempts are append-only. Enter what happened on the call or email."
        onClose={() => !attemptSaving && setAttemptLead(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" disabled={attemptSaving} onClick={() => setAttemptLead(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-gold" disabled={attemptSaving} onClick={() => void logAttempt()}>
              {attemptSaving ? "Saving…" : "Save attempt"}
            </button>
          </>
        }
      >
        <div className="space-y-3">
          {attemptError && <div className="msg msg-error" role="alert">{attemptError}</div>}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="field">
              <span>Date &amp; time</span>
              <input
                type="datetime-local"
                className="input"
                value={attemptDraft.attemptDate}
                onChange={(event) => setAttemptDraft((current) => ({ ...current, attemptDate: event.target.value }))}
              />
              <span className="text-xs text-[color:var(--text-dim)]">
                Times earlier than the latest stage change are rejected.
              </span>
            </label>
            <label className="field">
              <span>Channel</span>
              <select
                className="input"
                value={attemptDraft.channel}
                onChange={(event) =>
                  setAttemptDraft((current) => ({
                    ...current,
                    channel: event.target.value === "email" ? "email" : "call",
                  }))
                }
              >
                <option value="call">Call</option>
                <option value="email">Email</option>
              </select>
              <span className="text-xs text-[color:var(--text-dim)]">
                Reports count call attempts only.
              </span>
            </label>
          </div>
          <label className="field">
            <span>Outcome</span>
            <select
              className="input"
              value={attemptDraft.outcomeKey}
              onChange={(event) => setAttemptDraft((current) => ({ ...current, outcomeKey: event.target.value }))}
            >
              {outcomes.map((outcome) => (
                <option key={outcome.key} value={outcome.key}>
                  {outcome.label}
                </option>
              ))}
            </select>
            {outcomeByKey(attemptDraft.outcomeKey)?.kind === "snooze" && (
              <span className="text-xs text-[color:var(--text-dim)]">
                Hides this company from grids, discovery, and export for {settings.qualification.snoozeMonths}{" "}
                months. Does not add a do-not-contact suppression.
              </span>
            )}
            {outcomeByKey(attemptDraft.outcomeKey)?.kind === "opt_out" && (
              <span className="text-xs text-[color:var(--color-danger,#b42318)]">
                Immediately hides this company from every grid and sends an opt-out request to the admin queue.
              </span>
            )}
          </label>
          <label className="field">
            <span>Note</span>
            <textarea
              className="input min-h-24"
              value={attemptDraft.note}
              maxLength={2000}
              placeholder="What did they say? Next step or objection."
              onChange={(event) => setAttemptDraft((current) => ({ ...current, note: event.target.value }))}
            />
          </label>
        </div>
      </Modal>

      <Modal
        open={editLead !== null}
        title={`Services & follow-up — ${editLead?.name ?? ""}`}
        subtitle="Service interest is optional; use the follow-up date when a callback is planned."
        onClose={() => !editSaving && setEditLead(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" disabled={editSaving} onClick={() => setEditLead(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-gold" disabled={editSaving} onClick={() => void saveEdit()}>
              {editSaving ? "Saving…" : "Save lead details"}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          {editError && <div className="msg msg-error" role="alert">{editError}</div>}
          <div>
            <div className="eyebrow">Service interest</div>
            <div className="mt-2 grid gap-1 sm:grid-cols-2">
              {settings.qualification.services.map((service) => (
                <label key={service.key} className="choice-row">
                  <input
                    type="checkbox"
                    checked={editDraft.serviceInterestKeys.includes(service.key)}
                    onChange={(event) =>
                      setEditDraft((current) => ({
                        ...current,
                        serviceInterestKeys: event.target.checked
                          ? [...current.serviceInterestKeys, service.key]
                          : current.serviceInterestKeys.filter((key) => key !== service.key),
                      }))
                    }
                  />
                  <span>{service.label}</span>
                </label>
              ))}
            </div>
          </div>
          <label className="field max-w-xs">
            <span>Follow-up date</span>
            <input
              type="date"
              className="input"
              value={editDraft.followUpDate}
              onChange={(event) => setEditDraft((current) => ({ ...current, followUpDate: event.target.value }))}
            />
          </label>
        </div>
      </Modal>

      <Modal
        open={moveLead !== null}
        title={`Move to another grid — ${moveLead?.name ?? ""}`}
        subtitle="Stage, service interest, follow-up date, and call history move with this lead."
        onClose={() => !moveSaving && setMoveLead(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" disabled={moveSaving} onClick={() => setMoveLead(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-gold"
              disabled={moveSaving || !moveTargetId}
              onClick={() => void saveMove()}
            >
              {moveSaving ? "Moving…" : "Move lead"}
            </button>
          </>
        }
      >
        <div className="space-y-3">
          {moveError && <div className="msg msg-error" role="alert">{moveError}</div>}
          <label className="field">
            <span>Target active grid</span>
            <select className="input" value={moveTargetId} onChange={(event) => setMoveTargetId(event.target.value)}>
              <option value="">Choose a grid</option>
              {moveTargets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Modal>

      <Modal
        open={removeLead !== null}
        title={`Remove from this grid — ${removeLead?.name ?? ""}`}
        subtitle="The lead disappears from this grid and releases its company assignment. Call history stays in reports."
        onClose={() => !removeSaving && setRemoveLead(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" disabled={removeSaving} onClick={() => setRemoveLead(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-urgent" disabled={removeSaving} onClick={() => void saveRemove()}>
              {removeSaving ? "Removing…" : "Remove lead"}
            </button>
          </>
        }
      >
        {removeError && <div className="msg msg-error" role="alert">{removeError}</div>}
        <p className="text-sm text-[color:var(--text-dim)]">
          This does not reject or suppress the prospect in the review queue.
        </p>
      </Modal>
    </div>
  );
}
