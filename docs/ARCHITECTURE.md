# Kripa Leads — System Architecture

> Last updated: 2026-12-23

## Overview

Kripa Leads is a lead generation platform for Kripa Associates (CA firm in India). It searches Geoapify for businesses matching target business types (MSME, Manufacturers & Traders, and 12 industry verticals, plus admin-created custom types), enriches them via website scraping + LLM extraction, scores them against segment-specific rubrics, and exports qualified leads to Excel for sales follow-up.

Deployed on Cloudflare Workers (Paid plan for production with Demo and Full run modes) with a D1 database, Workers Workflows for long-running tasks, a Cron Trigger for queued runs, and Cloudflare Access for auth. Handed over to Kripa Associates on 2026-12-23 for live lead discovery and qualification; Cloudflare Access One-time PIN sign-in is active and verified for `rgoutham@kripa.tech`.

---

## High-Level Data Flow

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         USER INTERACTION (Web UI)                           │
│  1. Select area → Geocode → pick place → choose segment(s) → set mode      │
│  2. Review run config (estimate credits, tokens, time)                     │
│  3. Reserve daily credits or queue; Demo ≤45 / Full ≤9,500 subrequests      │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                         RUN CREATION (apps/api/routes/runs.ts)              │
│  - Validate segments, compute estimate (Geoapify credits + tokens)         │
│  - Atomic daily credit reservation; block shortfall or queue for next UTC  │
│  - Defer boundary lookup when queued so credits are charged at execution   │
│  - Store run.plan + mode snapshot; events: run_planned / run_queued        │
└─────────────────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                    WORKFLOW: LeadRunWorkflow (apps/workflows/src/index.ts)  │
│  Runs as Durable Object (LEAD_RUN_WORKFLOW), step.do for each phase        │
│  Budget: Demo ≤45, Full ≤9,500 default external subrequests per instance   │
└─────────────────────────────────────────────────────────────────────────────┘
          │                    │                       │
          ▼                    ▼                       ▼
    ┌───────────┐       ┌───────────┐           ┌───────────┐
    │ DISCOVERY │       │ ENRICHMENT│           │  SCORING  │
    │ (steps)   │       │ (steps)   │           │ (steps)   │
    └───────────┘       └───────────┘           └───────────┘
          │                    │                       │
          ▼                    ▼                       ▼
    Geoapify search     Fetch pages          LLM extract →
    + Place details     + code facts         Score (rubric)
    → prospects         → enrichment         → confidence
    → run_discovered    → enriched           → scored
