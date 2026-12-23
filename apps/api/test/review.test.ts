import { describe, expect, it } from "vitest";
import {
  ProspectContactPatchSchema,
  ProspectStatusSchema,
  REVIEWABLE_STATUSES,
  ReviewNoteSchema,
  ReviewProspectSchema,
  nextReviewStatus,
  scoreDerivedStatus,
} from "@kripa/shared";

describe("prospect statuses", () => {
  it("uses qualified for human approval", () => {
    expect(ProspectStatusSchema.parse("qualified")).toBe("qualified");
    expect(ProspectStatusSchema.safeParse("approved").success).toBe(false);
    expect(REVIEWABLE_STATUSES).toContain("qualified");
  });
});

describe("scoreDerivedStatus", () => {
  it("returns not_scored when there is no fit score", () => {
    expect(scoreDerivedStatus(null, null)).toBe("not_scored");
    expect(scoreDerivedStatus(null, "below_floor")).toBe("not_scored");
  });

  it("returns below_floor for below-floor and excluded bands", () => {
    expect(scoreDerivedStatus(30, "below_floor")).toBe("below_floor");
    expect(scoreDerivedStatus(0, "excluded")).toBe("below_floor");
  });

  it("returns scored for scored bands", () => {
    expect(scoreDerivedStatus(55, "low")).toBe("scored");
    expect(scoreDerivedStatus(85, "high")).toBe("scored");
  });
});

describe("nextReviewStatus", () => {
  it("approves reviewed prospects", () => {
    expect(nextReviewStatus("scored", "approve", "scored")).toBe("qualified");
    expect(nextReviewStatus("below_floor", "approve", "below_floor")).toBe("qualified");
    expect(nextReviewStatus("not_scored", "approve", "not_scored")).toBe("qualified");
  });

  it("rejects reviewed prospects", () => {
    expect(nextReviewStatus("scored", "reject", "scored")).toBe("rejected");
    expect(nextReviewStatus("qualified", "reject", "scored")).toBe("rejected");
  });

  it("resets qualified and rejected prospects to their score-derived status", () => {
    expect(nextReviewStatus("qualified", "reset", "scored")).toBe("scored");
    expect(nextReviewStatus("rejected", "reset", "below_floor")).toBe("below_floor");
    expect(nextReviewStatus("rejected", "reset", "not_scored")).toBe("not_scored");
  });

  it("allows a human override from rejected to qualified", () => {
    expect(nextReviewStatus("rejected", "approve", "scored")).toBe("qualified");
  });

  it("refuses transitions from unreviewed statuses", () => {
    expect(nextReviewStatus("raw", "approve", "scored")).toBeNull();
    expect(nextReviewStatus("valid", "reject", "scored")).toBeNull();
    expect(nextReviewStatus("enriched", "reset", "scored")).toBeNull();
  });

  it("refuses resetting a prospect that is not qualified or rejected", () => {
    expect(nextReviewStatus("scored", "reset", "scored")).toBeNull();
    expect(nextReviewStatus("below_floor", "reset", "below_floor")).toBeNull();
  });
});

describe("ProspectContactPatchSchema", () => {
  it("accepts contact fields and a note", () => {
    const parsed = ProspectContactPatchSchema.parse({
      phone: "+91 98765 43210",
      email: "info@example.com",
      website: "https://example.com/",
      needsManualContactResearch: true,
      note: "Called the office",
    });
    expect(parsed.email).toBe("info@example.com");
    expect(parsed.needsManualContactResearch).toBe(true);
  });

  it("accepts nulls to clear a field", () => {
    const parsed = ProspectContactPatchSchema.parse({ phone: null, email: null, website: null });
    expect(parsed.phone).toBeNull();
    expect(parsed.email).toBeNull();
    expect(parsed.website).toBeNull();
  });

  it("rejects an invalid email", () => {
    expect(ProspectContactPatchSchema.safeParse({ email: "not-an-email" }).success).toBe(false);
  });

  it("rejects an invalid website", () => {
    expect(ProspectContactPatchSchema.safeParse({ website: "not a url" }).success).toBe(false);
  });
});

describe("ReviewProspectSchema", () => {
  it("adds cross-run context to a prospect row", () => {
    const now = "2026-11-21T10:00:00.000Z";
    const parsed = ReviewProspectSchema.parse({
      id: "smoke-prospect",
      runId: "smoke-run",
      segmentId: "msme",
      source: "geoapify",
      sourceId: null,
      category: null,
      companyKey: "smoke.example",
      name: "Smoke Example Pvt Ltd",
      website: "https://smoke.example/",
      phone: "+919876543210",
      email: "info@smoke.example",
      address: null,
      city: "Chennai",
      state: null,
      postcode: null,
      latitude: null,
      longitude: null,
      fitScore: 55,
      fitBand: "low",
      contactabilityScore: 70,
      contactabilityBand: "high",
      tags: {},
      facts: {},
      raw: {},
      scoreExplain: {},
      needsManualContactResearch: false,
      provenance: {},
      enrichment: {},
      status: "scored",
      createdAt: now,
      updatedAt: now,
      runAreaText: "Chennai",
      runResolvedLabel: "Chennai, TN, India",
      runMode: "full",
      runStatus: "completed",
      runCreatedAt: now,
    });
    expect(parsed.runAreaText).toBe("Chennai");
    expect(parsed.runMode).toBe("full");
  });
});

describe("ReviewNoteSchema", () => {
  it("defaults to an empty object", () => {
    expect(ReviewNoteSchema.parse({})).toEqual({});
  });

  it("accepts a note", () => {
    expect(ReviewNoteSchema.parse({ note: "Looks good" }).note).toBe("Looks good");
  });
});
