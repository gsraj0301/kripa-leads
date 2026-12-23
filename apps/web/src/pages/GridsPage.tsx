import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Grid, GridListResponse, GridResponse, GridWrite } from "@kripa/shared";
import { useAppData } from "../context";
import { apiJson, formatDate } from "../helpers";
import { Modal } from "../components/Modal";

type Feedback = { tone: "info" | "ok" | "error"; text: string } | null;
type GridDraft = GridWrite & { status: "active" | "archived" };

export function GridsPage() {
  const { settings, me } = useAppData();
  const isAdmin = me.role === "admin";
  const [grids, setGrids] = useState<Grid[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [modal, setModal] = useState<{ mode: "create" | "edit"; gridId?: string } | null>(null);
  const [draft, setDraft] = useState<GridDraft>({
    name: "",
    description: "",
    segmentIds: [],
    reviewerEmails: [],
    status: "active",
  });
  const [reviewersText, setReviewersText] = useState("");
  const [modalError, setModalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const body = await apiJson<GridListResponse>("/api/grids");
      setGrids(body.grids);
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not load calling grids.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    const enabled = settings.segments.filter((segment) => segment.enabled).map((segment) => segment.id);
    setDraft({
      name: "",
      description: "",
      segmentIds: enabled.slice(0, 1),
      reviewerEmails: [],
      status: "active",
    });
    setReviewersText("");
    setModalError(null);
    setModal({ mode: "create" });
  };

  const openEdit = (grid: Grid) => {
    setDraft({
      name: grid.name,
      description: grid.description,
      segmentIds: grid.segmentIds,
      reviewerEmails: grid.reviewerEmails,
      status: grid.status,
    });
    setReviewersText(grid.reviewerEmails.join("\n"));
    setModalError(null);
    setModal({ mode: "edit", gridId: grid.id });
  };

  const saveGrid = async () => {
    const emails = [...new Set(
      reviewersText
        .split(/[\s,;]+/)
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean),
    )];
    if (!draft.name.trim()) {
      setModalError("Enter a grid name.");
      return;
    }
    if (draft.segmentIds.length === 0) {
      setModalError("Choose at least one business type.");
      return;
    }
    if (emails.some((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      setModalError("Reviewer emails must be valid email addresses.");
      return;
    }
    setSaving(true);
    setModalError(null);
    try {
      const body = { ...draft, reviewerEmails: emails, name: draft.name.trim(), description: draft.description.trim() };
      if (modal?.mode === "create") {
        await apiJson<GridResponse>("/api/grids", {
          method: "POST",
          body: JSON.stringify(body),
        });
        setFeedback({ tone: "ok", text: "Calling grid created." });
      } else if (modal?.gridId) {
        await apiJson<GridResponse>(`/api/grids/${modal.gridId}`, {
          method: "PUT",
          body: JSON.stringify(body),
        });
        setFeedback({ tone: "ok", text: "Calling grid updated." });
      }
      setModal(null);
      await load();
    } catch (error) {
      setModalError(error instanceof Error ? error.message : "Could not save the grid.");
    } finally {
      setSaving(false);
    }
  };

  const visibleGrids = grids.filter((grid) => showArchived || grid.status === "active" || isAdmin);
  const segmentLabel = (id: string) => settings.segments.find((segment) => segment.id === id)?.label ?? id;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="eyebrow">Calling</div>
          <h1 className="mt-1 text-2xl sm:text-3xl">Calling grids</h1>
          <p className="mt-1 text-sm text-[color:var(--text-dim)]">
            Focused call lists of approved prospects. Admins add approved prospects; assigned reviewers log every
            attempt and outcome.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            <>
              <label className="flex items-center gap-2 text-xs text-[color:var(--text-dim)]">
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(event) => setShowArchived(event.target.checked)}
                />
                Show archived
              </label>
              <button type="button" className="btn btn-gold" onClick={openCreate}>
                New calling grid
              </button>
            </>
          )}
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

      {loading ? (
        <div className="space-y-3">
          <div className="skeleton h-28 w-full" />
          <div className="skeleton h-28 w-full" />
        </div>
      ) : visibleGrids.length === 0 ? (
        <div className="card p-6 text-center">
          <h2 className="text-lg font-semibold">No calling grids yet</h2>
          <p className="mt-1 text-sm text-[color:var(--text-dim)]">
            {isAdmin
              ? "Create a grid, assign reviewers, then add approved prospects from the review queue."
              : "No active grid is assigned to your email yet. Ask an admin to add you as a reviewer."}
          </p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {visibleGrids.map((grid) => (
            <article key={grid.id} className={`card p-5 ${grid.status === "archived" ? "opacity-70" : ""}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold">{grid.name}</h2>
                    <span className={grid.status === "active" ? "chip chip-ok" : "chip chip-neutral"}>
                      {grid.status === "active" ? "Active" : "Archived"}
                    </span>
                    {grid.pendingDoNotContactCount > 0 && (
                      <span className="chip chip-urgent">
                        {grid.pendingDoNotContactCount} opt-out pending
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-[color:var(--text-dim)]">
                    {grid.description || "No description."}
                  </p>
                </div>
                {isAdmin && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(grid)}>
                    Edit
                  </button>
                )}
              </div>

              <div className="mt-3 flex flex-wrap gap-1">
                {grid.segmentIds.map((id) => (
                  <span key={id} className="chip chip-neutral">
                    {segmentLabel(id)}
                  </span>
                ))}
              </div>

              <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                <div className="rounded bg-[var(--surface-2)] p-2">
                  <div className="font-semibold">{grid.leadCount}</div>
                  <div className="text-[11px] text-[color:var(--text-dim)]">Leads</div>
                </div>
                <div className="rounded bg-[var(--surface-2)] p-2">
                  <div className="font-semibold">{grid.activeLeadCount}</div>
                  <div className="text-[11px] text-[color:var(--text-dim)]">Visible</div>
                </div>
                <div className="rounded bg-[var(--surface-2)] p-2">
                  <div className="font-semibold">{grid.reviewerEmails.length}</div>
                  <div className="text-[11px] text-[color:var(--text-dim)]">Reviewers</div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[color:var(--text-dim)]">
                  Updated {formatDate(grid.updatedAt)}
                </span>
                <Link to={`/grids/${grid.id}`} className="btn btn-gold btn-sm">
                  Open grid
                </Link>
              </div>
            </article>
          ))}
        </div>
      )}

      <Modal
        open={modal !== null}
        title={modal?.mode === "create" ? "New calling grid" : "Edit calling grid"}
        subtitle="Business scope filters which approved prospects can be added."
        onClose={() => !saving && setModal(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" disabled={saving} onClick={() => setModal(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-gold" disabled={saving} onClick={() => void saveGrid()}>
              {saving ? "Saving…" : modal?.mode === "create" ? "Create grid" : "Save changes"}
            </button>
          </>
        }
      >
        <div className="space-y-3">
          {modalError && <div className="msg msg-error" role="alert">{modalError}</div>}
          <label className="field">
            <span>Grid name</span>
            <input
              className="input"
              value={draft.name}
              maxLength={80}
              placeholder="e.g. Chennai manufacturers — August calling"
              onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
            />
          </label>
          <label className="field">
            <span>Description</span>
            <textarea
              className="input min-h-20"
              value={draft.description}
              maxLength={1000}
              placeholder="Calling goal, ownership, or campaign notes"
              onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))}
            />
          </label>
          <div>
            <div className="eyebrow">Business scope</div>
            <div className="mt-2 max-h-52 space-y-1 overflow-y-auto">
              {settings.segments.filter((segment) => segment.enabled).map((segment) => (
                <label key={segment.id} className="choice-row">
                  <input
                    type="checkbox"
                    checked={draft.segmentIds.includes(segment.id)}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        segmentIds: event.target.checked
                          ? [...current.segmentIds, segment.id]
                          : current.segmentIds.filter((id) => id !== segment.id),
                      }))
                    }
                  />
                  <span>
                    <span className="block font-medium">{segment.label}</span>
                    <span className="block font-mono text-[11px] text-[color:var(--text-dim)]">
                      {segment.id}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
          <label className="field">
            <span>Assigned reviewer emails</span>
            <textarea
              className="input min-h-20 font-mono text-xs"
              value={reviewersText}
              placeholder={"reviewer@kripa.tech\nanother@kripa.tech"}
              onChange={(event) => setReviewersText(event.target.value)}
            />
            <span className="text-xs text-[color:var(--text-dim)]">
              Comma or newline separated. Reviewers must sign in through Cloudflare Access with this email.
            </span>
          </label>
          {modal?.mode === "edit" && (
            <label className="field">
              <span>Grid status</span>
              <select
                className="input"
                value={draft.status}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    status: event.target.value === "archived" ? "archived" : "active",
                  }))
                }
              >
                <option value="active">Active</option>
                <option value="archived">Archived (read-only, releases company assignments)</option>
              </select>
              {draft.status === "archived" && (
                <span className="text-xs text-[color:var(--text-dim)]">
                  Archiving keeps history but blocks new attempts. Companies can then be added to another active
                  grid.
                </span>
              )}
            </label>
          )}
        </div>
      </Modal>
    </div>
  );
}
