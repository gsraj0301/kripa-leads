import { useEffect, useState } from "react";
import {
  QUALIFICATION_DEFAULTS,
  buildSegmentFromTemplate,
  isValidGeoapifyCategory,
  normalizeGeoapifyCategories,
  parseGeoapifyCategoryInput,
  uniqueSegmentId,
  type Settings,
  type SettingsConfig,
  type SettingsResponse,
} from "@kripa/shared";
import { useAppData } from "../context";
import { apiJson, formatDate } from "../helpers";
import { Modal } from "../components/Modal";
import { Link } from "react-router-dom";

type Feedback = { tone: "info" | "ok" | "error"; text: string } | null;

type BusinessTypeForm = {
  mode: "create" | "edit";
  id: string;
  label: string;
  buyer: string;
  categoriesText: string;
  templateId: string;
  fitFloor: number;
};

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
    qualification: settings.qualification ?? QUALIFICATION_DEFAULTS,
  };
}

function ServiceInterestAdder({
  existingKeys,
  onAdd,
}: {
  existingKeys: string[];
  onAdd: (service: { key: string; label: string }) => void;
}) {
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = () => {
    const normalized = key.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    const cleanLabel = label.trim();
    if (!normalized || !/^[a-z][a-z0-9_]*$/.test(normalized)) {
      setError("Enter a service key like gst or virtual_cfo.");
      return;
    }
    if (existingKeys.includes(normalized)) {
      setError("That service key already exists.");
      return;
    }
    if (!cleanLabel) {
      setError("Enter a service label.");
      return;
    }
    onAdd({ key: normalized, label: cleanLabel });
    setKey("");
    setLabel("");
    setError(null);
  };
  return (
    <div className="mt-3 rounded border border-[color:var(--border)] p-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="field min-w-[9rem]">
          <span>New service key</span>
          <input
            className="input"
            value={key}
            placeholder="virtual_cfo"
            onChange={(event) => setKey(event.target.value)}
          />
        </label>
        <label className="field min-w-[12rem] flex-1">
          <span>New service label</span>
          <input
            className="input"
            value={label}
            placeholder="Virtual CFO"
            onChange={(event) => setLabel(event.target.value)}
          />
        </label>
        <button type="button" className="btn btn-ghost btn-sm" onClick={add}>
          Add service
        </button>
      </div>
      {error && <p className="mt-2 text-xs text-[color:var(--danger)]">{error}</p>}
    </div>
  );
}

