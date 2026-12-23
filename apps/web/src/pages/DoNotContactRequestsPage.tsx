import { useCallback, useEffect, useState } from "react";
import type {
  DoNotContactRequest,
  DoNotContactRequestListResponse,
  DoNotContactResolution,
  DoNotContactResolutionResponse,
} from "@kripa/shared";
import { apiJson, formatDate } from "../helpers";
import { Modal } from "../components/Modal";

type Feedback = { tone: "info" | "ok" | "error"; text: string } | null;

export function DoNotContactRequestsPage() {
  const [requests, setRequests] = useState<DoNotContactRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [resolving, setResolving] = useState<{
    request: DoNotContactRequest;
    action: "confirm" | "dismiss";
  } | null>(null);
  const [note, setNote] = useState("");
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const body = await apiJson<DoNotContactRequestListResponse>("/api/do-not-contact-requests");
      setRequests(body.requests);
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not load opt-out requests.",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openResolve = (request: DoNotContactRequest, action: "confirm" | "dismiss") => {
    setResolving({ request, action });
    setNote("");
    setDialogError(null);
  };

  const submitResolution = async () => {
    if (!resolving) return;
    if (resolving.action === "dismiss" && !note.trim()) {
      setDialogError("Enter a note explaining why this opt-out attempt is being dismissed.");
      return;
    }
    setSaving(true);
    setDialogError(null);
    try {
      const body: DoNotContactResolution = {
        action: resolving.action,
        note: note.trim() || undefined,
      };
      await apiJson<DoNotContactResolutionResponse>(
        `/api/do-not-contact-requests/${resolving.request.id}/resolve`,
        { method: "POST", body: JSON.stringify(body) },
      );
      setFeedback({
        tone: "ok",
        text:
          resolving.action === "confirm"
            ? `${resolving.request.name} added to the permanent do-not-contact list.`
            : `Opt-out request for ${resolving.request.name} dismissed; prior grid visibility restored and the attempt is voided for reports.`,
      });
      setResolving(null);
      await load();
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : "Could not resolve the request.");
    } finally {
      setSaving(false);
    }
  };

  const pending = requests.filter((request) => request.status === "pending");
  const resolved = requests.filter((request) => request.status !== "pending");

  return (
    <div className="space-y-6">
      <div>
        <div className="eyebrow">Admin</div>
        <h1 className="mt-1 text-2xl sm:text-3xl">Do-not-contact review</h1>
        <p className="mt-1 max-w-3xl text-sm text-[color:var(--text-dim)]">
          When a caller logs “Asked not to contact”, every grid hides that company and discovery/export pause until
          you resolve the request here. Only an admin can confirm or dismiss.
        </p>
      </div>

      {feedback && (
        <div
          className={`msg ${feedback.tone === "error" ? "msg-error" : feedback.tone === "ok" ? "msg-ok" : "msg-info"}`}
          role={feedback.tone === "error" ? "alert" : "status"}
        >
          {feedback.text}
        </div>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Pending ({pending.length})</h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>
            Refresh
          </button>
        </div>
        {loading ? (
          <div className="skeleton h-36 w-full" />
        ) : pending.length === 0 ? (
          <div className="card p-5 text-sm text-[color:var(--text-dim)]">
            No pending opt-out requests. Every company can be contacted according to normal suppression rules.
          </div>
        ) : (
          pending.map((request) => (
            <article key={request.id} className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-lg font-semibold">{request.name}</h3>
                    <span className="chip chip-urgent">Pending opt-out</span>
                  </div>
                  <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                    Attempt {formatDate(request.attemptDate)} · logged by {request.actorEmail ?? "unknown"} ·{" "}
                    {formatDate(request.createdAt)}
                  </div>
                  {request.note && (
                    <p className="mt-2 whitespace-pre-wrap rounded bg-[var(--surface-2)] p-3 text-sm">
                      “{request.note}”
                    </p>
                  )}
                  <div className="mt-2 space-y-1 text-sm">
                    {request.phone && (
                      <div>
                        Phone: <a className="underline" href={`tel:${request.phone}`}>{request.phone}</a>
                      </div>
                    )}
                    {request.email && (
                      <div>
                        Email: <a className="underline" href={`mailto:${request.email}`}>{request.email}</a>
                      </div>
                    )}
                    {request.website && (
                      <div>
                        Website:{" "}
                        <a className="underline" href={request.website} target="_blank" rel="noreferrer">
                          {request.website}
                        </a>
                      </div>
                    )}
                  </div>
                  <div className="mt-2 text-xs text-[color:var(--text-dim)]">Hidden in:</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {request.memberships.map((membership) => (
                      <span key={membership.gridId} className="chip chip-neutral">
                        {membership.gridName} · {membership.stageLabel}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-urgent btn-sm" onClick={() => openResolve(request, "confirm")}>
                    Confirm do not contact
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => openResolve(request, "dismiss")}>
                    Dismiss request
                  </button>
                </div>
              </div>
            </article>
          ))
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Recently resolved</h2>
        {resolved.length === 0 ? (
          <div className="card p-5 text-sm text-[color:var(--text-dim)]">No resolved requests yet.</div>
        ) : (
          <div className="space-y-2">
            {resolved.slice(0, 50).map((request) => (
              <article key={request.id} className="card p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{request.name}</span>
                  <span className={request.status === "confirmed" ? "chip chip-urgent" : "chip chip-neutral"}>
                    {request.status === "confirmed" ? "Confirmed permanent DNC" : "Dismissed"}
                  </span>
                  <span className="text-xs text-[color:var(--text-dim)]">
                    by {request.resolvedBy ?? "unknown"} · {formatDate(request.resolvedAt)}
                  </span>
                </div>
                {request.resolutionNote && <p className="mt-1 text-sm">{request.resolutionNote}</p>}
                {request.note && (
                  <p className="mt-1 text-xs text-[color:var(--text-dim)]">Original note: {request.note}</p>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      <Modal
        open={resolving !== null}
        title={resolving?.action === "confirm" ? "Confirm do not contact?" : "Dismiss opt-out request"}
        subtitle={resolving?.request.name}
        onClose={() => !saving && setResolving(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" disabled={saving} onClick={() => setResolving(null)}>
              Cancel
            </button>
            <button
              type="button"
              className={resolving?.action === "confirm" ? "btn btn-urgent" : "btn btn-gold"}
              disabled={saving}
              onClick={() => void submitResolution()}
            >
              {saving ? "Saving…" : resolving?.action === "confirm" ? "Confirm permanent DNC" : "Dismiss request"}
            </button>
          </>
        }
      >
        <div className="space-y-3">
          {dialogError && <div className="msg msg-error" role="alert">{dialogError}</div>}
          {resolving?.action === "confirm" ? (
            <p className="text-sm text-[color:var(--text-dim)]">
              This adds {resolving.request.name} to the permanent do-not-contact list. Every grid stays hidden and all
              future discovery and exports skip the company.
            </p>
          ) : (
            <p className="text-sm text-[color:var(--text-dim)]">
              Dismissing voids this opt-out attempt for the calling report, restores the company to its previous grid
              visibility and stage, and allows future discovery/export again. An admin note is required.
            </p>
          )}
          <label className="field">
            <span>{resolving?.action === "confirm" ? "Resolution note (optional)" : "Reason (required)"}</span>
            <textarea
              className="input min-h-24"
              value={note}
              maxLength={1000}
              placeholder={
                resolving?.action === "confirm"
                  ? "e.g. Confirmed on follow-up call"
                  : "e.g. Caller logged the wrong number; owner confirmed no opt-out"
              }
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
        </div>
      </Modal>
    </div>
  );
}
