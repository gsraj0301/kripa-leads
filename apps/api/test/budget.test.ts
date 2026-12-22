import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS_CONFIG,
  DEMO_DEFAULTS,
  FULL_DEFAULTS,
  SettingsConfigSchema,
  budgetVerdict,
  defaultRunMode,
  estimateDiscoveryCredits,
  estimateExtractionRun,
  remainingRunRequirement,
  runExecutionRequirement,
  runModeAvailable,
  sanitizeErrorMessage,
  shortfallDetails,
} from "@kripa/shared";

describe("run mode selection", () => {
  it("defaults to Full when both Full and Demo are enabled", () => {
    expect(defaultRunMode({ demo: DEMO_DEFAULTS, full: { enabled: true, externalSubrequestBudget: 9500 } })).toBe(
      "full",
    );
  });

  it("falls back to Demo when only Demo is enabled", () => {
    expect(defaultRunMode({ demo: DEMO_DEFAULTS, full: FULL_DEFAULTS })).toBe("demo");
  });

  it("returns null when no mode is enabled", () => {
    expect(
      defaultRunMode({
        demo: { ...DEMO_DEFAULTS, enabled: false },
        full: FULL_DEFAULTS,
      }),
    ).toBeNull();
  });

  it("checks availability independently per mode", () => {
    const config = {
      demo: { ...DEMO_DEFAULTS, enabled: true },
      full: { ...FULL_DEFAULTS, enabled: false },
    };
    expect(runModeAvailable(config, "demo")).toBe(true);
    expect(runModeAvailable(config, "full")).toBe(false);
  });

  it("keeps Full disabled and bounded by default for legacy settings", () => {
    const { full: _full, ...legacy } = DEFAULT_SETTINGS_CONFIG;
    const parsed = SettingsConfigSchema.parse(legacy);
    expect(parsed.full).toEqual({ enabled: false, externalSubrequestBudget: 9500 });
    expect(DEFAULT_SETTINGS_CONFIG.demo.enabled).toBe(true);
    expect(FULL_DEFAULTS.enabled).toBe(false);
  });
});

describe("budget verdicts", () => {
  const estimate = estimateDiscoveryCredits(4, 20, 12);
  const extraction = estimateExtractionRun({
    categories: 4,
    maxResultsPerCategory: 20,
    runTokenBudget: 140000,
    estimatedTokensPerProspect: 1300,
    minIntervalMs: 10000,
  });

  it("splits planning credits from execution requirements", () => {
    expect(estimate).toEqual({ geocode: 1, boundary: 12, places: 4, details: 80, total: 97 });
    expect(runExecutionRequirement(estimate)).toBe(96);
    expect(remainingRunRequirement(estimate, true)).toBe(96);
    expect(remainingRunRequirement(estimate, false)).toBe(84);
  });

  it("reports shortfall and queue requirement when today's budget is short", () => {
    const verdict = budgetVerdict({
      mode: "full",
      estimate,
      extraction,
      geoapify: { available: 60, resetsAt: "2026-12-23T00:00:00.000Z" },
      groq: { remaining: 50000 },
    });
    expect(verdict.canRunToday).toBe(false);
    expect(verdict.requiredCredits).toBe(97);
    expect(verdict.queuedRequirement).toBe(96);
    expect(verdict.shortfallCredits).toBe(37);
    expect(verdict.ai.mayPauseForTokens).toBe(true);
    expect(verdict.resetsAt).toBe("2026-12-23T00:00:00.000Z");
  });

  it("marks a run as fitting when available credits cover the estimate", () => {
    const verdict = budgetVerdict({
      mode: "full",
      estimate,
      extraction,
      geoapify: { available: 200, resetsAt: "2026-12-23T00:00:00.000Z" },
      groq: { remaining: 200000 },
    });
    expect(verdict.canRunToday).toBe(true);
    expect(verdict.shortfallCredits).toBe(0);
    expect(verdict.ai.mayPauseForTokens).toBe(false);
  });

  it("builds shortfall details from usage snapshot", () => {
    expect(
      shortfallDetails(97, {
        dailyBudget: 3000,
        used: 1200,
        held: 1800,
        available: 0,
        day: "2026-12-22",
        resetsAt: "2026-12-23T00:00:00.000Z",
      }),
    ).toEqual({
      requiredCredits: 97,
      availableCredits: 0,
      shortfallCredits: 97,
      dailyBudget: 3000,
      usedCredits: 1200,
      heldCredits: 1800,
      day: "2026-12-22",
      resetsAt: "2026-12-23T00:00:00.000Z",
    });
  });
});

describe("error sanitization", () => {
  it("redacts secret-like values and trims control characters", () => {
    const cleaned = sanitizeErrorMessage(
      "failed?apiKey=secret123 Authorization: Bearer abc.def gsk_1234567890 \n retry",
    );
    expect(cleaned).not.toContain("secret123");
    expect(cleaned).not.toContain("abc.def");
    expect(cleaned).not.toContain("gsk_1234567890");
    expect(cleaned).not.toContain("\n");
  });
});
