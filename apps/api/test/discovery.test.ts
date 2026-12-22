import { describe, expect, it } from "vitest";
import {
  BoundarySchema,
  CreditBudgetError,
  GeoapifyClient,
  boundaryFromGeocodeCandidate,
  candidateFromProperties,
  creditsForPlaces,
  dedupeCandidates,
  estimateDiscoveryCredits,
  estimateExtractionRun,
  geographyForPoint,
  interleaveByCategory,
  isValidCandidate,
  normalizeCompanyKey,
  normalizeBBox,
  partitionByBoundary,
  pointInBBox,
  prioritizeDiscoveryCategories,
  type Boundary,
  type BBox,
  websiteDomain,
} from "@kripa/shared";

function candidate(placeId: string, overrides: Record<string, unknown> = {}) {
  return candidateFromProperties(
    {
      place_id: placeId,
      name: `Business ${placeId}`,
      formatted: "1 Test Street, Chennai",
      city: "Chennai",
      ...overrides,
    },
    null,
    "office.company",
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("company identity", () => {
  it("normalizes websites and prefers domains over phones and names", () => {
    expect(websiteDomain("https://www.Example.com/about")).toBe("example.com");
    expect(
      normalizeCompanyKey({
        placeId: "p1",
        name: "Example",
        city: "Chennai",
        website: "http://www.example.com",
        phone: "+91 44 1234 5678",
      }),
    ).toBe("domain:example.com");
    expect(
      normalizeCompanyKey({
        placeId: "p2",
        name: "Example",
        city: "Chennai",
        website: null,
        phone: "+91 44 1234 5678",
      }),
    ).toBe("phone:914412345678");
  });

  it("dedupes by place id and company key", () => {
    const result = dedupeCandidates([
      candidate("p1", { website: "https://one.example" }),
      candidate("p1", { website: "https://one.example" }),
      candidate("p2", { website: "https://two.example" }),
      candidate("p3", { website: "https://two.example" }),
    ]);
    expect(result.candidates).toHaveLength(2);
    expect(result.duplicatePlaceIds).toBe(1);
    expect(result.duplicateCompanyKeys).toBe(1);
  });

  it("requires a name and one contact channel to be valid", () => {
    expect(isValidCandidate(candidate("p1"))).toBe(false);
    expect(isValidCandidate(candidate("p1", { phone: "+91 44 1234 5678" }))).toBe(true);
    expect(isValidCandidate(candidate("p1", { website: "example.com" }))).toBe(true);
  });
});

describe("credit estimates", () => {
  it("counts places in batches of twenty plus one detail per result", () => {
    expect(creditsForPlaces(0)).toBe(1);
    expect(creditsForPlaces(20)).toBe(1);
    expect(creditsForPlaces(21)).toBe(2);
    expect(estimateDiscoveryCredits(3, 500)).toEqual({
      geocode: 1,
      boundary: 0,
      places: 75,
      details: 1500,
      total: 1576,
    });
  });

  it("reserves boundary credits when no polygon boundary is supplied", () => {
    expect(estimateDiscoveryCredits(2, 500, 12)).toEqual({
      geocode: 1,
      boundary: 12,
      places: 50,
      details: 1000,
      total: 1063,
    });
  });
});

describe("boundary helpers", () => {
  const chennaiBBox: BBox = { lon1: 80.15, lat1: 12.9, lon2: 80.3, lat2: 13.2 };
  const coimbatore = { latitude: 11.0168, longitude: 76.9558 };
  const chennai = { latitude: 13.0827, longitude: 80.2707 };

  it("normalizes object and array bboxes", () => {
    expect(normalizeBBox([80.3, 13.2, 80.15, 12.9])).toEqual(chennaiBBox);
    expect(normalizeBBox(chennaiBBox)).toEqual(chennaiBBox);
    expect(normalizeBBox(null)).toBeNull();
    expect(normalizeBBox({ lon1: "bad", lat1: 13, lon2: 80, lat2: 13 })).toBeNull();
  });

  it("builds a polygon boundary from geocode candidate geometry", () => {
    const boundary = boundaryFromGeocodeCandidate({
      placeId: "chennai",
      label: "Chennai, Tamil Nadu, India",
      geometry: { type: "Polygon", coordinates: [[[80.1, 12.9], [80.3, 12.9], [80.3, 13.2], [80.1, 13.2], [80.1, 12.9]]] },
    });
    expect(boundary?.kind).toBe("polygon");
    expect(boundary?.source).toBe("geocode");
    expect(boundary?.placeId).toBe("chennai");
    expect(boundary?.label).toBe("Chennai, Tamil Nadu, India");
  });

  it("falls back to bbox when geocode candidate has no polygon geometry", () => {
    const boundary = boundaryFromGeocodeCandidate({
      placeId: "chennai",
      label: "Chennai, Tamil Nadu, India",
      bbox: normalizeBBox([80.15, 12.9, 80.3, 13.2]),
      geometry: { type: "Point", coordinates: [80.27, 13.08] },
    });
    expect(boundary?.kind).toBe("bbox");
    expect((boundary as { bbox?: BBox } | null)?.bbox).toEqual(chennaiBBox);
    expect(boundary?.label).toBe("Chennai, Tamil Nadu, India");
  });

  it("keeps points inside the Chennai bbox and rejects Coimbatore", () => {
    expect(geographyForPoint(chennai.latitude, chennai.longitude, { kind: "bbox", source: "geocode", placeId: "chennai", label: null, bbox: chennaiBBox })).toBe("in");
    expect(geographyForPoint(coimbatore.latitude, coimbatore.longitude, { kind: "bbox", source: "geocode", placeId: "chennai", label: null, bbox: chennaiBBox })).toBe("outside");
    expect(geographyForPoint(chennai.latitude, chennai.longitude, null)).toBe("unknown");
    expect(geographyForPoint(null, null, { kind: "bbox", source: "geocode", placeId: "chennai", label: null, bbox: chennaiBBox })).toBe("unknown");
  });

  it("keeps points inside a polygon boundary and rejects outside points", () => {
    const polygon: Boundary = {
      kind: "polygon",
      source: "boundaries_api",
      placeId: "chennai",
      label: "Chennai, Tamil Nadu, India",
      geometry: { type: "Polygon", coordinates: [[[80.1, 12.9], [80.3, 12.9], [80.3, 13.2], [80.1, 13.2], [80.1, 12.9]]] },
    };
    expect(geographyForPoint(chennai.latitude, chennai.longitude, polygon)).toBe("in");
    expect(geographyForPoint(coimbatore.latitude, coimbatore.longitude, polygon)).toBe("outside");
  });

  it("partitions candidates by boundary and keeps unknown coordinates inside", () => {
    const items = [
      { latitude: 13.0827, longitude: 80.2707, name: "Chennai" },
      { latitude: 11.0168, longitude: 76.9558, name: "Coimbatore" },
      { latitude: null, longitude: null, name: "Unknown" },
    ];
    const result = partitionByBoundary(items, { kind: "bbox", source: "geocode", placeId: "chennai", label: null, bbox: chennaiBBox });
    expect(result.inside.map((item) => item.name)).toEqual(["Chennai", "Unknown"]);
    expect(result.outside.map((item) => item.name)).toEqual(["Coimbatore"]);
  });

  it("validates boundary schemas with label", () => {
    const boundary = BoundarySchema.parse({
      kind: "bbox",
      source: "geocode",
      placeId: "chennai",
      label: "Chennai, Tamil Nadu, India",
      bbox: chennaiBBox,
    });
    expect(boundary.label).toBe("Chennai, Tamil Nadu, India");
  });
});

describe("GeoapifyClient", () => {
  it("parses geocode candidates", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        features: [
          {
            properties: {
              place_id: "place-1",
              formatted: "Chennai, Tamil Nadu, India",
              result_type: "city",
              city: "Chennai",
              state: "Tamil Nadu",
              country: "India",
              country_code: "in",
              lat: 13.08,
              lon: 80.27,
              rank: { confidence: 0.95 },
            },
          },
        ],
      })) as typeof fetch;

    const client = new GeoapifyClient({
      apiKey: "test-key",
      fetchImpl,
      minIntervalMs: 0,
      sleep: async () => {},
    });
    const candidates = await client.geocode("Chennai");
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.placeId).toBe("place-1");
    expect(candidates[0]?.confidence).toBe(0.95);
    expect(client.creditsUsed).toBe(1);
  });

  it("selects the exact place boundary and charges per returned polygon", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        features: [
          {
            properties: {
              place_id: "place-1",
              name: "Chennai",
              city: "Chennai",
              formatted: "Chennai, Tamil Nadu, India",
            },
            geometry: { type: "Polygon", coordinates: [[[80.1, 12.9], [80.3, 12.9], [80.3, 13.2], [80.1, 13.2], [80.1, 12.9]]] },
          },
          {
            properties: {
              place_id: "country-1",
              name: "India",
              city: null,
              formatted: "India",
            },
            geometry: { type: "Polygon", coordinates: [[[68, 6], [98, 6], [98, 38], [68, 38], [68, 6]]] },
          },
        ],
      })) as typeof fetch;
    const client = new GeoapifyClient({
      apiKey: "test-key",
      fetchImpl,
      minIntervalMs: 0,
      sleep: async () => {},
    });
    const boundary = await client.placeBoundary("place-1", { label: "Chennai, Tamil Nadu, India" });
    expect((boundary as { properties?: { place_id?: string } })?.properties?.place_id).toBe("place-1");
    expect(client.creditsUsed).toBe(3);
  });

  it("does not fall back to an arbitrary parent boundary", async () => {
    const fetchImpl = (async () =>
      jsonResponse({
        features: [
          {
            properties: {
              place_id: "country-1",
              name: "India",
              city: null,
              formatted: "India",
            },
            geometry: { type: "Polygon", coordinates: [[[68, 6], [98, 6], [98, 38], [68, 38], [68, 6]]] },
          },
        ],
      })) as typeof fetch;
    const client = new GeoapifyClient({
      apiKey: "test-key",
      fetchImpl,
      minIntervalMs: 0,
      sleep: async () => {},
    });
    const boundary = await client.placeBoundary("place-1", { label: "Chennai, Tamil Nadu, India" });
    expect(boundary).toBeNull();
  });

  it("pages places and stops at the requested maximum", async () => {
    let calls = 0;
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      expect(url.searchParams.get("categories")).toBe("office.company");
      calls += 1;
      const offset = Number(url.searchParams.get("offset"));
      const base = offset;
      return jsonResponse({
        features: [0, 1, 2, 3].map((index) => ({
          properties: { place_id: `place-${base + index}`, name: `Business ${base + index}` },
        })),
      });
    }) as typeof fetch;

    const client = new GeoapifyClient({
      apiKey: "test-key",
      fetchImpl,
      minIntervalMs: 0,
      sleep: async () => {},
    });
    const places = await client.searchPlaces("office.company", "place-1", 4);
    expect(places).toHaveLength(4);
    expect(calls).toBe(1);
    expect(client.creditsUsed).toBe(1);
  });

  it("refuses a request that would exceed the credit limit", async () => {
    const fetchImpl = (async () =>
      jsonResponse({ features: [] })) as typeof fetch;
    const client = new GeoapifyClient({
      apiKey: "test-key",
      fetchImpl,
      minIntervalMs: 0,
      creditLimit: 1,
      sleep: async () => {},
    });
    await client.geocode("Chennai");
    await expect(client.geocode("Mumbai")).rejects.toBeInstanceOf(CreditBudgetError);
  });
});

