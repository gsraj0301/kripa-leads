import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS_CONFIG,
  PROVISIONAL_REASON,
  SegmentSchema,
  SettingsConfigSchema,
  SettingsSchema,
  buildSegmentFromTemplate,
  uniqueSegmentId,
} from "@kripa/shared";

describe("default settings", () => {
  it("validates against the settings schema", () => {
    expect(() => SettingsConfigSchema.parse(DEFAULT_SETTINGS_CONFIG)).not.toThrow();
  });

  it("keeps every rubric weight at 100", () => {
    for (const rubric of Object.values(DEFAULT_SETTINGS_CONFIG.rubrics)) {
      const fit =
        rubric.fit.serviceFit + rubric.fit.size + rubric.fit.tenure + rubric.fit.geography;
      const contactability =
        rubric.contactability.reachableChannel +
        rubric.contactability.workingSite +
        rubric.contactability.contactPath +
        rubric.contactability.freshness;
      expect(fit).toBe(100);
      expect(contactability).toBe(100);
    }
  });

  it("ships msme and manufacturers & traders enabled and the ca segment parked", () => {
    const byId = new Map(DEFAULT_SETTINGS_CONFIG.segments.map((segment) => [segment.id, segment]));
    expect(byId.get("msme")?.enabled).toBe(true);
    expect(byId.get("msme")?.fitFloor).toBe(40);
    expect(byId.get("msme")?.categories).toEqual(["office.company", "office.it", "commercial"]);
    expect(byId.get("ca_firm")?.enabled).toBe(false);
    expect(byId.get("manufacturer_distributor")?.enabled).toBe(true);
    expect(byId.get("manufacturer_distributor")?.categories).toEqual([
      "production.factory",
      "commercial.trade",
    ]);
    expect(DEFAULT_SETTINGS_CONFIG.demo.maxCategories).toBe(2);
    expect(DEFAULT_SETTINGS_CONFIG.demo.maxPlaceDetails).toBe(5);
  });

  it("ships the 12 industry verticals with cloned rubrics", () => {
    const expected = [
      "pharma",
      "retail",
      "it_services",
      "healthcare_hospitals",
      "traders",
      "ngos",
      "construction",
      "real_estate",
      "media",
      "finance",
      "insurance",
      "services",
    ];
    for (const id of expected) {
      const segment = DEFAULT_SETTINGS_CONFIG.segments.find((item) => item.id === id);
      expect(segment?.enabled).toBe(true);
      expect(segment?.fitFloor).toBe(40);
      expect(DEFAULT_SETTINGS_CONFIG.rubrics[id]).toBeDefined();
    }
    expect(DEFAULT_SETTINGS_CONFIG.segments).toHaveLength(15);
  });

  it("builds a custom type by cloning a template and normalizing categories", () => {
    const templateSegment = DEFAULT_SETTINGS_CONFIG.segments.find((segment) => segment.id === "msme")!;
    const templateRubric = DEFAULT_SETTINGS_CONFIG.rubrics.msme!;
    const built = buildSegmentFromTemplate({
      label: "Hotels & Hospitality",
      buyer: "Hotels and resorts",
      categories: ["commercial.hotel", " COMMERCIAL.HOTEL ", "commercial.restaurant"],
      templateSegment,
      templateRubric,
      existingIds: ["msme", "hotels_hospitality"],
    });
    expect(built.segment.id).toBe("hotels_hospitality_2");
    expect(built.segment.categories).toEqual(["commercial.hotel", "commercial.restaurant"]);
    expect(built.segment.tags).toEqual(templateSegment.tags);
    expect(built.rubric.serviceFitTagPoints).toEqual(templateRubric.serviceFitTagPoints);
    expect(built.rubric.negativeFlags).not.toBe(templateRubric.negativeFlags);
  });

  it("rejects invalid custom segment ids and Geoapify category keys", () => {
    expect(SegmentSchema.safeParse({ ...DEFAULT_SETTINGS_CONFIG.segments[0], id: "Bad ID" }).success).toBe(false);
    expect(
      SegmentSchema.safeParse({
        ...DEFAULT_SETTINGS_CONFIG.segments[0],
        categories: ["Not A Category"],
      }).success,
    ).toBe(false);
  });

  it("keeps retention aligned with the plan", () => {
    expect(DEFAULT_SETTINGS_CONFIG.retention).toEqual({
      deliveriesMonths: null,
      rejectedProspectsMonths: 12,
      enrichmentTextMonths: 12,
      rawProviderPayloadDays: 90,
      eventsMonths: 12,
      runMetadataMonths: 24,
    });
  });

  it("marks the configuration provisional", () => {
    const settings = SettingsSchema.parse({
      ...DEFAULT_SETTINGS_CONFIG,
      configVersion: 1,
      approved: false,
      provisional: true,
      provisionalReason: PROVISIONAL_REASON,
      updatedAt: new Date().toISOString(),
      updatedBy: "system",
    });
    expect(settings.provisional).toBe(true);
    expect(settings.provisionalReason).toContain("pending Kripa");
  });
});
