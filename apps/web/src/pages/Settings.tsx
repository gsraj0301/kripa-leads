import { useEffect, useState } from "react";
import type { Settings, SettingsConfig, SettingsResponse } from "@kripa/shared";
import { useAppData } from "../context";
import { apiJson, formatDate } from "../helpers";
import { Modal } from "../components/Modal";
import { Link } from "react-router-dom";

type Feedback = { tone: "info" | "ok" | "error"; text: string } | null;

function configOf(settings: Settings): SettingsConfig {
  return {
    segments: settings.segments,
    rubrics: settings.rubrics,
    retention: settings.retention,
    discovery: settings.discovery,
    enrichment: settings.enrichment,
    extraction: settings.extraction,
    scoring: settings.scoring,
    exports: settings.exports,
    planYields: settings.planYields,
    narrative: settings.narrative,
    demo: settings.demo,
    full: settings.full,
  };
}

export function SettingsPage() {
  const { settings, setSettings, me } = useAppData();
  const isAdmin = me.role === "admin";
  const [draft, setDraft] = useState<Settings>(settings);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  if (!isAdmin) {
    return (
      <div className="card mx-auto max-w-xl p-6 text-center">
        <h1 className="text-2xl">Admins only</h1>
        <p className="mt-2 text-sm text-[color:var(--text-dim)]">
          Settings can only be changed by an admin. You can still plan runs and review prospects.
        </p>
        <Link to="/" className="btn btn-gold mt-4">
          Back to dashboard
        </Link>
      </div>
    );
  }

  const dirty = JSON.stringify(configOf(draft)) !== JSON.stringify(configOf(settings));
  const exportsChanged = draft.exports.enabled !== settings.exports.enabled;
  const demoChanged = draft.demo.enabled !== settings.demo.enabled;
  const fullChanged = draft.full.enabled !== settings.full.enabled;

  const setSegmentEnabled = (id: string, enabled: boolean) => {
    setDraft((current) => ({
      ...current,
      segments: current.segments.map((segment) =>
        segment.id === id ? { ...segment, enabled } : segment,
      ),
    }));
  };

  const save = async () => {
    setConfirmOpen(false);
    setSaving("save");
    setFeedback(null);
    try {
      const body = {
        ...configOf(draft),
        note: note.trim() || undefined,
      };
      const response = await apiJson<SettingsResponse>("/api/settings", {
        method: "PUT",
        body: JSON.stringify(body),
      });
      setSettings(response.settings);
      setDraft(response.settings);
      setNote("");
      setFeedback({
        tone: "ok",
        text: "Settings saved. Because the configuration changed, approval was reset — review and approve it again below.",
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not save settings.",
      });
    } finally {
      setSaving(null);
    }
  };

  const approve = async () => {
    setSaving("approve");
    setFeedback(null);
    try {
      const response = await apiJson<SettingsResponse>("/api/settings/approve", {
        method: "POST",
        body: JSON.stringify({ note: note.trim() || undefined }),
      });
      setSettings(response.settings);
      setDraft(response.settings);
      setNote("");
      setFeedback({ tone: "ok", text: "Configuration approved." });
    } catch (error) {
      setFeedback({
        tone: "error",
        text: error instanceof Error ? error.message : "Could not approve the configuration.",
      });
    } finally {
      setSaving(null);
    }
  };

  const demo = draft.demo;
  const full = draft.full;

  return (
    <div className="space-y-6">
      <div>
        <div className="eyebrow">Admin</div>
        <h1 className="mt-1 text-2xl sm:text-3xl">Settings</h1>
        <p className="mt-1 text-sm text-[color:var(--text-dim)]">
          Manage business types, run mode, exports, and budgets. Every change is recorded in the audit log.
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

      <section className="grid gap-3 sm:grid-cols-3">
        <div className="card p-4">
          <div className="eyebrow">Config version</div>
          <div className="mt-1 text-2xl font-semibold">{settings.configVersion}</div>
        </div>
        <div className="card p-4">
          <div className="eyebrow">Status</div>
          <div className="mt-1">
            <span className={settings.approved ? "chip chip-ok" : "chip chip-warn"}>
              {settings.approved ? "Approved" : "Provisional"}
            </span>
          </div>
          {settings.provisionalReason && (
            <p className="mt-1 text-xs text-[color:var(--text-dim)]">{settings.provisionalReason}</p>
          )}
        </div>
        <div className="card p-4">
          <div className="eyebrow">Last updated</div>
          <div className="mt-1 text-sm font-medium">{formatDate(settings.updatedAt)}</div>
          <p className="text-xs text-[color:var(--text-dim)]">by {settings.updatedBy}</p>
        </div>
      </section>

      <section className="card p-5">
        <h2 className="text-lg font-semibold">Business types</h2>
        <p className="mt-1 text-sm text-[color:var(--text-dim)]">
          Turn a business type on or off for new runs. At least one must stay on.
        </p>
        <div className="mt-4 space-y-2">
          {draft.segments.map((segment) => (
            <label key={segment.id} className="choice-row">
              <input
                type="checkbox"
                checked={segment.enabled}
                onChange={(event) => setSegmentEnabled(segment.id, event.target.checked)}
              />
              <span>
                <span className="block font-medium">{segment.label}</span>
                <span className="block text-xs text-[color:var(--text-dim)]">{segment.buyer}</span>
                <span className="mt-1 flex flex-wrap gap-1">
                  {segment.categories.map((category) => (
                    <span
                      key={category}
                      className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[11px] text-[color:var(--text-dim)]"
                    >
                      {category}
                    </span>
                  ))}
                </span>
              </span>
            </label>
          ))}
        </div>
      </section>

      <section className="card p-5">
        <h2 className="text-lg font-semibold">Run modes</h2>
        <p className="mt-1 text-sm text-[color:var(--text-dim)]">
          Full is the default when enabled. Demo stays available as a small option. Each run uses the limits for
          its own mode, even if settings change later.
        </p>
        <label className="choice-row mt-4">
          <input
            type="checkbox"
            checked={draft.full.enabled}
            onChange={(event) =>
              setDraft((current) => ({ ...current, full: { ...current.full, enabled: event.target.checked } }))
            }
          />
          <span>
            <span className="block font-medium">Full runs (Cloudflare Workers Paid plan)</span>
            <span className="block text-xs text-[color:var(--text-dim)]">
              Production-scale discovery with all categories. External requests are capped below the Workers Paid
              per-request limit.
            </span>
          </span>
        </label>
        <div className="mt-3 max-w-xs">
          <label className="field">
            <span>Full external request budget per run</span>
            <input
              type="number"
              min={10}
              max={10000}
              className="input"
              value={full.externalSubrequestBudget}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  full: { ...current.full, externalSubrequestBudget: Number(event.target.value) },
                }))
              }
            />
          </label>
        </div>
        <label className="choice-row mt-4">
          <input
            type="checkbox"
            checked={draft.demo.enabled}
            onChange={(event) =>
              setDraft((current) => ({ ...current, demo: { ...current.demo, enabled: event.target.checked } }))
            }
          />
          <span>
            <span className="block font-medium">Demo runs (Cloudflare Workers Free plan)</span>
            <span className="block text-xs text-[color:var(--text-dim)]">
              Keeps runs small so they stay under the free-plan request limit.
            </span>
          </span>
        </label>
        <p className="mt-2 text-xs text-[color:var(--text-dim)]">
          Current demo limits: {demo.maxCategories} categories, {demo.maxPlaceDetails} place details,{" "}
          {demo.maxWebsites} websites, {demo.maxPagesPerProspect} pages per site, {demo.maxExtractions} AI readings,{" "}
          {demo.externalSubrequestBudget} external requests per run.
        </p>
      </section>

      <section className="card p-5">
        <h2 className="text-lg font-semibold">Excel exports</h2>
        <label className="choice-row mt-3">
          <input
            type="checkbox"
            checked={draft.exports.enabled}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                exports: { ...current.exports, enabled: event.target.checked },
              }))
            }
          />
          <span>
            <span className="block font-medium">Allow Excel export</span>
            <span className="block text-xs text-[color:var(--text-dim)]">
              Admins can download the reviewed prospect sheet. Exporting marks the included businesses as
              delivered, and records the export in the audit log. Keep this aligned with Kripa&apos;s sign-off.
            </span>
          </span>
        </label>
      </section>

      <section className="card p-5">
        <h2 className="text-lg font-semibold">Budgets and limits</h2>
        <p className="mt-1 text-sm text-[color:var(--text-dim)]">
          Most teams can leave these as they are. Changes take effect on new runs.
        </p>
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <label className="field">
            <span>Daily data budget (credits)</span>
            <input
              type="number"
              min={1}
              className="input"
              value={draft.discovery.dailyCreditBudget}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  discovery: {
                    ...current.discovery,
                    dailyCreditBudget: Number(event.target.value),
                  },
                }))
              }
            />
          </label>
          <label className="field">
            <span>Results per category</span>
            <input
              type="number"
              min={1}
              max={500}
              className="input"
              value={draft.discovery.maxResultsPerCategory}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  discovery: {
                    ...current.discovery,
                    maxResultsPerCategory: Number(event.target.value),
                  },
                }))
              }
            />
          </label>
          <label className="field">
            <span>Token budget per run</span>
            <input
              type="number"
              min={1}
              className="input"
              value={draft.extraction.runTokenBudget}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  extraction: {
                    ...current.extraction,
                    runTokenBudget: Number(event.target.value),
                  },
                }))
              }
            />
          </label>
        </div>
      </section>

      <section className="card p-5">
        <label className="field">
          <span>Note for the audit log (optional)</span>
          <input
            className="input"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={500}
            placeholder="For example: enabled exports for the Kripa demo"
          />
        </label>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn btn-gold"
            disabled={!dirty || saving !== null}
            onClick={() => setConfirmOpen(true)}
          >
            {saving === "save" ? "Saving…" : "Save changes"}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={!dirty || saving !== null}
            onClick={() => {
              setDraft(settings);
              setNote("");
              setFeedback(null);
            }}
          >
            Reset
          </button>
          {!settings.approved && (
            <button
              type="button"
              className="btn btn-brand"
              disabled={saving !== null || dirty}
              onClick={() => void approve()}
              title={dirty ? "Save changes first" : undefined}
            >
              {saving === "approve" ? "Approving…" : "Approve configuration"}
            </button>
          )}
        </div>
        {dirty && (
          <p className="mt-2 text-xs text-[color:var(--text-dim)]">
            You have unsaved changes.
          </p>
        )}
      </section>

      <Modal
        open={confirmOpen}
        title="Save these settings?"
        onClose={() => setConfirmOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-gold btn-sm" onClick={() => void save()}>
              Save changes
            </button>
          </div>
        }
      >
        <div className="space-y-2 text-sm text-[color:var(--text-dim)]">
          <p>The configuration version will increase and approval will be reset until an admin approves it again.</p>
          {exportsChanged && (
            <p className="font-medium text-[color:var(--text)]">
              Excel exports will be {draft.exports.enabled ? "enabled" : "disabled"}.
            </p>
          )}
          {fullChanged && (
            <p className="font-medium text-[color:var(--text)]">
              Full runs will be turned {draft.full.enabled ? "on" : "off"}.
              {draft.full.enabled
                ? " Full requires the Cloudflare Workers Paid plan."
                : " Only Demo runs will be available."}
            </p>
          )}
          {demoChanged && (
            <p className="font-medium text-[color:var(--text)]">
              Demo mode will be turned {draft.demo.enabled ? "on" : "off"}.
            </p>
          )}
        </div>
      </Modal>
    </div>
  );
}
