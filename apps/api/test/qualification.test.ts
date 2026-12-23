import { describe, expect, it } from "vitest";
import {
  QUALIFICATION_DEFAULTS,
  QualificationConfigSchema,
  addMonthsIso,
  attemptOutcomes,
  isAttemptOutcome,
  isPositiveOutcome,
  isValidDateOnly,
  outcomeKind,
  qualificationOutcome,
} from "@kripa/shared";

describe("qualification configuration", () => {
  it("accepts the seeded defaults", () => {
    expect(QualificationConfigSchema.safeParse(QUALIFICATION_DEFAULTS).success).toBe(true);
    expect(QUALIFICATION_DEFAULTS.snoozeMonths).toBe(9);
    expect(QUALIFICATION_DEFAULTS.services.length).toBeGreaterThan(0);
  });

  it("rejects a missing required outcome", () => {
    const result = QualificationConfigSchema.safeParse({
      ...QUALIFICATION_DEFAULTS,
      outcomes: QUALIFICATION_DEFAULTS.outcomes.filter((o) => o.key !== "asked_not_to_contact"),
    });
    expect(result.success).toBe(false);
  });

  it("rejects changing the kind of a required outcome", () => {
    const result = QualificationConfigSchema.safeParse({
      ...QUALIFICATION_DEFAULTS,
      outcomes: QUALIFICATION_DEFAULTS.outcomes.map((o) =>
        o.key === "interested" ? { ...o, kind: "neutral" } : o,
      ),
    });
    expect(result.success).toBe(false);
  });

  it("rejects duplicate outcome and service keys", () => {
    expect(
      QualificationConfigSchema.safeParse({
        ...QUALIFICATION_DEFAULTS,
        outcomes: [...QUALIFICATION_DEFAULTS.outcomes, QUALIFICATION_DEFAULTS.outcomes[0]],
      }).success,
    ).toBe(false);
    expect(
      QualificationConfigSchema.safeParse({
        ...QUALIFICATION_DEFAULTS,
        services: [
          { key: "gst", label: "GST" },
          { key: "gst", label: "GST again" },
        ],
      }).success,
    ).toBe(false);
  });

  it("enforces snooze month bounds", () => {
    expect(
      QualificationConfigSchema.safeParse({ ...QUALIFICATION_DEFAULTS, snoozeMonths: 0 }).success,
    ).toBe(false);
    expect(
      QualificationConfigSchema.safeParse({ ...QUALIFICATION_DEFAULTS, snoozeMonths: 25 }).success,
    ).toBe(false);
  });
});

describe("qualification helpers", () => {
  it("looks up outcomes and kinds", () => {
    expect(qualificationOutcome(QUALIFICATION_DEFAULTS, "interested")?.label).toBe("Interested");
    expect(outcomeKind(QUALIFICATION_DEFAULTS, "asked_not_to_contact")).toBe("opt_out");
    expect(qualificationOutcome(QUALIFICATION_DEFAULTS, "missing")).toBeNull();
    expect(outcomeKind(QUALIFICATION_DEFAULTS, null)).toBeNull();
  });

  it("keeps the initial outcome out of attempt choices", () => {
    expect(isAttemptOutcome(QUALIFICATION_DEFAULTS, "not_contacted")).toBe(false);
    expect(isAttemptOutcome(QUALIFICATION_DEFAULTS, "no_response")).toBe(true);
    const keys = attemptOutcomes(QUALIFICATION_DEFAULTS).map((o) => o.key);
    expect(keys).not.toContain("not_contacted");
    expect(keys).toContain("qualified_opportunity");
    expect(isPositiveOutcome("interested")).toBe(true);
    expect(isPositiveOutcome("no_response")).toBe(false);
  });

  it("adds months with month-end clamping", () => {
    expect(addMonthsIso(new Date("2026-01-31T12:00:00.000Z"), 1)).toBe(
      "2026-02-28T12:00:00.000Z",
    );
    expect(addMonthsIso(new Date("2024-01-31T00:00:00.000Z"), 1)).toBe(
      "2024-02-29T00:00:00.000Z",
    );
    expect(addMonthsIso(new Date("2026-12-15T01:02:03.000Z"), 9)).toBe(
      "2027-09-15T01:02:03.000Z",
    );
  });

  it("validates date-only strings", () => {
    expect(isValidDateOnly("2026-12-23")).toBe(true);
    expect(isValidDateOnly("2024-02-29")).toBe(true);
    expect(isValidDateOnly("2026-02-29")).toBe(false);
    expect(isValidDateOnly("2026-13-01")).toBe(false);
    expect(isValidDateOnly("2026-12-23T10:00:00Z")).toBe(false);
  });
});