```

---

## Core Components

### 1. API Layer (`apps/api/src/`)

| Route | Purpose | Auth |
|-------|---------|------|
| `GET /api/health` | Public health check | None |
| `POST /api/geocode` | Search places via Geoapify | `requireActor` + `requireAdmin` |
| `POST /api/runs` | Create run plan | `requireActor` + `requireAdmin` |
| `GET /api/runs` | List runs | `requireActor` + `requireAdmin` |
| `GET /api/runs/:id` | Get run details | `requireActor` + `requireAdmin` |
| `POST /api/runs/:id/start` | Start planned/queued run via Workflow (`run_started`) | `requireActor` + `requireAdmin` |
| `POST /api/runs/:id/cancel` | Cancel a queued or planned run | `requireActor` + `requireAdmin` |
| `GET /api/runs/:id/prospects` | Prospects with filters | `requireActor` + `requireAdmin` |
| `GET /api/review/prospects` | Cross-run review queue (reviewable statuses, manual flag) | `requireActor` |
| `PATCH /api/runs/:id/prospects/:id` | Edit contact info / research flag | `requireActor` |
| `POST /api/runs/:id/prospects/:id/:action` | Approve/reject/reset (reject writes suppress list) | `requireActor` + `requireAdmin` |
| `GET /api/runs/:id/events` | Run event history; prospect-scoped for reviewers | `requireActor` (full run admin-only) |
| `POST /api/runs/:id/export` | Record export + deliveries, mark run exported | `requireActor` + `requireAdmin` + `exports.enabled` |
| `GET /api/me` | Current actor, role, and Access logout URL | `requireActor` |
| `GET /api/usage` | Live UTC-day Geoapify credit ledger, holds, and queue state | `requireActor` + `requireAdmin` |
| `GET /api/segments` | Enabled segments | `requireActor` |
| `GET /api/settings` | Get settings | `requireActor` |
| `PUT /api/settings` | Update settings (admin) | `requireActor` + `requireAdmin` |
| `POST /api/settings/approve` | Approve settings config (admin) | `requireActor` + `requireAdmin` |
| `GET/POST /api/grids` | List accessible grids / create active grid | `requireActor` / admin |
| `GET/PUT /api/grids/:id` | Grid detail / edit, reviewers, status | `requireActor` (assigned/admin) / admin |
| `GET /api/grids/:id/leads` | Grid leads, filters, attempts/history | `requireActor` (assigned/admin) |
| `POST /api/grids/:id/candidates` | Eligible Approved candidates with duplicate conflict details | admin |
| `POST /api/grids/:id/leads/bulk` | Bulk add eligible Approved candidates | admin |
| `PATCH /api/grids/:id/leads/:leadId` | Service interests, follow-up date (optimistic concurrency) | assigned/admin |
| `POST /api/grids/:id/leads/:leadId/attempts` | Append call/email attempt; snooze or opt-out effects | assigned/admin |
| `DELETE /api/grids/:id/leads/:leadId` | Remove lead from grid (retains history) | admin |
| `POST /api/grids/:id/leads/:leadId/move` | Move lead preserving history; blocks active conflicts | admin |
| `GET /api/do-not-contact-requests` | Opt-out request queue | `requireActor` + `requireAdmin` |
| `POST /api/do-not-contact-requests/:id/resolve` | Confirm permanent DNC or dismiss with note restoring stage | admin |
| `GET /api/reports/calling` | Calling calibration report by fit band/business type | admin |

**Auth:** Cloudflare Access JWT (`Cf-Access-Jwt-Assertion` header) → `requireActor` middleware validates via remote JWKS, sets `actor = { email, mode: "access" }`. Dev bypass via `AUTH_DEV_BYPASS=true` + `ENVIRONMENT=development`. `requireAdmin` allows only emails in `ADMIN_EMAILS` (lowercase match); local dev bypass actor is admin when `ENVIRONMENT=development`. Security headers (`nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`) are applied to every response.

### 2. Shared Types & Logic (`packages/shared/`)

| Module | Responsibility |
|--------|----------------|
| `boundary.ts` | `Boundary` schema (bbox/polygon), `geographyForPoint`, `pointInGeometry`, `partitionByBoundary` |
| `discovery.ts` | `GeoapifyClient` (geocode, placeBoundary, searchPlaces, placeDetails), credit estimation, candidate models |
| `scoring/score.ts` | `scoreProspect` → fit/contactability scores, bands, negative flags, public-sector/large-group flags, **confidence** |
| `scoring/narrative.ts` | `buildProspectNarrative` → human-readable fit/contact components, verdict, watch-outs |
| `scoring/types.ts` | `ScoreResult`, `ScoreExplanation`, `ComponentExplanation`, `ConfidenceExplanation` |
| `enrichment/*` | Page fetch, text extraction, code facts (GSTIN, CIN), LLM extraction |
| `extraction/quotes.ts` | `isValidQuote`, `quoteAppearsInText` quality gates |
| `extraction/process.ts` | `extractProspect` → tags + counts, per-tag quote verification, failure diagnostics |
| `settings.ts` | Zod schemas for all settings (segments, rubrics, discovery, enrichment, extraction, scoring, exports, narrative, demo, full, qualification) |
| `qualification.ts` | Calling outcome keys/kinds, service interests, snooze helpers, attempt/positive helpers, candidate filters |
| `budget.ts` | UTC reset helpers, mode selection, budget verdicts, usage schemas |
| `segment.ts` | Segment schema, Geoapify category validation, category parsing, slug/unique ID helpers, `buildSegmentFromTemplate` support (tags, categories, rubric weights, tagStrength, pageRestrictedTags, soloPolicy) |
| `run.ts` | `Run`, `RunCounts` (including `droppedSnoozed`), `RunSchema` |
| `prospect.ts` | `Prospect`, `Tag` schemas |
| `errors.ts` | `GeoapifyError`, `CreditBudgetError`, `SubrequestBudgetExceeded`, `GroqQuotaError`, `HttpError`, `sanitizeErrorMessage`, `createBudgetedFetch` |

### 3. Database (`packages/db/`)

**Tables:**
- `settings` (id=1, config_json, config_version, approved, provisional, provisional_reason)
- `runs` (id, area_text, resolved_place_id, resolved_label, segment_ids, include_previously_delivered, mode, plan_json, segments_snapshot_json, scoring_snapshot_json, scoring_config_version, status, counts_json, queue metadata, pause metadata, created_at, updated_at)
- `daily_budget_ledger` (UTC date, spent credits, backfill/version metadata)
- `run_budget_holds` (run_id, reserved credits, state, timestamps)
- `prospects` (id, run_id, segment_id, company_key, name, website, phone, email, address, city, state, postcode, latitude, longitude, fit_score, fit_band, contactability_score, contactability_band, tags_json, facts_json, score_explain_json, needs_manual_contact_research, provenance_json, enrichment_json, status, created_at, updated_at)
- `deliveries` (company_key, name, domain, first_run_id, first_delivered_at, last_delivered_at, export_count)
- `events` (id, run_id, prospect_id, event_type, payload_json, actor_email, created_at)
- `exports` (id, run_id, row_count, filename, filters_json, actor_email, created_at)
- `do_not_contact` (company_key, reason, requested_at, requested_by, expires_at)
- `qualification_grids` (id, name, description, segment_ids, reviewer_emails, status, counts, timestamps)
- `qualification_grid_reviewers` (grid_id, email)
- `qualification_grid_prospects` (id, grid_id, run_id, prospect_id, company_key, active_company_key nullable unique while active, stage_key, hidden/reason, service_interest_keys, follow_up_date, attempts_count, revision, removed metadata, timestamps)
- `qualification_grid_attempts` (id, grid_id, grid_lead_id, prospect_id, channel, outcome_key, attempt_date, note, voided metadata, actor, created_at)
- `prospect_snoozes` (company_key, snoozed_until, source grid/lead/attempt, timestamps)
- `do_not_contact_requests` (id, grid_id, grid_lead_id, prospect_id, company_key, attempt_id, previous_stage_key/changed_at, status, resolution metadata, requested_at)

**Queries (`packages/db/src/queries/`):** CRUD + `summarizeEnrichment`, `summarizeScoring`, `summarizeGroqUsage`, ledger seeding, reservation/release/spend, queue FIFO helpers, `getDeliveredCompanyKeys`, `getSuppressedKeys`, `getSnoozedKeys`, `getNextProspectForExtraction`, `markProspectNotScored`, `updateProspectScore`, `insertEvent`, `listProspectsForReview`, `listProspectsByRun`, `updateRunCounts`, `updateRunStatus`; `grids.ts` provides grid/reviewer CRUD, candidate filtering and duplicate conflict booleans, bulk/move/remove/metadata updates, atomic attempts with optimistic concurrency and snooze/opt-out effects, DNC request resolution/stage restoration, review membership removal, and calling report aggregation.

### 4. Workflows (`apps/workflows/src/`)

`LeadRunWorkflow` extends `WorkflowEntrypoint`. Runs as `LeadRunWorkflow` binding.

**Steps:**
1. `load-run-config` → settings, mode/enrichment config, run snapshot
2. `discover` → deferred boundary lookup if needed, `discoverRun` (Geoapify search + place details, dedupe, outside-boundary filter, enterprise filter) → `run_discovered` event
3. `enrich` (batched) → `enrichBatch` (fetch pages, extract text, extract code facts, LLM extract tags/counts) → `enrichment_completed` events
4. `score` (loop) → `scoreNextProspect` (LLM extraction → merge code tags → score) → `prospect_scored` events
5. `finalize` → `finalizeScoringCounts`, `emitQuoteWarningIfNeeded` → `run_completed` / `run_failed`

**Budget:** Mode-specific cap wraps the workflow instance fetch (`Demo` 45, `Full` `externalSubrequestBudget` default 9,500). Paid steps use no automatic retries. A hold reserves UTC-day Geoapify credits; actual spend is flushed progressively. Budget errors release the hold and fail the run with an actionable reason. Groq quota pauses use `step.sleep` until the next UTC reset. The API's per-minute Cron scheduler reserves and starts queued runs FIFO, at most one per tick.

### 5. Web UI (`apps/web/`)

React 18 + React Router 6 + Vite 5 + Tailwind SPA; static assets served by the Worker. Pages live in `apps/web/src/pages/`, shared chrome in `apps/web/src/components/` (`Layout`, `Modal`, `ExplainPanel`), auth/content context in `context.tsx`.

**Routed pages:**
- **Dashboard** `/` — admin-only fleet status, signed-in role, live day budget/credits/queue, provisional-config notice, recent runs, and scoring explanation entry point.
- **New run** `/runs/new` — admin-only three-step wizard: area geocode → searchable/scrollable business-type picker (empty selection by default, select all/clear, overlapping-category warning) → run mode (`demo`/`full`) or Full default with today's budget check, shortfall details, AI pause notice, and explicit queue-for-next-reset option.
- **Runs** `/runs` — admin-only all runs with status, queue/pause metadata, and counts; start/view/export actions.
- **Run detail** `/runs/:id` — admin-only: start confirmation, staged progress (discover → enrich → score → complete), queued/paused/cancelled/failed states, live usage, run warnings, queue/resume timing, cancel action, run summary, not-assessed reasons, technical details, prospect review cards, inline contact editor, approve/reject/reset controls, "Why this score" explain panel, per-prospect event history, export preview, and Excel download.
- **Review** `/review` — shared cross-run review queue (reviewer landing page): scored/below-bar/not-assessed/approved/rejected prospects with run context, contact editing, research-flag toggle, evidence explain panel, and prospect history. Admin-only approve/reject/reset controls are hidden from reviewers and enforced server-side.
- **Grids** `/grids` — admin grid creation/edit/archive, scoped enabled business types, reviewer email assignment; reviewers see active grids assigned to them.
- **Grid detail** `/grids/:id` — assigned/admin append-only attempt logging, stale-conflict recovery, service interests/follow-up edit, history; admin candidate filters, bulk add, duplicate-grid conflict move, move/remove.
- **Do-not-contact requests** `/do-not-contact-requests` — admin-only pending/resolved opt-out queue; confirm writes permanent suppression, dismiss requires note and restores prior stage/voids attempt.
- **Calling report** `/reports/calling` — admin-only calibration by fit band and business type (unique called companies, interested, qualified opportunities, interest rates; call attempts only, voided excluded).
- **Settings** `/settings` — admin only; hidden from reviewer navigation. Enable/disable business types, add/edit custom types cloned from a template (immutable generated IDs, validated Geoapify categories, fit floor), calling snooze months/outcome labels/service interests, Demo config, Full enablement and external-subrequest budget, Excel exports, daily credit budget, approval status, and audit notes. Protected server-side by `requireAdmin`.
- **Not found** — fallback route.

**Key components:** `ExplainPanel` — per-component breakdown (serviceFit, size, tenure, geography, contactability sub-components), verified tags with quotes, watch-outs, not-verified items. `export.ts` builds the client XLSX workbook with attribution, provenance, raw quotes, and summary sheet.

**State:** typed `LoadState` (loading/ready/error), role-conditional `Run[]` (empty for reviewers; admin-only page routes redirect reviewers to `/review`), `GeocodeCandidate[]`, review prospects/events, actor/role/logout URL from `/api/me`.

---

## Scoring Engine Detail

### Fit Components (sum ≤ 100)

| Component | Weight (msme) | Logic |
|-----------|---------------|-------|
| `serviceFit` | 50 | Sum of verified strong tags × tagPoints; weak tags × 0.5 |
| `size` | 25 | `headcount` (0/8/15/10/4) + `offices` (0/6/10) |
| `tenure` | 15 | `founded` (0/5/8) + `teamPage` (7 if present+verified) |
| `geography` | 10 | `in`=10, `adjacent`=5, `outside`/`unknown`=0 |

**Negative flags** (rubric.negativeFlags):
- `directory_aggregator`, `defunct` → mode=exclude (fit=0)
- `franchise` → deduct 30
- `enterprise_brand` → deduct 15
- `public_sector_affiliation` (settings-driven, 15 pts default) → deduct, visible, no suppression
- `large_group` (quote-verified, settings-driven, 15 pts) → deduct

**Solo policy** per segment: `off` / `cap` (cap at N points) / `exclude`

**Fit bands:** floor 40, bands {low:40, medium:45, high:80} → bands: `below_floor`, `low`, `medium`, `high`, `excluded`.

### Contactability Components (sum ≤ 100)

| Component | Weight |
|-----------|--------|
| `reachableChannel` | 40 (phone 25, email personal 15, role 15) |
| `workingSite` | 30 (HTTPS=30, HTTP=15, unrelated redirect=5) |
| `contactPath` | 20 (contact page=12, social=8) |
| `freshness` | 10 (current=10, 1yr=6, 2yr=3, older=0) |

**Bands:** none=0, low=20, medium=40, high=70.

### Confidence (settings-driven, default `enabled: false`)

- **weights:** `evidenceShare: 60`, `verifiedTags: 25`, `pagesFetched: 15`
- **targets:** `verifiedTags: 3`, `pagesFetched: 2`
- **thresholds:** `high: 80`, `medium: 50`

**Formula:**
```
unknownCreditPoints = sum of not_observable size/tenure sub-component points
evidenceShare = clamp(1 - unknownCreditPoints / totalBeforeDeductions, 0, 1)
verifiedTags = count(tag.verified && tag.strength === "strong")
pagesFetched = prospect.enrichment.pagesFetched
confidenceScore = round(
  weights.evidenceShare * evidenceShare +
  weights.verifiedTags * min(verifiedTags / targets.verifiedTags, 1) +
  weights.pagesFetched * min(pagesFetched / targets.pagesFetched, 1)
)
label = score >= high ? "High" : score >= medium ? "Medium" : "Low"
```
`Not assessed` if `!hasUsableText` or `confidence.enabled === false`.

---

## Boundary & Geography

- **Web:** Geocode → candidate → `boundaryFromGeocodeCandidate` → if polygon use it, else bbox → send with run creation.
- **API:** If client sends polygon → store as-is, `boundaryCredits=0`. If bbox/no boundary + API key → `placeBoundary(placeId, { label })` via Boundaries API `part-of?id=placeId&boundaries=administrative&geometry=geometry_1000`.
- **Boundaries API cost:** `ceil(features/20) + polygonCount` credits. Stored as `boundaryCredits` in plan.
- **Scoring:** `geographyForPoint(lat, lon, boundary)` → `in` / `outside` / `unknown`. `outside` + `unknown` → 0 geography points.
- **Discovery filter:** `partitionByBoundary` drops outside candidates, counts them, keeps unknown.

---

## Quote Diagnostics

- `isValidQuote` (≥5 words OR ≥25 chars, not menu/link/heading label)
- `quoteAppearsInText` (verbatim after NFKC normalization)
- Per-tag `failureReason`: "No quote provided." / "Quote failed quality checks." / "Quote not found in page text."
- Aggregate counters: `quoteChecks`, `quoteFailures`, `countChecks`, `countFailures` stored in run counts + Groq usage event.
- Warning event `run_warning` if `quoteFailures / quoteChecks > 5%` (settings-driven).

---

## Auth & Security

- **Cloudflare Access** JWT validation via remote JWKS (`{teamDomain}/cdn-cgi/access/certs`).
- `requireActor` middleware on all `/api/*` except `/health`.
- Dev bypass only when `AUTH_DEV_BYPASS=true` AND `ENVIRONMENT=development`.
- Actor = `{ email, mode: "access" | "dev" }` stored in `c.get("actor")`; role derived from `ADMIN_EMAILS` Worker var via `requireAdmin` / `isAdminActor` (lowercase email match). `ADMIN_EMAILS` currently allows `rgoutham@kripa.tech`, `surya@kripa.tech`, and `gsurya@swasthicomputers.com`.
- Admin/reviewer split: admins plan/start/cancel runs, view run lists/detail and `/api/usage`, mutate/approve settings and custom business types, approve/reject/reset prospects, download exports, create/edit/archive grids, assign reviewers, add/move/remove grid leads, resolve DNC requests, and view reports. Reviewers get `/api/review/prospects`, contact editing, research flagging, prospect-scoped history, active grids assigned to their email, attempt logging, and service/follow-up edits on assigned grid leads. `/api/me` returns `{ actor, role, logoutUrl }`.
- Authenticated unknown `/api/*` → 404. Unauthenticated `/api/*` (except `/health`) → 401.
- Security headers on all responses: `x-content-type-options: nosniff`, `x-frame-options: DENY`, `referrer-policy: strict-origin-when-cross-origin`, `permissions-policy: camera=(), microphone=(), geolocation=()`.
- Cloudflare Access One-time PIN is enabled and `rgoutham@kripa.tech` is allowed in the application policy; add any further intended Kripa staff emails there. `ADMIN_EMAILS` only assigns roles after Access authenticates a user. No custom password system.

---

## Deployment & Config

| Environment | Wrangler | Domain | D1 | Workers Paid |
|-------------|----------|--------|-----|--------------|
| Production  | Worker `leads-kripa` (version `e549f3ed-08ba-47c8-aabd-4519dda46580`) | `leads.kripa.tech` | `leads-kripa` (D1, ID `2ffe66f7-048a-488a-8e4d-abd45fb45097`) | Enabled for Full and Demo |
| Staging/Local | `wrangler dev` | `localhost:8787` | Local D1 (`.wrangler/state`) | Free (demo ≤45 subreq) |

Runtime: Node 24.13.1 (`.nvmrc`), Wrangler 4.176.0, TypeScript ESM workspaces.

**Secrets (never in repo):** `GEOAPIFY_API_KEY`, `GROQ_API_KEY`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `AUTH_DEV_BYPASS`, `DEV_ACTOR_EMAIL`.

**Vars (`wrangler.jsonc`):** `ENVIRONMENT=production`, `AUTH_DEV_BYPASS=false`, `ADMIN_EMAILS=rgoutham@kripa.tech,surya@kripa.tech,gsurya@swasthicomputers.com` (compared lowercase).

**Settings** stored in D1 `settings` table (config_json + config_version). `ensureSettings` parses with Zod defaults. `config_version` incremented on each PUT. Remote config is at **v8** with `demo.enabled=true`, `full={enabled:true, externalSubrequestBudget:9500}`, `exports.enabled=true`, `approved=0`, `provisional=1` (Full default and exports enabled; Kripa sign-off still pending).

**Migrations** (`packages/db/migrations/`):
- 0001 init schema
- 0002 discovery provenance
- 0003 do_not_contact
- 0004 discovery cap
- 0005 demo mode
- 0006 demo preset
- 0007 manufacturers_traders
- 0008 public_sector_large_group
- 0009 budget ledger and run queue
- 0010 business type seeds
- 0011 qualification grids, attempts, snoozes, DNC requests, `events.grid_id`
- 0012 DNC dismiss previous-stage restore fields

---

## Testing

- `npm run typecheck` → `tsc --noEmit` across all workspaces
- `npm test` → `vitest run` in `@kripa/api` (**161 tests across 11 files**)
- `npm run build:web` → Vite production bundle
- `npm run smoke` → `scripts/smoke-local.sh` against real local D1 + Worker over HTTP (health, usage ledger, dev admin role, settings/approval, geocode/run validation, workflow pipeline, review, events, export, grid candidates/bulk add/conflicts/move, attempts/stale conflicts/backdating, scope, snoozes, report calibration, DNC dismiss/confirm, review cascade)
- Test coverage: budget modes/ledger/queue helpers, scoring, discovery, enrichment, extraction/review, export, settings-config, qualification config/helpers, auth/roles, API boundary

---

## Run Lifecycle Events

| Event | Payload Highlights |
|-------|-------------------|
| `geocode_search` | area, countryCode, candidates, creditsUsed |
| `run_queued` | requiredCredits, availableCredits, resetAt |
| `run_planned` | area, segmentIds, estimate, boundary{boundarySource,boundaryCredits,geocodeCredits,planningCredits} |
| `run_started` | area, actor, queued/manual start metadata |
| `run_cancelled` | previous status, actor |
| `settings_updated` / `settings_approved` | configVersion, actor, approval/provisional flags |
| `exports_toggled` | enabled, previousEnabled, actor |
| `run_exported` | rowCount, filename, includePreviouslyDelivered |
| `run_discovered` | counts (raw, valid, outsideBoundary, enterpriseExcluded...), requests, outsideBoundaryNames |
| `enrichment_completed` | prospectId, pagesFetched, usableText, tokens |
| `prospect_scored` | prospectId, fitScore, fitBand, contactabilityScore, contactabilityBand, status, usage |
| `groq_usage` | promptTokens, completionTokens, totalTokens, status |
| `prospect_edited` | before/after contact fields, note |
| `prospect_qualified` / `prospect_rejected` / `prospect_review_reset` | from, to, note |
| `run_warning` | code: `quote_failure_rate`, quoteFailures, quoteChecks, rate |
| `run_completed` / `run_failed` / `run_warning` | final counts; budget/quota warning details |

---

## Key Files Quick Reference

```
/home/raj/projects/kripa-leads/
├── apps/
│   ├── api/                    # Hono API + routes
│   │   ├── src/routes/         # routes/runs.ts, routes/review.ts, routes/settings.ts, routes/meta.ts
│   │   ├── src/auth.ts         # requireActor, requireAdmin, role helpers, Access JWT + logout URL
│   │   └── test/               # roles.test.ts, budget.test.ts and unit suites (152 tests / 10 files)
│   ├── web/                    # React Router SPA (Vite + Tailwind)
│   │   ├── src/pages/          # Dashboard, NewRun, Runs, RunDetail, Settings, NotFound
│   │   ├── src/components/     # Layout, Modal, ExplainPanel
│   │   ├── src/context.tsx     # actor/role/settings/run context
│   │   ├── src/App.tsx         # route table
│   │   └── src/export.ts       # client Excel export
│   └── workflows/              # LeadRunWorkflow
│       └── src/
│           ├── index.ts        # Mode-aware workflow orchestration
│           ├── boundary.ts     # Deferred queued boundary lookup
│           ├── discovery.ts    # Geoapify search + boundary filter
│           ├── enrichment.ts   # Page fetch + LLM extraction
│           ├── scoring.ts      # scoreNextProspect, mergeCodeTags
│           └── scoring/        # helpers
├── packages/
│   ├── shared/                 # All types + core logic
│   │   ├── src/
│   │   │   ├── boundary.ts     # Boundary schema, geography
│   │   │   ├── discovery.ts    # GeoapifyClient, credit estimation
│   │   │   ├── scoring/        # score.ts, narrative.ts, types.ts
│   │   │   ├── extraction/     # quotes.ts, process.ts, types.ts
│   │   │   ├── enrichment/     # enrich-prospect, html, code-facts
│   │   │   ├── settings.ts     # All settings schemas + defaults
│   │   │   ├── budget.ts       # Budget modes, verdicts, UTC reset helpers
│   │   │   ├── segment.ts      # Segment schema
│   │   │   ├── run.ts          # Run, RunCounts, RunSchema
│   │   │   ├── prospect.ts     # Prospect, Tag
│   │   │   └── errors.ts       # Custom errors
│   └── db/                     # D1 queries + migrations
│       ├── src/queries/        # runs.ts, prospects.ts, settings.ts, etc.
│       └── migrations/         # 0001..0010
├── docs/                       # PLAN.md, ARCHITECTURE.md mirror
├── spikes/                     # M0 diagnostics (not production)
└── scripts/
    └── smoke-local.sh          # Local integration smoke test
```

---

## Operational Notes

- **Daily credit budget:** 3,000 Geoapify credits (`settings.discovery.dailyCreditBudget`) accounted per UTC day in `daily_budget_ledger`, with reserved credits in per-run holds. Area geocode/spend, planning, and execution reserve atomically; shortfall blocks creation unless the operator explicitly chooses queue-for-next-reset. `/api/usage` exposes the live ledger.
- **Queued runs:** A `* * * * *` Cron Trigger starts at most one queued run per tick FIFO after the UTC reset, reserves its credits, and handles deferred boundary lookup. There are no sleeping queue workflows.
- **Demo mode:** ≤45 external subrequests per Workflow instance. Enabled and selectable.
- **Full mode:** ≤9,500 external subrequests per instance by default; Full is the default mode when enabled. Deployed on Workers Paid with both Full and Demo enabled at config v8.
- **Failure handling:** Provider error details are sanitized. Budget failures release holds. Groq quota pauses use `step.sleep` until next UTC reset. Paid workflow steps use no automatic retries.
- **Export:** Excel workbook with provenance per field, `Sources` attribution sheet, and attribution note in row 1; server selects `scored` + `qualified` prospects only (rejected/below_floor/not_scored excluded), applies delivered/suppression filters, and caps at 5,000 rows. Admin-only and gated by `settings.exports.enabled` (enabled at config v8; Kripa sign-off pending).
- **Audit:** `exports` table logs every export (actor, filters, row count). `deliveries` table tracks delivered company_keys for `includePreviouslyDelivered` toggle. Settings changes emit `settings_updated` / `exports_toggled` / `settings_approved` events.
- **Config approval:** remote settings config v8 has Full and Demo enabled, exports enabled, `approved=0`, `provisional=1`; rubric/retention sign-offs remain pending with Kripa.

---

## Next Stages (Gated)

| Stage | Prerequisite | Description |
|-------|--------------|-------------|
| Phase 6 (Full Run) | Kripa full-tier sign-off (Workers Paid confirmed and Full mode active) | Full-tier Chennai run (all categories, maxResultsPerCategory 55→70) |
| Phase 7 (Handover) | Demo complete | **Completed 2026-12-23** — site handed over to Kripa Associates for live lead discovery and qualification (`docs/HANDOVER.md` with identifiers only, no secrets, not yet created) |

---

*Updated from codebase state and remote deployment as of 2026-12-23. See `git log --oneline -20` for recent changes.*