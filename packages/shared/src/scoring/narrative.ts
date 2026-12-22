import type { ScoreResult, ScoreExplanation, ComponentExplanation } from "./types";
import type { Segment } from "../segment";
import type { ScoringConfig, NarrativeConfig } from "../settings";

export interface NarrativeComponent {
  label: string;
  scoreText: string;
  finding: string;
  meaning: string;
}

export interface WhyReachOutItem {
  label: string;
  benefit: string;
  quote: string | null;
  sourceUrl: string | null;
}

export type Verdict = "reach_out" | "review" | "skip" | "cannot_assess";

export interface ProspectNarrative {
  headline: string;
  verdict: Verdict;
  summary: string;
  whyReachOut: WhyReachOutItem[];
  fit: { label: string; scoreText: string; components: NarrativeComponent[] };
  contact: { label: string; scoreText: string; components: NarrativeComponent[] };
  watchOuts: string[];
  notVerified: string[];
  nextStep: string;
}

const OBSERVATION_LABELS: Record<string, string> = {
  observed_true: "Found on their website",
  observed_false: "Not found on their website",
  not_observable: "Not stated on their website",
};

const COMPONENT_LABELS: Record<string, { label: string; positive: string; negative: string }> = {
  serviceFit: { label: "Services they need", positive: "signals match", negative: "no matching signals" },
  size: { label: "Size of business", positive: "matches our sweet spot", negative: "outside our typical range" },
  tenure: { label: "How established", positive: "well established", negative: "recently started" },
  geography: { label: "Location", positive: "inside the search boundary", negative: "outside the search boundary" },
  reachableChannel: { label: "Phone and email", positive: "reachable", negative: "hard to reach" },
  workingSite: { label: "Website health", positive: "works well", negative: "issues found" },
  contactPath: { label: "Contact options", positive: "easy to contact", negative: "limited contact options" },
  freshness: { label: "Website up to date", positive: "current", negative: "outdated" },
};

function getBandLabel(
  score: number | null,
  band: string | null,
  bandLabels: Record<string, string>,
  floor: number,
): string {
  if (score === null) return "Not scored";
  if (band === null) {
    if (score >= 75) return "Strong";
    if (score >= 50) return "Good";
    if (score >= 25) return "Partial";
    return "Minimal";
  }
  if (band === "below_floor" || band === "excluded") return bandLabels.below_floor ?? "Below the bar";
  if (band === "low") return bandLabels.low ?? "Worth a look";
  if (band === "medium") return bandLabels.medium ?? "Good fit";
  if (band === "high") return bandLabels.high ?? "Strong fit";
  if (band === "none") return bandLabels.none ?? "No usable contact";
  return "Unknown";
}

function humanizeObservation(observation: string): string {
  return OBSERVATION_LABELS[observation] ?? observation;
}

function formatComponent(
  key: string,
  component: ComponentExplanation,
  segment: Segment,
  scoring: ScoringConfig,
  narrative: NarrativeConfig,
): NarrativeComponent {
  const labels = COMPONENT_LABELS[key] ?? { label: key, positive: "present", negative: "missing" };
  const obsLabel =
    key === "geography" && component.observation === "observed_true"
      ? "Map data"
      : humanizeObservation(component.observation);
  const scoreText = `${Math.round(component.points)} of ${Math.round(component.max)} points`;
  const componentPct = component.max > 0 ? Math.round((component.points / component.max) * 100) : 0;
  const bandLabels = key.startsWith("reachable") || key.startsWith("working") || key.startsWith("contact") || key.startsWith("freshness")
    ? narrative.contactabilityBandLabels
    : narrative.fitBandLabels;
  const bandLabel = getBandLabel(componentPct, null, bandLabels, 0);

  return {
    label: labels.label,
    scoreText,
    finding: `${obsLabel} — ${component.reason}`,
    meaning: bandLabel,
  };
}

