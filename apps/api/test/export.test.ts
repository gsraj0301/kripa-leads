import { describe, expect, it } from "vitest";
import { buildExportWorkbook, exportFilename } from "../../web/src/export";
import * as XLSX from "@e965/xlsx";
import type { Prospect, Run, Settings } from "@kripa/shared";
import { DEMO_DEFAULTS, FULL_DEFAULTS, QUALIFICATION_DEFAULTS } from "@kripa/shared";

function makeRun(area = "Chennai"): Run {
  return {
    id: "run-1",
    areaText: area,
    resolvedPlaceId: "place-1",
    resolvedLabel: "Chennai, TN, India",
    segmentIds: ["msme"],
    includePreviouslyDelivered: false,
    mode: "demo",
    plan: {},
    segmentsSnapshot: { segments: [] },
    scoringSnapshot: {},
    scoringConfigVersion: 1,
    status: "completed",
    counts: {
      raw: 0,
      valid: 0,
      enriched: 0,
      enrichmentFailures: 0,
      pagesFetched: 0,
      skippedNoWebsite: 0,
      robotsBlocked: 0,
      scored: 0,
      belowFloor: 0,
      notScored: 0,
      qualified: 0,
      rejected: 0,
      exported: 0,
      creditsUsed: 0,
      tokensUsed: 0,
      tokensIn: 0,
      tokensOut: 0,
      extractionCalls: 0,
      extractionFailures: 0,
      quoteFailures: 0,
      quoteChecks: 0,
      countFailures: 0,
      countChecks: 0,
      enrichmentFailureReasons: {},
      droppedDelivered: 0,
      droppedSuppressed: 0,
      droppedSnoozed: 0,
      outsideBoundary: 0,
      enterpriseExcluded: 0,
      invalid: 0,
      duplicatePlaceIds: 0,
      duplicateCompanyKeys: 0,
    },
    queuedAt: null,
    nextAttemptAt: null,
    queueRequiredCredits: null,
    queueAttempts: 0,
    queueLastError: null,
    pausedUntil: null,
    pauseReason: null,
    createdAt: "2026-11-21T10:00:00.000Z",
    updatedAt: "2026-11-21T10:00:00.000Z",
  };
}

function makeSettings(): Settings {
  return {
    segments: [],
    rubrics: {},
    retention: {
      deliveriesMonths: null,
      rejectedProspectsMonths: 12,
      enrichmentTextMonths: 12,
      rawProviderPayloadDays: 90,
      eventsMonths: 12,
      runMetadataMonths: 24,
    },
      discovery: {
      maxResultsPerCategory: 500,
      minIntervalMs: 300,
      dailyCreditBudget: 3000,
      boundaryCreditReserve: 12,
      defaultCountryCode: "in",
      enterpriseFilter: { enabled: true, brands: [], operators: [] },
    },
    enrichment: {
      maxPagesPerProspect: 3,
      pageTimeoutMs: 10000,
      prospectBudgetMs: 60000,
      maxConcurrency: 4,
      maxRedirects: 5,
      maxHtmlBytes: 750000,
      totalTextChars: 30000,
      minUsableTextChars: 400,
      respectRobots: true,
      robotsCacheTtlSeconds: 86400,
      userAgent: "KripaLeadsBot/0.1",
    },
    extraction: {
      enabled: true,
      model: "openai/gpt-oss-120b",
      maxInputChars: 3000,
      pageBudgets: { home: 1000, about: 1200, team: 800, contact: 800, other: 400 },
      maxOutputTokens: 800,
      temperature: 0,
      reasoningEffort: "low",
      timeoutMs: 30000,
      maxRetries: 2,
      minIntervalMs: 10000,
      dailyTokenBudget: 200000,
      runTokenBudget: 140000,
      estimatedTokensPerProspect: 1300,
    },
    scoring: {
      bands: { fit: { low: 40, medium: 60, high: 80 }, contactability: { low: 20, medium: 40, high: 70 } },
      manualResearchBelowContactability: 40,
      roleEmailPrefixes: ["info"],
      publicSector: {
        excludedSuffixes: ["gov.in", "nic.in", "gov"],
        flagSuffixes: ["ac.in", "edu.in"],
        flagNameKeywords: ["Railways", "Ministry", "Municipal Corporation", "Government of"],
        flagPoints: 15,
      },
      largeGroup: { tagId: "large_group", points: 15 },
      confidence: {
        enabled: false,
        weights: { evidenceShare: 60, verifiedTags: 25, pagesFetched: 15 },
        targets: { verifiedTags: 3, pagesFetched: 2 },
        thresholds: { high: 80, medium: 50 },
      },
    },
    exports: { enabled: false },
    planYields: {
      rawPerValid: 1.35,
      enrichedPerValid: 0.56,
      scoredPerEnriched: 0.84,
      aboveFloorPerScored: 0.30,
      observedRuns: 1,
      observedCities: 1,
    },
    narrative: {
      fitBandLabels: { below_floor: "Below the bar", low: "Worth a look", medium: "Good fit", high: "Strong fit" },
      contactabilityBandLabels: { none: "No usable contact", low: "Hard to reach", medium: "Reachable", high: "Easy to reach" },
    },
    demo: DEMO_DEFAULTS,
    full: FULL_DEFAULTS,
    qualification: QUALIFICATION_DEFAULTS,
    configVersion: 1,
    approved: false,
    provisional: true,
    provisionalReason: "pending",
    updatedAt: "2026-11-21T10:00:00.000Z",
    updatedBy: "test",
  } as Settings;
}

