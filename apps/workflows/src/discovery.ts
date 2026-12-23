import {
  CreditBudgetError,
  GeoapifyClient,
  GeoapifyError,
  candidateFromProperties,
  companyKeyOf,
  dedupeCandidates,
  geographyForPoint,
  isEnterpriseCandidate,
  isValidCandidate,
  interleaveByCategory,
  nextUtcReset,
  prioritizeDiscoveryCategories,
  BoundarySchema,
  partitionByBoundary,
  type Boundary,
  type DiscoveryCandidate,
  type RunCounts,
  type Segment,
} from "@kripa/shared";
import {
  ensureBudgetDay,
  ensureSettings,
  getDeliveredCompanyKeys,
  getGeoapifyDailyUsage,
  getRunBudgetHold,
  getRun,
  getSnoozedKeys,
  getSuppressedKeys,
  insertEvent,
  insertProspects,
  recordRunGeoapifySpend,
  updateRunCounts,
  type ProspectInsert,
} from "@kripa/db";

export interface DiscoveryEnv {
  DB: D1Database;
  GEOAPIFY_API_KEY?: string;
}

export interface DiscoveryOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  maxCategories?: number;
  maxPlaceDetails?: number;
}

export interface DiscoveryResult extends RunCounts {
  detailsFailures: number;
}

function selectedSegments(runSegmentsSnapshot: unknown, settingsSegments: Segment[]): Segment[] {
  if (
    runSegmentsSnapshot &&
    typeof runSegmentsSnapshot === "object" &&
    Array.isArray((runSegmentsSnapshot as { segments?: unknown }).segments)
  ) {
    return (runSegmentsSnapshot as { segments: Segment[] }).segments;
  }
  return settingsSegments;
}

function provenanceFor(candidate: DiscoveryCandidate, retrievedAt: string) {
  const sourceUrl = `https://api.geoapify.com/v2/place-details?id=${encodeURIComponent(candidate.placeId)}`;
  const entry = (kind: "verified" = "verified") => ({
    source: "geoapify",
    source_url: sourceUrl,
    retrieved_at: retrievedAt,
    kind,
  });
  const provenance: Record<string, unknown> = {};
  if (candidate.name) provenance.name = entry();
  if (candidate.address) provenance.address = entry();
  if (candidate.city) provenance.city = entry();
  if (candidate.state) provenance.state = entry();
  if (candidate.postcode) provenance.postcode = entry();
  if (candidate.website) provenance.website = entry();
  if (candidate.phone) provenance.phone = entry();
  if (candidate.email) provenance.email = entry();
  if (candidate.latitude !== null) provenance.latitude = entry();
  if (candidate.longitude !== null) provenance.longitude = entry();
  return provenance;
}

function factsFor(candidate: DiscoveryCandidate): Record<string, unknown> {
  const place = candidate.raw.place;
  return {
    placeId: candidate.placeId,
    category: candidate.category,
    categories: place.categories ?? null,
    openingHours: place.opening_hours ?? null,
    brand: place.brand ?? null,
    operator: place.operator ?? null,
  };
}

