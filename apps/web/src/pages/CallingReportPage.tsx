import { useCallback, useEffect, useState } from "react";
import type {
  QualificationReport,
  QualificationReportResponse,
  QualificationReportRow,
} from "@kripa/shared";
import { useAppData } from "../context";
import { apiJson, formatDate } from "../helpers";

function defaultDateRange(): { from: string; to: string } {
  const now = new Date();
  const to = now.toISOString().slice(0, 10);
  const start = new Date(`${to}T00:00:00.000Z`);
  start.setUTCDate(start.getUTCDate() - 29);
  return { from: start.toISOString().slice(0, 10), to };
}

function pct(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

function ReportTable({ title, rows }: { title: string; rows: QualificationReportRow[] }) {
  return (
    <section className="card p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-[color:var(--border)] text-xs uppercase tracking-wide text-[color:var(--text-dim)]">
              <th className="py-2 pr-3">Group</th>
              <th className="py-2 pr-3 text-right">Called companies</th>
              <th className="py-2 pr-3 text-right">Interested</th>
              <th className="py-2 pr-3 text-right">Interest rate</th>
              <th className="py-2 text-right">Qualified opportunities</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-[color:var(--border)] last:border-0">
                <td className="py-2 pr-3 font-medium">{row.label}</td>
                <td className="py-2 pr-3 text-right font-mono">{row.called}</td>
                <td className="py-2 pr-3 text-right font-mono">{row.interested}</td>
                <td className="py-2 pr-3 text-right font-mono">{pct(row.interestRate)}</td>
                <td className="py-2 text-right font-mono">{row.qualifiedOpportunities}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function CallingReportPage() {
  const { settings, runs } = useAppData();
  const initial = defaultDateRange();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [runId, setRunId] = useState("");
  const [segmentId, setSegmentId] = useState("");
  const [report, setReport] = useState<QualificationReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ from, to });
      if (runId) params.set("runId", runId);
      if (segmentId) params.set("segmentId", segmentId);
      const body = await apiJson<QualificationReportResponse>(`/api/reports/calling?${params.toString()}`);
      setReport(body.report);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load the calling report.");
    } finally {
      setLoading(false);
    }
  }, [from, to, runId, segmentId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div>
        <div className="eyebrow">Admin</div>
        <h1 className="mt-1 text-2xl sm:text-3xl">Calling calibration report</h1>
        <p className="mt-1 max-w-3xl text-sm text-[color:var(--text-dim)]">
          Compare which fit bands and business types actually produce interest on calls, to calibrate the rubric and
          business-type choices.
        </p>
      </div>

      <div className="card p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end">
          <label className="field">
            <span>From (UTC)</span>
            <input type="date" className="input" value={from} onChange={(event) => setFrom(event.target.value)} />
          </label>
          <label className="field">
            <span>To (UTC)</span>
            <input type="date" className="input" value={to} onChange={(event) => setTo(event.target.value)} />
          </label>
          <label className="field">
            <span>Run</span>
            <select className="input" value={runId} onChange={(event) => setRunId(event.target.value)}>
              <option value="">All runs</option>
              {runs.map((run) => (
                <option key={run.id} value={run.id}>
                  {run.areaText} · {formatDate(run.createdAt)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Business type</span>
            <select className="input" value={segmentId} onChange={(event) => setSegmentId(event.target.value)}>
              <option value="">All business types</option>
              {settings.segments.map((segment) => (
                <option key={segment.id} value={segment.id}>
                  {segment.label}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn-gold" disabled={loading} onClick={() => void load()}>
            {loading ? "Loading…" : "Refresh report"}
          </button>
        </div>
      </div>

      {error && (
        <div className="msg msg-error" role="alert">
          {error}
        </div>
      )}

      {loading && !report ? (
        <div className="skeleton h-48 w-full" />
      ) : report ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="card p-4">
              <div className="eyebrow">Called companies</div>
              <div className="mt-1 text-3xl font-semibold">{report.calledCompanies}</div>
              <div className="mt-1 text-xs text-[color:var(--text-dim)]">Unique companies · call attempts only</div>
            </div>
            <div className="card p-4">
              <div className="eyebrow">Interested</div>
              <div className="mt-1 text-3xl font-semibold">{report.interestedCompanies}</div>
              <div className="mt-1 text-xs text-[color:var(--text-dim)]">Interested or qualified opportunity</div>
            </div>
            <div className="card p-4">
              <div className="eyebrow">Interest rate</div>
              <div className="mt-1 text-3xl font-semibold">{pct(report.interestRate)}</div>
              <div className="mt-1 text-xs text-[color:var(--text-dim)]">Interested ÷ called companies</div>
            </div>
            <div className="card p-4">
              <div className="eyebrow">Qualified opportunities</div>
              <div className="mt-1 text-3xl font-semibold">{report.qualifiedOpportunities}</div>
              <div className="mt-1 text-xs text-[color:var(--text-dim)]">Call outcome “Qualified opportunity”</div>
            </div>
          </div>

          <div className="text-xs text-[color:var(--text-dim)]">
            {report.from} to {report.to} (UTC) · generated {formatDate(report.generatedAt)}
            {report.runId ? ` · run ${report.runId}` : ""}
            {report.segmentId ? ` · business type ${report.segmentId}` : ""}
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <ReportTable title="By fit band" rows={report.byFitBand} />
            <ReportTable title="By business type" rows={report.byBusinessType} />
          </div>

          <div className="msg msg-info text-xs leading-relaxed">
            <strong>How this is calculated.</strong> {report.definition}
          </div>
        </>
      ) : null}
    </div>
  );
}
