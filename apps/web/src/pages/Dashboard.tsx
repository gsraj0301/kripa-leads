import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { UsageResponse } from "@kripa/shared";
import { useAppData } from "../context";
import { apiJson, formatDate, isRunActive, runStatusChipClass, runStatusLabel } from "../helpers";

export function DashboardPage() {
  const { me, settings, runs } = useAppData();
  const enabledSegments = settings.segments.filter((segment) => segment.enabled);
  const recentRuns = [...runs]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 4);
  const demoEnabled = settings.demo?.enabled ?? false;
  const fullEnabled = settings.full?.enabled ?? false;
  const activeRuns = runs.filter((run) => isRunActive(run.status)).length;
  const [usage, setUsage] = useState<UsageResponse["usage"] | null>(null);
  const [usageError, setUsageError] = useState<string | null>(null);

  const refreshUsage = useCallback(async () => {
    try {
      const body = await apiJson<UsageResponse>("/api/usage");
      setUsage(body.usage);
      setUsageError(null);
    } catch (error) {
      setUsageError(error instanceof Error ? error.message : "Usage is unavailable.");
    }
  }, []);

  useEffect(() => {
    void refreshUsage();
  }, [refreshUsage, runs]);

  const geo = usage?.geoapify ?? null;
  const modeSummary =
    fullEnabled && demoEnabled
      ? "Full (default) + Demo"
      : fullEnabled
        ? "Full"
        : demoEnabled
          ? "Demo"
          : "None enabled";
  const modeDetail =
    fullEnabled && demoEnabled
      ? "Full production runs are the default; Demo remains available."
      : fullEnabled
        ? "Production-scale runs are available."
        : demoEnabled
          ? "Small real sample per run, sized for the free plan."
          : "Enable Full or Demo in Settings.";

  return (
    <div className="space-y-8">
      <section className="page-hero">
        <div>
          <div className="eyebrow">Kripa Associates · Lead discovery</div>
          <h1 className="mt-2">Find businesses worth a conversation.</h1>
          <p className="mt-3 max-w-2xl text-[color:var(--text-dim)]">
            Search a city or area, let the tool read each business&apos;s website, and get a
            shortlist scored on fit and how easy they are to reach. You review and approve every
            lead before exporting. Nothing is sent automatically.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link to="/runs/new" className="btn btn-gold">
              Plan a new run
            </Link>
            <Link to="/runs" className="btn btn-ghost">
              View runs
            </Link>
          </div>
        </div>
        <div className="page-hero-note">
          <div className="eyebrow">Signed in as</div>
          <div className="mt-1 font-medium">{me.actor.email}</div>
          <div className="text-sm text-[color:var(--text-dim)]">
            {me.role === "admin" ? "Admin" : "Reviewer"} · {modeSummary}
          </div>
        </div>
      </section>

      {settings.provisional && (
        <div className="msg msg-warn">
          <div className="text-sm font-semibold">Configuration pending approval</div>
          <p className="mt-1 text-sm">
            {settings.provisionalReason ??
              "Weights, floor, and retention are pending Kripa's approval."}
          </p>
          {me.role === "admin" && (
            <p className="mt-1 text-sm">
              Review and approve it in <Link to="/settings" className="underline">Settings</Link> when ready.
            </p>
          )}
        </div>
      )}

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card p-4">
          <div className="eyebrow">Run modes</div>
          <div className="mt-1 text-xl font-semibold">{modeSummary}</div>
          <p className="mt-1 text-xs text-[color:var(--text-dim)]">{modeDetail}</p>
        </div>
        <div className="card p-4">
          <div className="eyebrow">Business types</div>
          <div className="mt-1 text-xl font-semibold">{enabledSegments.length}</div>
          <p className="mt-1 text-xs text-[color:var(--text-dim)]">
            {enabledSegments.map((segment) => segment.label).join(", ") || "None enabled"}
          </p>
        </div>
        <div className="card p-4">
          <div className="eyebrow">Runs</div>
          <div className="mt-1 text-xl font-semibold">{runs.length}</div>
          <p className="mt-1 text-xs text-[color:var(--text-dim)]">
            {activeRuns > 0 ? `${activeRuns} in progress` : "Nothing running right now"}
          </p>
        </div>
        <div className="card p-4">
          <div className="eyebrow">Data budget today</div>
          <div className="mt-1 text-xl font-semibold tabular-nums">
            {geo ? `${geo.available} left` : settings.discovery.dailyCreditBudget}
          </div>
          <p className="mt-1 text-xs text-[color:var(--text-dim)]">
            {geo
              ? `${geo.used} used · ${geo.held} held of ${geo.dailyBudget} credits.${usage && usage.queuedRuns > 0 ? ` ${usage.queuedRuns} queued for ${formatDate(geo.resetsAt)}.` : ""}`
              : usageError ?? "Credits shared across today's runs."}
          </p>
        </div>
      </section>

      <section className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
        <div className="card">
          <div className="flex items-center justify-between border-b border-[color:var(--rule)] px-4 py-3">
            <h2 className="text-base font-semibold">Recent runs</h2>
            {runs.length > 0 && (
              <Link to="/runs" className="text-xs font-medium text-[color:var(--text-dim)] hover:text-[color:var(--text)]">
                See all runs
              </Link>
            )}
          </div>
          {recentRuns.length === 0 ? (
            <div className="empty-state">
              <div className="empty-state-title">No runs yet</div>
              <p className="empty-state-body">
                Start with a plan: pick an area and business type, then start discovery.
              </p>
              <Link to="/runs/new" className="btn btn-gold">
                Plan your first run
              </Link>
            </div>
          ) : (
            <ul className="divide-y divide-[color:var(--rule)]">
              {recentRuns.map((run) => (
                <li key={run.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div>
                    <div className="font-medium">{run.areaText}</div>
                    <div className="text-xs text-[color:var(--text-dim)]">
                      {run.resolvedLabel ?? "Area"} · {formatDate(run.createdAt)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={runStatusChipClass(run.status)}>{runStatusLabel(run.status)}</span>
                    <span className="chip chip-neutral">{run.mode === "demo" ? "Demo" : "Full"}</span>
                    <Link to={`/runs/${run.id}`} className="btn btn-ghost btn-sm">
                      Open
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card p-4">
          <h2 className="text-base font-semibold">How it works</h2>
          <ol className="mt-3 space-y-3 text-sm text-[color:var(--text-dim)]">
            <li>
              <span className="font-medium text-[color:var(--text)]">1. Plan the run.</span> Choose
              the area and the type of business you want.
            </li>
            <li>
              <span className="font-medium text-[color:var(--text)]">2. The tool searches.</span> It
              finds businesses, checks their own websites, and collects public contact details.
            </li>
            <li>
              <span className="font-medium text-[color:var(--text)]">3. Review the shortlist.</span>{" "}
              Open each lead to see why it fits, then approve or reject it.
            </li>
            <li>
              <span className="font-medium text-[color:var(--text)]">4. Export.</span> Download an
              Excel sheet of reviewed leads. Exporting marks them delivered.
            </li>
          </ol>
          <p className="mt-4 text-xs text-[color:var(--text-dim)]">
            The tool never contacts anyone. Only a person can approve a lead or export the list.
          </p>
        </div>
      </section>

      <details className="card p-4">
        <summary className="cursor-pointer font-semibold">What the two scores mean</summary>
        <div className="mt-3 grid gap-3 text-sm text-[color:var(--text-dim)] sm:grid-cols-2">
          <p>
            <span className="font-medium text-[color:var(--text)]">Fit</span> shows how likely the
            business is to need Kripa&apos;s services, based on what its website says (for example
            GST registration, multiple outlets, manufacturing, exports, or a growing team).
          </p>
          <p>
            <span className="font-medium text-[color:var(--text)]">Contactability</span> shows how
            easy the business is to reach, based on public phone or email, a working website, a
            contact page, and how current the site is.
          </p>
        </div>
        <p className="mt-3 text-xs text-[color:var(--text-dim)]">
          Every score has evidence behind it. Open &ldquo;Why this score&rdquo; on a lead to see the exact
          quote from its website.
        </p>
      </details>
    </div>
  );
}