export async function discoverRun(
  env: DiscoveryEnv,
  runId: string,
  options: DiscoveryOptions = {},
): Promise<DiscoveryResult> {
  const run = await getRun(env.DB, runId);
  if (!run) throw new Error(`Run ${runId} not found.`);
  if (!run.resolvedPlaceId) throw new Error("Run has no resolved area place id.");

  const apiKey = env.GEOAPIFY_API_KEY?.trim();
  if (!apiKey) throw new Error("GEOAPIFY_API_KEY is not configured.");

  const settings = await ensureSettings(env.DB);
  const segments = selectedSegments(run.segmentsSnapshot, settings.segments).filter(
    (segment) => run.segmentIds.includes(segment.id) && segment.enabled,
  );
  if (segments.length === 0) throw new Error("No enabled segment selected for this run.");

  const categoryToSegment = new Map<string, string>();
  for (const segment of segments) {
    for (const category of segment.categories) {
      if (!categoryToSegment.has(category)) categoryToSegment.set(category, segment.id);
    }
  }
  const categories = prioritizeDiscoveryCategories(
    segments,
    options.maxCategories ?? Number.POSITIVE_INFINITY,
  );

  const now = options.now ?? (() => new Date());
  const today = now().toISOString().slice(0, 10);
  const hold = await getRunBudgetHold(env.DB, runId);
  let ledgerDay = today;
  let creditLimit: number;
  if (hold) {
    ledgerDay = hold.day;
    creditLimit = hold.amount;
  } else {
    await ensureBudgetDay(env.DB, today, {
      seedCurrentDay: today === new Date().toISOString().slice(0, 10),
      now: now(),
    });
    const usage = await getGeoapifyDailyUsage(env.DB, {
      day: today,
      dailyBudget: settings.discovery.dailyCreditBudget,
      resetsAt: nextUtcReset(now()),
    });
    creditLimit = usage.available;
  }
  if (creditLimit <= 0) {
    throw new Error(
      `Daily Geoapify budget is exhausted or fully held for other runs (${settings.discovery.dailyCreditBudget} daily limit).`,
    );
  }

  const client = new GeoapifyClient({
    apiKey,
    fetchImpl: options.fetchImpl,
    sleep: options.sleep,
    now: options.now ? () => options.now!().getTime() : undefined,
    minIntervalMs: settings.discovery.minIntervalMs,
    creditLimit,
  });
  let recordedCredits = 0;
  const flushCredits = async () => {
    const delta = client.creditsUsed - recordedCredits;
    if (delta <= 0) return;
    await recordRunGeoapifySpend(env.DB, {
      runId,
      day: ledgerDay,
      amount: delta,
      now: now(),
    });
    recordedCredits = client.creditsUsed;
  };

  const places = new Map<string, { properties: Record<string, unknown>; category: string }>();
  const detailsFailures: string[] = [];
  const candidates: DiscoveryCandidate[] = [];
  let detailsFetched = 0;

  try {
    for (const category of categories) {
      const found = await client.searchPlaces(
        category,
        run.resolvedPlaceId,
        settings.discovery.maxResultsPerCategory,
      );
      await flushCredits();
      for (const properties of found) {
        const placeId =
          typeof properties.place_id === "string" ? properties.place_id.trim() : "";
        if (!placeId || places.has(placeId)) continue;
        places.set(placeId, { properties, category });
      }
    }

    for (const { properties, category } of interleaveByCategory(places.values(), categories)) {
      if (options.maxPlaceDetails !== undefined && detailsFetched >= options.maxPlaceDetails) {
        break;
      }
      const placeId = String(properties.place_id);
      let details: Record<string, unknown> | null = null;
      try {
        details = await client.placeDetails(placeId);
        detailsFetched += 1;
      } catch (error) {
        if (error instanceof CreditBudgetError) throw error;
        if (error instanceof GeoapifyError && error.status === 404) {
          detailsFailures.push(`${placeId}: not found`);
        } else {
          detailsFailures.push(`${placeId}: ${error instanceof Error ? error.message : String(error)}`);
        }
      } finally {
        await flushCredits();
      }
      candidates.push(candidateFromProperties(properties, details, category));
    }
  } finally {
    await flushCredits();
  }

  const deduped = dedupeCandidates(candidates);
  const keys = deduped.candidates.map(companyKeyOf);
  const delivered = run.includePreviouslyDelivered
    ? new Set<string>()
    : await getDeliveredCompanyKeys(env.DB, keys);
  const suppressed = await getSuppressedKeys(env.DB, keys);
  const snoozed = await getSnoozedKeys(env.DB, keys, now().toISOString());

  const kept = deduped.candidates.filter(
    (candidate) =>
      !delivered.has(companyKeyOf(candidate)) &&
      !suppressed.has(companyKeyOf(candidate)) &&
      !snoozed.has(companyKeyOf(candidate)),
  );
  const droppedDelivered = deduped.candidates.filter((candidate) =>
    delivered.has(companyKeyOf(candidate)),
  ).length;
  const droppedSuppressed = deduped.candidates.filter((candidate) =>
    suppressed.has(companyKeyOf(candidate)),
  ).length;
  const droppedSnoozed = deduped.candidates.filter((candidate) =>
    snoozed.has(companyKeyOf(candidate)),
  ).length;
  const plan = run.plan as { boundary?: unknown; planningCredits?: number } | null;
  const boundaryResult = BoundarySchema.safeParse(plan?.boundary);
  const boundary = boundaryResult.success ? boundaryResult.data : null;
  const { inside: insideBoundary, outside: outsideBoundaryCandidates } = partitionByBoundary(kept, boundary);
  const outsideBoundary = outsideBoundaryCandidates.length;
  const planningCredits = typeof plan?.planningCredits === "number" ? Math.max(0, Math.trunc(plan.planningCredits)) : 0;
  const enterpriseFilter = settings.discovery.enterpriseFilter;
  const enterpriseExcludedCandidates = insideBoundary.filter((candidate) =>
    isEnterpriseCandidate(candidate, enterpriseFilter),
  );
  const enterpriseExcluded = enterpriseExcludedCandidates.length;
  const filtered = insideBoundary.filter((candidate) => !isEnterpriseCandidate(candidate, enterpriseFilter));
  const retrievedAt = now().toISOString();

  const inserts: ProspectInsert[] = [];
  let valid = 0;
  let invalid = 0;

  for (const candidate of filtered) {
    if (!candidate.name?.trim()) {
      invalid += 1;
      continue;
    }
    const segmentId = categoryToSegment.get(candidate.category);
    if (!segmentId) continue;
    const hasChannel = isValidCandidate(candidate);
    if (hasChannel) valid += 1;
    else invalid += 1;

    inserts.push({
      runId,
      segmentId,
      source: "geoapify",
      sourceId: candidate.placeId,
      category: candidate.category,
      companyKey: companyKeyOf(candidate),
      name: candidate.name,
      website: candidate.website,
      phone: candidate.phone,
      email: candidate.email,
      address: candidate.address,
      city: candidate.city,
      state: candidate.state,
      postcode: candidate.postcode,
      latitude: candidate.latitude,
      longitude: candidate.longitude,
      facts: factsFor(candidate),
      raw: candidate.raw,
      provenance: provenanceFor(candidate, retrievedAt),
      status: hasChannel ? "valid" : "raw",
    });
  }

  for (let start = 0; start < inserts.length; start += 50) {
    await insertProspects(env.DB, inserts.slice(start, start + 50));
  }

  const counts: RunCounts = {
    raw: filtered.length,
    enterpriseExcluded,
    valid,
    enriched: 0,
    enrichmentFailures: 0,
    pagesFetched: 0,
    skippedNoWebsite: 0,
    robotsBlocked: 0,
    scored: 0,
    notScored: 0,
    belowFloor: 0,
    qualified: 0,
    rejected: 0,
    exported: 0,
    creditsUsed: client.creditsUsed + planningCredits,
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
    droppedDelivered,
    droppedSuppressed,
    droppedSnoozed,
    outsideBoundary,
    invalid,
    duplicatePlaceIds: deduped.duplicatePlaceIds,
    duplicateCompanyKeys: deduped.duplicateCompanyKeys,
  };

  await updateRunCounts(env.DB, runId, counts);
  await insertEvent(env.DB, {
    runId,
    eventType: "run_discovered",
    payload: {
      ...counts,
      requests: client.requests,
      categories,
      outsideBoundaryNames: outsideBoundaryCandidates
        .map((candidate) => candidate.name)
        .filter((name): name is string => Boolean(name))
        .slice(0, 50),
      enterpriseExcludedNames: enterpriseExcludedCandidates
        .map((candidate) => candidate.name)
        .filter((name): name is string => Boolean(name))
        .slice(0, 50),
      detailsFailures: detailsFailures.slice(0, 20),
    },
  });

  return { ...counts, detailsFailures: detailsFailures.length };
}