describe("estimateExtractionRun", () => {
  it("caps calls by discovery results and run budget", () => {
    const result = estimateExtractionRun({
      categories: 3,
      maxResultsPerCategory: 40,
      runTokenBudget: 140_000,
      estimatedTokensPerProspect: 1_300,
      minIntervalMs: 10_000,
    });
    expect(result.calls).toBe(Math.min(120, Math.floor(140_000 / 1_300)));
    expect(result.minutes).toBe(Math.ceil(result.calls * 10_000 / 60_000));
    expect(result.tokens).toBe(result.calls * 1_300);
  });

  it("caps at affordable calls below discovery count", () => {
    const result = estimateExtractionRun({
      categories: 3,
      maxResultsPerCategory: 40,
      runTokenBudget: 1_300,
      estimatedTokensPerProspect: 1_300,
      minIntervalMs: 10_000,
    });
    expect(result.calls).toBe(1);
    expect(result.minutes).toBe(1);
  });

  it("returns zero minutes for zero interval", () => {
    const result = estimateExtractionRun({
      categories: 1,
      maxResultsPerCategory: 10,
      runTokenBudget: 1_000_000,
      estimatedTokensPerProspect: 1_300,
      minIntervalMs: 0,
    });
    expect(result.minutes).toBe(0);
  });
});

