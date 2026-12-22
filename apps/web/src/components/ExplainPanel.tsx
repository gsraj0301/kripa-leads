import {
  buildProspectNarrative,
  type Prospect,
  type ScoreExplanation,
  type Settings,
  type Verdict,
} from "@kripa/shared";

function verdictColor(verdict: Verdict): string {
  switch (verdict) {
    case "reach_out":
      return "chip chip-ok";
    case "review":
      return "chip chip-warn";
    case "skip":
      return "chip chip-urgent";
    case "cannot_assess":
      return "chip chip-neutral";
  }
}

function verdictLabel(verdict: Verdict): string {
  switch (verdict) {
    case "reach_out":
      return "Reach out";
    case "review":
      return "Review";
    case "skip":
      return "Skip";
    case "cannot_assess":
      return "Cannot assess";
  }
}

export function ExplainPanel({ prospect, settings }: { prospect: Prospect; settings: Settings }) {
  const segment = settings.segments.find((s) => s.id === prospect.segmentId);
  if (!segment) {
    return <p className="mt-2 text-xs text-[color:var(--text-dim)]">No segment configuration found.</p>;
  }

  const narrative = buildProspectNarrative(
    {
      fitScore: prospect.fitScore,
      fitBand: prospect.fitBand,
      contactabilityScore: prospect.contactabilityScore,
      contactabilityBand: prospect.contactabilityBand,
      status:
        prospect.status === "scored" || prospect.status === "below_floor" || prospect.status === "not_scored"
          ? prospect.status
          : "not_scored",
      needsManualContactResearch: prospect.needsManualContactResearch,
      scoreExplain: prospect.scoreExplain as unknown as ScoreExplanation,
      confidence: null,
    },
    segment,
    settings.scoring,
    settings.narrative,
    prospect.scoreExplain as unknown as ScoreExplanation,
  );

  return (
    <details className="explain">
      <summary className="flex items-center gap-2">
        Why this score
        <span className={verdictColor(narrative.verdict)}>{verdictLabel(narrative.verdict)}</span>
      </summary>
      <div className="explain-body space-y-3 text-sm">
        <p className="text-[color:var(--text)]">{narrative.summary}</p>

        {narrative.whyReachOut.length > 0 && (
          <div>
            <div className="mb-1 font-semibold text-[color:var(--text)]">Why reach out</div>
            <ul className="space-y-1">
              {narrative.whyReachOut.map((item, idx) => (
                <li key={idx} className="text-[color:var(--text-dim)]">
                  <span className="font-medium text-[color:var(--text)]">{item.label}</span>: {item.benefit}
                  {item.quote && (
                    <span className="ml-1 text-[color:var(--text-dim)]">
                      — “{item.quote}”
                      {item.sourceUrl && (
                        <>
                          {" "}
                          (
                          <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="underline">
                            source
                          </a>
                          )
                        </>
                      )}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3">
            <div className="mb-1 font-semibold text-[color:var(--text)]">
              {narrative.fit.label} — {narrative.fit.scoreText}
            </div>
            {narrative.fit.components.map((comp) => (
              <p key={comp.label} className="text-[color:var(--text-dim)]">
                <span className="font-medium text-[color:var(--text)]">{comp.label}</span>: {comp.finding}
                <span className="ml-1">({comp.meaning})</span>
              </p>
            ))}
          </div>

          <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3">
            <div className="mb-1 font-semibold text-[color:var(--text)]">
              {narrative.contact.label} — {narrative.contact.scoreText}
            </div>
            {narrative.contact.components.map((comp) => (
              <p key={comp.label} className="text-[color:var(--text-dim)]">
                <span className="font-medium text-[color:var(--text)]">{comp.label}</span>: {comp.finding}
                <span className="ml-1">({comp.meaning})</span>
              </p>
            ))}
          </div>
        </div>

        {narrative.watchOuts.length > 0 && (
          <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface)] p-3">
            <div className="mb-1 font-semibold text-[color:var(--urgent)]">Watch out for</div>
            <ul className="space-y-1">
              {narrative.watchOuts.map((item, idx) => (
                <li key={idx} className="text-xs text-[color:var(--text-dim)]">
                  • {item}
                </li>
              ))}
            </ul>
          </div>
        )}

        {narrative.notVerified.length > 0 && (
          <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface)] p-3 text-[color:var(--text-dim)]">
            <div className="mb-1 font-semibold text-[color:var(--text)]">What we couldn't verify</div>
            <ul className="space-y-1">
              {narrative.notVerified.map((item, idx) => (
                <li key={idx} className="text-xs">
                  • {item}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="rounded-s border border-[color:var(--rule)] bg-[var(--surface-2)] p-3">
          <div className="font-semibold text-[color:var(--text)]">Next step</div>
          <p className="text-[color:var(--text-dim)]">{narrative.nextStep}</p>
        </div>
      </div>
    </details>
  );
}