function buildWhyReachOut(
  tags: ScoreExplanation["tags"],
  segment: Segment,
): WhyReachOutItem[] {
  const items: WhyReachOutItem[] = [];
  for (const tag of tags) {
    if (tag.present && tag.verified && tag.quote) {
      const label = segment.tagLabels?.[tag.id] ?? tag.id;
      const benefit = segment.tagBenefits?.[tag.id] ?? `Relevant for ${label.toLowerCase()}.`;
      items.push({ label, benefit, quote: tag.quote, sourceUrl: tag.sourceUrl ?? null });
    }
  }
  return items;
}

function getVerdict(
  result: ScoreResult,
  explain: ScoreExplanation | { version: 1; reason: string; detail?: string },
  segment: Segment,
): Verdict {
  if (result.fitBand === "excluded") return "skip";
  if (result.fitBand === "below_floor") return "skip";
  if (result.fitScore === null) {
    const reason = "reason" in explain ? explain.reason : "unknown";
    if (reason === "no_usable_text") return "cannot_assess";
    if (reason === "extraction_failed") return "cannot_assess";
    if (reason === "run_token_budget" || reason === "subrequest_limit") return "cannot_assess";
    if (reason === "extraction_disabled") return "cannot_assess";
    if (reason === "no_website") return "cannot_assess";
    return "cannot_assess";
  }
  if (result.fitBand === "low") return "review";
  return "reach_out";
}

function buildNotScoredReason(
  explain: ScoreExplanation | { version: 1; reason: string; detail?: string },
): string {
  if ("reason" in explain) {
    switch (explain.reason) {
      case "no_usable_text":
        return "We couldn't read this website (no readable text). Fit cannot be assessed; phone/email are available if listed.";
      case "no_website":
        return "No website listed. Fit cannot be assessed; phone/email are available if listed.";
      case "extraction_failed":
        return "The AI reading step failed (temporary service limit). Fit cannot be assessed; you can retry.";
      case "run_token_budget":
        return "The AI reading budget for this run was exhausted. Fit cannot be assessed for remaining prospects.";
      case "subrequest_limit":
        return "The run's external-request budget was reached before this prospect could be read. Fit cannot be assessed.";
      case "extraction_disabled":
        return "AI reading is turned off in settings. Fit cannot be assessed.";
      default:
        return `Could not assess fit: ${explain.detail ?? explain.reason}`;
    }
  }
  return "Could not assess fit.";
}

function buildBelowFloorReason(
  explain: ScoreExplanation,
  segment: Segment,
): string {
  const serviceFit = explain.fit.serviceFit;
  if (serviceFit.points === 0) {
    return `No matching service signals found (0 of ${serviceFit.max} points). Below the ${segment.fitFloor} floor.`;
  }
  return `Score ${explain.fit.total} is below the ${segment.fitFloor} floor.`;
}

function buildScoredReason(
  explain: ScoreExplanation,
  segment: Segment,
): string {
  const signals = explain.tags.filter((t) => t.present && t.verified).length;
  const totalTags = explain.tags.length;
  if (signals > 0) {
    return `${signals} of ${totalTags} buying signals verified. Score ${explain.fit.total} — above the ${segment.fitFloor} floor.`;
  }
  return `Score ${explain.fit.total} — above the ${segment.fitFloor} floor but no specific buying signals verified.`;
}

function buildHeadline(verdict: Verdict, fitScore: number | null, fitBand: string | null, contactScore: number | null, contactBand: string | null): string {
  switch (verdict) {
    case "reach_out":
      return "Good prospect — matches what Kripa offers and is easy to reach";
    case "review":
      return "Worth a look — some fit signals, reachable";
    case "skip":
      return fitBand === "excluded" ? "Skip — excluded (directory, defunct, or enterprise brand)" : "Skip — below the fit floor";
    case "cannot_assess":
      return "Cannot assess fit — not enough readable information";
  }
}