function makeProspect(index: number): Prospect {
  return {
    id: `p-${index}`,
    runId: "run-1",
    segmentId: "msme",
    source: "geoapify",
    sourceId: `src-${index}`,
    category: "office.company",
    companyKey: `ck-${index}`,
    name: `Business ${index}`,
    website: `https://business${index}.test/`,
    phone: index % 2 === 0 ? "+919876543210" : null,
    email: index % 3 === 0 ? `info@business${index}.test` : null,
    address: `Address ${index}, Chennai`,
    city: "Chennai",
    state: "Tamil Nadu",
    postcode: "600001",
    latitude: 13.08,
    longitude: 80.27,
    fitScore: index % 100,
    fitBand: index >= 40 ? "low" : "below_floor",
    contactabilityScore: index % 100,
    contactabilityBand: "medium",
    tags: {},
    facts: {},
    raw: {},
    scoreExplain: {},
    needsManualContactResearch: index % 5 === 0,
    provenance: {},
    enrichment: {},
    status: "scored",
    createdAt: "2026-11-21T10:00:00.000Z",
    updatedAt: "2026-11-21T10:00:00.000Z",
  } as Prospect;
}

describe("buildExportWorkbook", () => {
  const run = makeRun();
  const settings = makeSettings();

  it("builds a workbook with zero rows", () => {
    const workbook = buildExportWorkbook([], run, settings);
    expect(workbook.SheetNames).toContain("Prospects");
    expect(workbook.SheetNames).toContain("Sources");
    expect(workbook.SheetNames).toContain("Run Summary");
    const sheet = workbook.Sheets["Prospects"]!;
    expect(sheet["A1"]!.v).toContain("OpenStreetMap");
    // header row + attribution row, no data rows
    expect(sheet["A2"]!.v).toBe("Rank");
  });

  it("builds a workbook with one row", () => {
    const workbook = buildExportWorkbook([makeProspect(1)], run, settings);
    const sheet = workbook.Sheets["Prospects"]!;
    expect(sheet["A3"]!.v).toBe(1); // rank
    expect(sheet["B3"]!.v).toBe("Business 1");
  });

  it("builds a workbook with 500 rows", () => {
    const prospects = Array.from({ length: 500 }, (_, i) => makeProspect(i));
    const workbook = buildExportWorkbook(prospects, run, settings);
    const sheet = workbook.Sheets["Prospects"]!;
    // attribution row 1, header row 2, data rank N at row N+2
    expect(sheet["A502"]!.v).toBe(500);
    const bytes = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
    expect(bytes.byteLength).toBeGreaterThan(0);
  });

  it("exportFilename uses area and date", () => {
    expect(exportFilename(makeRun("Chennai"))).toContain("kripa-leads-chennai");
    expect(exportFilename(makeRun("Chennai"))).toContain("2026-11-21");
  });
});