export function SettingsPage() {
  const { settings, setSettings, me } = useAppData();
  const isAdmin = me.role === "admin";
  const [draft, setDraft] = useState<Settings>(settings);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [typeForm, setTypeForm] = useState<BusinessTypeForm | null>(null);
  const [typeError, setTypeError] = useState<string | null>(null);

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

  const openCreateType = () => {
    const templateId = draft.segments.find((segment) => segment.id === "msme")?.id ?? draft.segments[0]?.id ?? "";
    setTypeError(null);
    setTypeForm({
      mode: "create",
      id: "",
      label: "",
      buyer: "",
      categoriesText: "",
      templateId,
      fitFloor: draft.segments.find((segment) => segment.id === templateId)?.fitFloor ?? 40,
    });
  };

  const openEditType = (segment: (typeof draft.segments)[number]) => {
    setTypeError(null);
    setTypeForm({
      mode: "edit",
      id: segment.id,
      label: segment.label,
      buyer: segment.buyer,
      categoriesText: segment.categories.join(", "),
      templateId: "msme",
      fitFloor: segment.fitFloor,
    });
  };

  const parsedTypeCategories = typeForm ? parseGeoapifyCategoryInput(typeForm.categoriesText) : [];
  const invalidTypeCategories = typeForm
    ? typeForm.categoriesText
        .split(/[\s,]+/)
        .map((value) => value.trim().toLowerCase())
        .filter((value) => value && !isValidGeoapifyCategory(value))
    : [];
  const previewTypeId = typeForm
    ? typeForm.mode === "create"
      ? uniqueSegmentId(
          typeForm.label,
          draft.segments.map((segment) => segment.id),
        )
      : typeForm.id
    : "";
  const overlappingTypes = typeForm
    ? draft.segments.filter(
        (segment) =>
          segment.id !== previewTypeId &&
          segment.categories.some((category) => parsedTypeCategories.includes(category)),
      )
    : [];

  const saveBusinessType = () => {
    if (!typeForm) return;
    const label = typeForm.label.trim();
    const buyer = typeForm.buyer.trim();
    const categories = normalizeGeoapifyCategories(parsedTypeCategories);
    if (!label) {
      setTypeError("Enter a business type name.");
      return;
    }
    if (!buyer) {
      setTypeError("Describe the businesses this type should find.");
      return;
    }
    if (categories.length === 0) {
      setTypeError("Add at least one Geoapify category key.");
      return;
    }
    if (invalidTypeCategories.length > 0) {
      setTypeError(`Invalid category key: ${invalidTypeCategories[0]}. Use keys like commercial.trade.`);
      return;
    }
    if (typeForm.mode === "create") {
      const templateSegment =
        draft.segments.find((segment) => segment.id === typeForm.templateId) ?? draft.segments[0];
      const templateRubric = templateSegment ? draft.rubrics[templateSegment.id] : undefined;
      if (!templateSegment || !templateRubric) {
        setTypeError("Choose a template with a scoring profile.");
        return;
      }
      try {
        const built = buildSegmentFromTemplate({
          label,
          buyer,
          categories,
          fitFloor: typeForm.fitFloor,
          templateSegment,
          templateRubric,
          existingIds: draft.segments.map((segment) => segment.id),
        });
        setDraft((current) => ({
          ...current,
          segments: [...current.segments, built.segment],
          rubrics: { ...current.rubrics, [built.segment.id]: built.rubric },
        }));
      } catch (error) {
        setTypeError(error instanceof Error ? error.message : "Could not add the business type.");
        return;
      }
    } else {
      setDraft((current) => ({
        ...current,
        segments: current.segments.map((segment) =>
          segment.id === typeForm.id
            ? { ...segment, label, buyer, categories, fitFloor: typeForm.fitFloor }
            : segment,
        ),
      }));
    }
    setTypeForm(null);
    setTypeError(null);
    setFeedback({
      tone: "info",
      text: "Business type updated in this draft. Save changes below to publish it.",
    });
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
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Business types</h2>
            <p className="mt-1 text-sm text-[color:var(--text-dim)]">
              Turn a business type on or off for new runs, or add a custom type from a scoring template. At least
              one must stay on.
            </p>
          </div>
          <button type="button" className="btn btn-gold btn-sm" onClick={openCreateType}>
            Add business type
          </button>
        </div>
        <div className="mt-4 max-h-[30rem] space-y-2 overflow-y-auto pr-1">
          {draft.segments.map((segment) => (
            <div key={segment.id} className="choice-row">
              <input
                type="checkbox"
                aria-label={`Enable ${segment.label}`}
                checked={segment.enabled}
                onChange={(event) => setSegmentEnabled(segment.id, event.target.checked)}
                className="mt-1"
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-2">
                  <span className="font-medium">{segment.label}</span>
                  <span className="font-mono text-[11px] text-[color:var(--text-dim)]">{segment.id}</span>
                  {!segment.enabled && <span className="chip chip-neutral">Disabled</span>}
                </span>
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
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEditType(segment)}>
                Edit
              </button>
            </div>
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
        <h2 className="text-lg font-semibold">Calling outcomes and services</h2>
        <p className="mt-1 text-sm text-[color:var(--text-dim)]">
          Rename outcome labels and manage the services reviewers can tag. Outcome behaviour stays fixed: Not
          interested snoozes a company, and Asked not to contact triggers the admin do-not-contact review.
        </p>
        <div className="mt-4 max-w-xs">
          <label className="field">
            <span>Not-interested snooze (months)</span>
            <input
              type="number"
              min={1}
              max={24}
              className="input"
              value={draft.qualification.snoozeMonths}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  qualification: {
                    ...current.qualification,
                    snoozeMonths: Math.max(1, Math.min(24, Number(event.target.value) || 1)),
                  },
                }))
              }
            />
            <span className="text-xs text-[color:var(--text-dim)]">
              Default 9 months. Keep between 6 and 12 months for normal sales cycles.
            </span>
          </label>
        </div>
        <div className="mt-4 grid gap-2 md:grid-cols-2">
          {draft.qualification.outcomes.map((outcome, index) => (
            <label key={outcome.key} className="field">
              <span>
                {outcome.key} <span className="chip chip-neutral ml-1">{outcome.kind.replace("_", " ")}</span>
              </span>
              <input
                className="input"
                value={outcome.label}
                maxLength={80}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    qualification: {
                      ...current.qualification,
                      outcomes: current.qualification.outcomes.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, label: event.target.value } : item,
                      ),
                    },
                  }))
                }
              />
            </label>
          ))}
        </div>
        <div className="mt-5">
          <div className="eyebrow">Service interests</div>
          <div className="mt-2 space-y-2">
            {draft.qualification.services.map((service, index) => (
              <div key={service.key} className="flex flex-wrap items-end gap-2">
                <label className="field min-w-[10rem] flex-1">
                  <span>Label</span>
                  <input
                    className="input"
                    value={service.label}
                    maxLength={80}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        qualification: {
                          ...current.qualification,
                          services: current.qualification.services.map((item, itemIndex) =>
                            itemIndex === index ? { ...item, label: event.target.value } : item,
                          ),
                        },
                      }))
                    }
                  />
                </label>
                <div className="pb-1 font-mono text-xs text-[color:var(--text-dim)]">{service.key}</div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      qualification: {
                        ...current.qualification,
                        services: current.qualification.services.filter((_, itemIndex) => itemIndex !== index),
                      },
                    }))
                  }
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <ServiceInterestAdder
            existingKeys={draft.qualification.services.map((service) => service.key)}
            onAdd={(service) =>
              setDraft((current) => ({
                ...current,
                qualification: {
                  ...current.qualification,
                  services: [...current.qualification.services, service],
                },
              }))
            }
          />
        </div>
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

      <Modal
        open={typeForm !== null}
        title={typeForm?.mode === "create" ? "Add a business type" : "Edit business type"}
        subtitle="Business types use a cloned tag and scoring profile. Historical runs keep their existing snapshots."
        onClose={() => {
          setTypeForm(null);
          setTypeError(null);
        }}
        wide
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setTypeForm(null);
                setTypeError(null);
              }}
            >
              Cancel
            </button>
            <button type="button" className="btn btn-gold btn-sm" onClick={saveBusinessType}>
              {typeForm?.mode === "create" ? "Add to draft" : "Update draft"}
            </button>
          </div>
        }
      >
        {typeForm && (
          <div className="space-y-4">
            {typeError && (
              <div className="msg msg-error" role="alert">
                {typeError}
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="field">
                <span>Business type name</span>
                <input
                  className="input"
                  value={typeForm.label}
                  onChange={(event) =>
                    setTypeForm((current) => (current ? { ...current, label: event.target.value } : current))
                  }
                  placeholder="For example: Hotels & hospitality"
                  autoFocus
                />
              </label>
              <label className="field">
                <span>Type ID</span>
                <input className="input font-mono" value={previewTypeId} disabled readOnly />
                <span className="mt-1 block text-xs text-[color:var(--text-dim)]">
                  {typeForm.mode === "create"
                    ? "Generated from the name. IDs cannot be changed later."
                    : "IDs are immutable so prior runs stay linked."}
                </span>
              </label>
            </div>
            <label className="field">
              <span>Who is the buyer?</span>
              <input
                className="input"
                value={typeForm.buyer}
                onChange={(event) =>
                  setTypeForm((current) => (current ? { ...current, buyer: event.target.value } : current))
                }
                placeholder="Describe the businesses this type should find"
              />
            </label>
            <label className="field">
              <span>Geoapify category keys</span>
              <textarea
                className="input min-h-[5rem]"
                value={typeForm.categoriesText}
                onChange={(event) =>
                  setTypeForm((current) =>
                    current ? { ...current, categoriesText: event.target.value } : current,
                  )
                }
                placeholder="commercial.hotel, commercial.restaurant"
              />
              <span className="mt-1 block text-xs text-[color:var(--text-dim)]">
                Comma- or space-separated category keys. Matching places are discovered with these categories.
              </span>
            </label>
            {invalidTypeCategories.length > 0 && (
              <div className="msg msg-warn" role="status">
                Invalid keys: {invalidTypeCategories.join(", ")}. Use lowercase Geoapify keys such as
                commercial.trade.
              </div>
            )}
            {typeForm.mode === "create" && (
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="field">
                  <span>Scoring template</span>
                  <select
                    className="input"
                    value={typeForm.templateId}
                    onChange={(event) => {
                      const templateId = event.target.value;
                      const template = draft.segments.find((segment) => segment.id === templateId);
                      setTypeForm((current) =>
                        current
                          ? {
                              ...current,
                              templateId,
                              fitFloor: template?.fitFloor ?? current.fitFloor,
                            }
                          : current,
                      );
                    }}
                  >
                    {draft.segments
                      .filter((segment) => draft.rubrics[segment.id])
                      .map((segment) => (
                        <option key={segment.id} value={segment.id}>
                          {segment.label}
                        </option>
                      ))}
                  </select>
                  <span className="mt-1 block text-xs text-[color:var(--text-dim)]">
                    Clones this type&apos;s tags, weights, and scoring rules for the new type.
                  </span>
                </label>
                <label className="field">
                  <span>Fit floor</span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    className="input"
                    value={typeForm.fitFloor}
                    onChange={(event) =>
                      setTypeForm((current) =>
                        current ? { ...current, fitFloor: Number(event.target.value) } : current,
                      )
                    }
                  />
                </label>
              </div>
            )}
            {typeForm.mode === "edit" && (
              <label className="field max-w-xs">
                <span>Fit floor</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  className="input"
                  value={typeForm.fitFloor}
                  onChange={(event) =>
                    setTypeForm((current) =>
                      current ? { ...current, fitFloor: Number(event.target.value) } : current,
                    )
                  }
                />
              </label>
            )}
            {overlappingTypes.length > 0 && (
              <div className="msg msg-info" role="status">
                Shares category keys with {overlappingTypes.map((segment) => segment.label).join(", ")}. If both
                are selected in a run, the first matching type owns each prospect.
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