function buildNextStep(verdict: Verdict, reason?: string): string {
  switch (verdict) {
    case "reach_out":
      return "Approve and include in the export.";
    case "review":
      return "Check the website or call to confirm fit before approving.";
    case "skip":
      return "Reject or leave below the bar.";
    case "cannot_assess":
      return reason === "extraction_failed" ? "Retry reading this website." : "Open the website and review manually.";
  }
}

function buildWatchOuts(explain: ScoreExplanation): string[] {
  const items: string[] = [];
  for (const flag of explain.fit.negativeFlags) {
    if (flag.applied) {
      if (flag.mode === "exclude") {
        items.push(`Excluded: ${flag.id}`);
      } else {
        items.push(`Deduction applied: ${flag.id} (${flag.points} pts)`);
      }
    }
  }
  if (explain.fit.soloPolicy.applied) {
    items.push(`Solo policy applied: ${explain.fit.soloPolicy.policy}`);
  }
  if (explain.contactability.reachableChannel.points === 0) {
    items.push("No verified phone or email found on website");
  }
  return items;
}

function buildNotVerified(explain: ScoreExplanation, segment: Segment): string[] {
  const items: string[] = [];
  const fit = explain.fit;
  if (fit.size.observation === "not_observable") items.push("Size not stated on website");
  if (fit.tenure.observation === "not_observable") items.push("How long established not stated");
  if (fit.geography.observation === "not_observable") items.push("Location could not be confirmed");
  if (explain.contactability.reachableChannel.points === 0) items.push("No verified phone or email");
  return items;
}

export function buildProspectNarrative(
  result: ScoreResult,
  segment: Segment,
  scoring: ScoringConfig,
  narrative: NarrativeConfig,
  explain: ScoreExplanation | { version: 1; reason: string; detail?: string },
): ProspectNarrative {
  const verdict = getVerdict(result, explain, segment);
  const headline = buildHeadline(verdict, result.fitScore, result.fitBand, result.contactabilityScore, result.contactabilityBand);

  if (verdict === "cannot_assess") {
    const reason = "reason" in explain ? explain.reason : "unknown";
    return {
      headline,
      verdict,
      summary: buildNotScoredReason(explain),
      whyReachOut: [],
      fit: {
        label: "How well they fit",
        scoreText: "Not scored",
        components: [],
      },
      contact: {
        label: "How easy to reach",
        scoreText: "Not scored",
        components: [],
      },
      watchOuts: [],
      notVerified: [],
      nextStep: buildNextStep(verdict, reason),
    };
  }

  let summary = "";
  if (verdict === "skip" && result.fitBand === "below_floor") {
    summary = buildBelowFloorReason(explain as ScoreExplanation, segment);
  } else if (verdict === "reach_out" || verdict === "review") {
    summary = buildScoredReason(explain as ScoreExplanation, segment);
  }

  const whyReachOut = buildWhyReachOut((explain as ScoreExplanation).tags ?? [], segment);

  const fitComponents = ["serviceFit", "size", "tenure", "geography"] as const;
  const contactComponents = ["reachableChannel", "workingSite", "contactPath", "freshness"] as const;

  const fitNarrative = {
    label: "How well they fit",
    scoreText: result.fitScore !== null ? `${result.fitScore} / 100` : "Not scored",
    components: fitComponents.map((key) => formatComponent(key, (explain as ScoreExplanation).fit[key], segment, scoring, narrative)),
  };

  const contactNarrative = {
    label: "How easy to reach",
    scoreText: result.contactabilityScore !== null ? `${result.contactabilityScore} / 100` : "Not scored",
    components: contactComponents.map((key) => formatComponent(key, (explain as ScoreExplanation).contactability[key], segment, scoring, narrative)),
  };

  const watchOuts = buildWatchOuts(explain as ScoreExplanation);
  const notVerified = buildNotVerified(explain as ScoreExplanation, segment);
  const nextStep = buildNextStep(verdict, "reason" in explain ? explain.reason : undefined);

  return {
    headline,
    verdict,
    summary,
    whyReachOut,
    fit: fitNarrative,
    contact: contactNarrative,
    watchOuts,
    notVerified,
    nextStep,
  };
}