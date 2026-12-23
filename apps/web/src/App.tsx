import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import type { MeResponse, Run, RunListResponse, Settings, SettingsResponse } from "@kripa/shared";
import { AppDataContext, type AppDataValue, useAppData } from "./context";
import { apiJson, runPollMs } from "./helpers";
import { Layout } from "./components/Layout";
import { DashboardPage } from "./pages/Dashboard";
import { NewRunPage } from "./pages/NewRun";
import { RunsPage } from "./pages/Runs";
import { RunDetailPage } from "./pages/RunDetail";
import { SettingsPage } from "./pages/Settings";
import { ReviewPage } from "./pages/ReviewPage";
import { GridsPage } from "./pages/GridsPage";
import { GridDetailPage } from "./pages/GridDetailPage";
import { DoNotContactRequestsPage } from "./pages/DoNotContactRequestsPage";
import { CallingReportPage } from "./pages/CallingReportPage";
import { NotFoundPage } from "./pages/NotFound";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; me: MeResponse; settings: Settings }
  | { status: "error"; message: string };

function AdminRoute({ children }: { children: ReactNode }) {
  const { me } = useAppData();
  if (me.role !== "admin") return <Navigate to="/review" replace />;
  return <>{children}</>;
}

export function App() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [runs, setRuns] = useState<Run[]>([]);

  const refreshRuns = useCallback(async () => {
    const body = await apiJson<RunListResponse>("/api/runs");
    setRuns(body.runs);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const [me, settingsBody] = await Promise.all([
          apiJson<MeResponse>("/api/me"),
          apiJson<SettingsResponse>("/api/settings"),
        ]);
        const runsBody =
          me.role === "admin"
            ? await apiJson<RunListResponse>("/api/runs")
            : { runs: [] };
        if (cancelled) return;
        setRuns(runsBody.runs);
        setState({ status: "ready", me, settings: settingsBody.settings });
      } catch (error) {
        if (cancelled) return;
        setState({
          status: "error",
          message: error instanceof Error ? error.message : "Could not load the app.",
        });
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const pollMs = runPollMs(runs.map((run) => run.status));

  useEffect(() => {
    if (state.status !== "ready" || pollMs === null) return;
    const timer = setInterval(() => {
      void refreshRuns().catch(() => undefined);
    }, pollMs);
    return () => clearInterval(timer);
  }, [state.status, pollMs, refreshRuns]);

  const setSettings = useCallback((settings: Settings) => {
    setState((current) =>
      current.status === "ready" ? { ...current, settings } : current,
    );
  }, []);

  const contextValue = useMemo<AppDataValue | null>(() => {
    if (state.status !== "ready") return null;
    return {
      me: state.me,
      settings: state.settings,
      setSettings,
      runs,
      refreshRuns,
    };
  }, [state, runs, setSettings, refreshRuns]);

  if (state.status === "loading") {
    return (
      <div className="min-h-screen">
        <nav className="navbar">
          <div className="navbar-inner">
            <span className="navbar-brand">
              <span className="navbar-brand-mark">Kripa Leads</span>
              <span className="navbar-brand-desc">Discovery &amp; qualification</span>
            </span>
          </div>
        </nav>
        <main className="wrap page-wrap space-y-4">
          <div className="skeleton skeleton-title" />
          <div className="skeleton skeleton-text" style={{ width: "45%" }} />
          <div className="skeleton skeleton-text" style={{ width: "70%" }} />
          <div className="skeleton skeleton-text" style={{ width: "55%" }} />
        </main>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="min-h-screen">
        <nav className="navbar">
          <div className="navbar-inner">
            <span className="navbar-brand">
              <span className="navbar-brand-mark">Kripa Leads</span>
            </span>
          </div>
        </nav>
        <main className="wrap page-wrap">
          <div className="card mx-auto max-w-xl p-6 text-center">
            <h1 className="text-2xl">We couldn't open the app</h1>
            <p className="mt-2 text-sm text-[color:var(--text-dim)]">{state.message}</p>
            <p className="mt-2 text-sm text-[color:var(--text-dim)]">
              If you were signed out, refresh the page and sign in with Cloudflare Access again.
            </p>
            <button type="button" className="btn btn-gold mt-4" onClick={() => window.location.reload()}>
              Try again
            </button>
          </div>
        </main>
      </div>
    );
  }

  if (!contextValue) return null;

  return (
    <AppDataContext.Provider value={contextValue}>
      <Routes>
        <Route element={<Layout />}>
          <Route
            index
            element={
              <AdminRoute>
                <DashboardPage />
              </AdminRoute>
            }
          />
          <Route path="review" element={<ReviewPage />} />
          <Route path="grids" element={<GridsPage />} />
          <Route path="grids/:id" element={<GridDetailPage />} />
          <Route
            path="do-not-contact-requests"
            element={
              <AdminRoute>
                <DoNotContactRequestsPage />
              </AdminRoute>
            }
          />
          <Route
            path="reports/calling"
            element={
              <AdminRoute>
                <CallingReportPage />
              </AdminRoute>
            }
          />
          <Route
            path="runs"
            element={
              <AdminRoute>
                <RunsPage />
              </AdminRoute>
            }
          />
          <Route
            path="runs/new"
            element={
              <AdminRoute>
                <NewRunPage />
              </AdminRoute>
            }
          />
          <Route
            path="runs/:id"
            element={
              <AdminRoute>
                <RunDetailPage />
              </AdminRoute>
            }
          />
          <Route
            path="settings"
            element={
              <AdminRoute>
                <SettingsPage />
              </AdminRoute>
            }
          />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </AppDataContext.Provider>
  );
}
