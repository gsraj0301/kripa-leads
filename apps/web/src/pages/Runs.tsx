import { useState } from "react";
import { Link } from "react-router-dom";
import { useAppData } from "../context";
import { formatDate, runStatusChipClass, runStatusLabel } from "../helpers";

export function RunsPage() {
  const { runs, refreshRuns } = useAppData();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sorted = [...runs].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  const refresh = async () => {
    setBusy(true);
    setError(null);
    try {
      await refreshRuns();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh runs.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="eyebrow">Lead discovery</div>
          <h1 className="mt-1 text-2xl sm:text-3xl">Runs</h1>
          <p className="mt-1 text-sm text-[color:var(--text-dim)]">
            Every search you have planned or completed.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => void refresh()} disabled={busy}>
            {busy ? "Refreshing…" : "Refresh"}
          </button>
          <Link to="/runs/new" className="btn btn-gold">
            New run
          </Link>
        </div>
      </div>

      {error && (
        <div className="msg msg-error" role="alert">
          {error}
        </div>
      )}

      <section className="card">
        {sorted.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-title">No runs yet</div>
            <p className="empty-state-body">
              Create a plan for a city or area, then start discovery to see a shortlist of businesses.
            </p>
            <Link to="/runs/new" className="btn btn-gold">
              Plan your first run
            </Link>
          </div>
        ) : (
          <ul className="divide-y divide-[color:var(--rule)]">
            {sorted.map((run) => (
              <li key={run.id} className="px-4 py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold">{run.areaText}</h2>
                      <span className={runStatusChipClass(run.status)}>{runStatusLabel(run.status)}</span>
                      <span className="chip chip-neutral">{run.mode === "demo" ? "Demo" : "Full"}</span>
                    </div>
                    <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                      {run.resolvedLabel ?? "Area"} · {formatDate(run.createdAt)}
                    </div>
                    {run.status === "queued" && (
                      <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                        {run.queueRequiredCredits !== null
                          ? `Needs up to ${run.queueRequiredCredits} credits · `
                          : ""}
                        Starts automatically
                        {run.nextAttemptAt ? ` after ${formatDate(run.nextAttemptAt)}` : " when budget is available"}
                        {run.queueLastError ? ` · ${run.queueLastError}` : ""}
                      </div>
                    )}
                    {run.status === "paused" && (
                      <div className="mt-1 text-xs text-[color:var(--text-dim)]">
                        {run.pauseReason ?? "Paused for the daily AI allowance."}
                        {run.pausedUntil ? ` Resumes around ${formatDate(run.pausedUntil)}.` : ""}
                      </div>
                    )}
                  </div>
                  <Link to={`/runs/${run.id}`} className="btn btn-brand btn-sm">
                    Open run
                  </Link>
                </div>

                <div className="mt-3 flex flex-wrap gap-2 text-xs text-[color:var(--text-dim)]">
                  <span className="chip chip-neutral">Found {run.counts.raw}</span>
                  <span className="chip chip-neutral">Scored {run.counts.scored}</span>
                  <span className="chip chip-ok">Qualified {run.counts.qualified}</span>
                  <span className="chip chip-urgent">Rejected {run.counts.rejected}</span>
                  {run.counts.notScored > 0 && (
                    <span className="chip chip-warn">Not assessed {run.counts.notScored}</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