describe("prioritizeDiscoveryCategories", () => {
  const msme = { id: "msme", categories: ["office.company", "office.it", "commercial"] };
  const manufacturer = {
    id: "manufacturer_distributor",
    categories: ["production.factory", "commercial.trade"],
  };

  it("keeps both manufacturer and trader categories under the demo cap", () => {
    expect(prioritizeDiscoveryCategories([msme, manufacturer], 2)).toEqual([
      "production.factory",
      "commercial.trade",
    ]);
  });

  it("falls back to the selected segments when manufacturers are not selected", () => {
    expect(prioritizeDiscoveryCategories([msme], 2)).toEqual(["office.company", "office.it"]);
  });

  it("returns every unique category in priority order when uncapped", () => {
    expect(prioritizeDiscoveryCategories([msme, manufacturer], Number.POSITIVE_INFINITY)).toEqual([
      "production.factory",
      "commercial.trade",
      "office.company",
      "office.it",
      "commercial",
    ]);
  });
});

describe("interleaveByCategory", () => {
  it("alternates categories so a small detail cap samples both", () => {
    const factories = ["f1", "f2", "f3"].map((value) => ({
      category: "production.factory",
      value,
    }));
    const traders = ["t1", "t2"].map((value) => ({ category: "commercial.trade", value }));
    const ordered = interleaveByCategory(
      [...factories, ...traders],
      ["production.factory", "commercial.trade"],
    );
    expect(ordered.map((entry) => entry.value).slice(0, 5)).toEqual([
      "f1",
      "t1",
      "f2",
      "t2",
      "f3",
    ]);
  });
});
