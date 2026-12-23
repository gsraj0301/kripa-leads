# Kripa Leads

A lead discovery and qualification tool for Kripa Associates that finds businesses in a chosen area, enriches them from their own websites, scores them on two separate axes (Fit and Contactability), and exports a reviewed Excel sheet. It does not send outreach — nothing auto-qualifies and nothing auto-contacts.

**Current deployment:** `https://leads.kripa.tech` behind Cloudflare Access (Worker version `e549f3ed-08ba-47c8-aabd-4519dda46580`). Migrations `0001`–`0012` are applied remotely. Settings config v8 enables Full (default, 9,500 external-subrequest budget), Demo (selectable, ≤45), and admin-gated Excel exports. Handed over to Kripa Associates on 2026-12-23 for live lead discovery and qualification. The app includes 12 industry business types, admin-created custom types, an admin-only run/approval flow with a cross-run reviewer queue, and calling grids with append-only attempts, snooze/do-not-contact handling, and a calling calibration report.

## Tech stack

- **Runtime:** Node.js 24.13.1 (`.nvmrc`), TypeScript (ES modules), npm workspaces, Wrangler 4.176.0
- **Worker:** Single Cloudflare Worker serving API routes, Workflows, and static assets
- **Storage:** Cloudflare D1 — 15 tables, including `settings`, `runs`, `prospects`, `deliveries`, `events`, `exports`, `do_not_contact`, `daily_budget_ledger`, `run_budget_holds`, `qualification_grids`, `qualification_grid_reviewers`, `qualification_grid_prospects`, `qualification_grid_attempts`, `prospect_snoozes`, and `do_not_contact_requests`
- **Providers:** Geoapify (Places, Place Details, Geocoding), Groq (extraction), Cloudflare Access (auth)
- **Frontend:** React 18 + React Router 6 + Vite 5 + Tailwind

## Repo layout

```
apps/api         Hono API routes, auth middleware, role guards
apps/web         React SPA: Dashboard, New run, Runs, Run detail, Review, Grids, Grid detail, Do-not-contact requests, Calling report, Settings
apps/workflows   LeadRunWorkflow: discovery → enrichment → scoring → completed
packages/shared  Zod schemas, provider clients, SSRF guard, scoring, coverage, API shapes
packages/db      D1 migrations (0001–0012) + queries
docs/            PLAN.md and architecture reference
spikes/          M0 coverage diagnostics (not production code)
scripts/         smoke-local.sh local D1 + Worker smoke test
```

## Roles and access

- **Authentication:** Cloudflare Access (OTP/JWT) remains in front of the app. One-time PIN is enabled and `rgoutham@kripa.tech` is allowed in the Access application policy; the Worker validates the Access JWT and returns `role` plus an Access logout URL from `/api/me`.
- **Admin vs reviewer:** `ADMIN_EMAILS` is a comma-separated Worker var (currently `rgoutham@kripa.tech,surya@kripa.tech,gsurya@swasthicomputers.com`).
  - **Admin:** plan/start/cancel runs, inspect all runs and usage, add/edit business types and other Settings, approve/reject/reset prospects, download Excel exports, create/edit/archive calling grids, manage grid reviewers, bulk-add or move approved leads, resolve do-not-contact requests, and view the calling report.
  - **Reviewer:** use the cross-run Review queue and assigned active calling grids — view prospects with evidence, edit contacts, flag manual contact research, log grid attempts, and edit service interests/follow-ups. Reviewers cannot plan/start runs, view runs/detail pages, access unassigned grids, approve/reject/reset, read `/api/usage`, change Settings, add/move/remove grid leads, resolve do-not-contact requests, view reports, or download exports.
- Local development treats the dev-bypass actor as admin when `ENVIRONMENT=development` and `AUTH_DEV_BYPASS=true`.

## Commands

| Task | Command |
|---|---|
| Install | `npm install` |
| Typecheck | `npm run typecheck` |
| Unit tests | `npm test` |
| Local end-to-end smoke | `npm run smoke` |
| Build web assets | `npm run build:web` |
| Local Worker dev | `npm run dev` |
| Web dev server | `npm run dev:web` |
| Apply D1 migrations (local) | `npx wrangler d1 migrations apply leads-kripa --local` |
| Apply D1 migrations (remote) | `npx wrangler d1 migrations apply leads-kripa --remote` |
| Deploy | `npm run deploy` |

## Required configuration

Secrets: `GEOAPIFY_API_KEY`, `GROQ_API_KEY`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`. These are set as remote Worker secrets; local scripts read `.env` and `wrangler dev` reads `.dev.vars`. Never commit either file — both are gitignored.

Vars in `wrangler.jsonc`: `ENVIRONMENT=production`, `AUTH_DEV_BYPASS=false`, and `ADMIN_EMAILS` (admin email allowlist). The Cloudflare Access application policy is confirmed for `rgoutham@kripa.tech`; add any further Kripa staff emails there before they sign in.

## Web app pages

- **Dashboard** `/` — admin-only: live UTC-day budget/credits/queue, signed-in role, provisional configuration notice, recent runs, scoring explanation.
- **New run** `/runs/new` — admin-only three-step wizard: area geocode, searchable/scrollable business-type picker (none selected by default, select all/clear), run mode and estimate/budget review. Shows shortfalls, AI pause notice, and optional queue-for-next-reset.
- **Runs** `/runs` — admin-only: all runs with status, queue/pause metadata, and counts.
- **Run detail** `/runs/:id` — admin-only: start confirmation, live progress stages, queued/paused/cancelled/failed states, live usage, warnings, cancel action, run summary, not-assessed reasons, technical details, prospect review cards, "Why this score", per-prospect history, export preview, and Excel download.
- **Review** `/review` — shared by admins and reviewers: cross-run queue of reviewable prospects with run context, evidence, contact editing, manual-research flag, and prospect history. Admin additionally gets approve/reject/reset controls; reviewers are redirected to the queue.
- **Grids** `/grids` — admin-defined calling grids; admins create/edit/archive grids, choose scoped business types, and assign reviewers. Reviewers see active grids assigned to their email.
- **Grid detail** `/grids/:id` — assigned reviewers log append-only call/email attempts, update service interests and follow-up dates, and see stage/history. Admins add approved prospects (filters for run, business type, fit band/score), handle duplicate-grid conflicts via explicit move, and move/remove leads.
- **Do-not-contact requests** `/do-not-contact-requests` — admin-only queue of opt-out requests raised by “Asked not to contact” attempts; confirm writes permanent `do_not_contact`, dismiss with note restores prior stage and voids the attempt.
- **Calling report** `/reports/calling` — admin-only calibration report by fit band and business type (called companies, interested/qualified opportunities, interest rate) with date/run/business-type filters.
- **Settings** `/settings` — admin-only: business type enablement, create/edit custom types from a cloned template, category keys, calling outcome labels/snooze months/service interests, Demo config, Full enablement and external-subrequest budget, Excel exports, daily credit budget, approval status, and audit notes.
- **Not found** — fallback route.

## Pipeline

1. **Plan** — operator enters area + segment(s), geocodes, chooses a place, selects mode, and creates a plan showing estimated credits, tokens, and minutes. Creation atomically reserves daily credits; a shortfall blocks unless the operator explicitly queues for the next UTC reset. Starting does not spend quota until the operator confirms.
2. **Discovery** — provider Places per category (paged), place details for contacts, dedupe, exclude previously delivered unless toggled on, exclude `do_not_contact`, pending opt-out requests, and active snoozes.
3. **Validation** — require name + at least one contact channel (phone/website/email).
4. **Enrichment** — fetch up to 3 same-domain pages, SSRF guard, robots.txt via cache, extract facts with HTMLRewriter (two-pass).
5. **Extraction** — model reads budgeted page text and returns tags with verbatim quotes; code verifies each quote appears in the text; failed quotes force the tag false.
6. **Scoring** — pure `scoreProspect`: Fit (verified service tags, size, tenure, geography) and Contactability (reachable channel, working site, contact path, freshness), each 0–100. Unknown credit only for size and tenure.
7. **Review** — admins approve/reject/reset in the review queue or run detail; `qualified` (labelled **Approved** in the UI) only by human admin action; rejecting writes the domain to `do_not_contact`; approving `not_scored` requires a note. Reject/reset removes active calling-grid memberships while keeping call history. Reviewers can edit contacts and flag manual research.
8. **Export** — admin downloads a client-side SheetJS XLSX with `Prospects`, `Sources` (attribution), and `Run Summary` sheets. The server records the export, marks included companies delivered, marks the run `exported`, and writes a `run_exported` audit event.

## Segments / business types

Every business type is a segment with its own category list and rubric snapshot. All 12 industry verticals clone the MSME scoring profile and fit floor 40:

- `msme` — Indian MSMEs, funded startups, proprietors (`office.company`, `office.it`, `commercial`).
- `ca_firm` — parked (no usable data at scale).
- `manufacturer_distributor` — manufacturers and traders (`production.factory`, `commercial.trade`); both categories searched and interleaved in demo runs.
- `pharma` — `healthcare.pharmacy`, `commercial.chemist`, `commercial.health_and_beauty.medical_supply`.
- `retail` — `commercial`.
- `it_services` — `office.it`, `office.telecommunication`.
- `healthcare_hospitals` — `healthcare.hospital`, `healthcare.clinic_or_praxis`.
- `traders` — `commercial.trade`.
- `ngos` — `office.non_profit`, `office.charity`, `office.foundation`, `office.association`.
- `construction` — `office.architect`, `commercial.houseware_and_hardware`.
- `real_estate` — `office.estate_agent`.
- `media` — `office.newspaper`, `office.advertising_agency`, `commercial.video_and_music`.
- `finance` — `office.financial`, `office.financial_advisor`.
- `insurance` — `office.insurance`.
- `services` — `service`, `office.consulting`, `office.employment_agency`.

Admins can add custom types in Settings by cloning any existing segment/rubric, giving it a name, buyer description, fit floor, and Geoapify category keys. IDs are generated from the name and stay immutable; types are disabled rather than deleted so historical runs keep their snapshots. Overlapping categories are allowed, with the first selected matching type owning a shared prospect.

## Verification

- `npm run typecheck` — clean across all workspaces.
- `npm test` — 161 unit tests in 11 files pass.
- `npm run smoke` — passes against real local D1 + Worker over HTTP, including dev admin role, usage ledger, settings, review, export, grid candidates/attempts/conflicts, snooze, do-not-contact dismiss/confirm, review cascade, and calling report checks.


## Calling grids and opt-outs

- Admins create one or more active grids scoped to enabled business types and assign reviewers by email. A company may be active in only one grid at a time.
- Only **Approved** (`qualified`) prospects enter grids, and only through an admin add action. Candidates can be filtered by run, business type, fit band, or fit-score range; existing grid members, snoozed companies, suppressed/pending-DNC companies, out-of-scope types, and companies active in another grid are excluded.
- Duplicate-grid candidates are blocked from bulk add and shown with the conflicting grid and latest stage. An explicit admin move preserves the lead record and all attempt history.
- Attempts are append-only (date, channel, outcome, note). All lead edits send optimistic concurrency (`expectedRevision` + `expectedUpdatedAt`); stale writes return `409 stale_grid_lead` with the latest lead.
- Outcomes are fixed by key/kind but labels are editable in Settings. `not_interested` hides the company from grids/discovery/export until `attemptDate + snoozeMonths` (default 9, editable 1–24). `asked_not_to_contact` hides all active memberships and creates an admin DNC request. Confirming writes permanent `do_not_contact`; dismissing requires a note, restores the prior stage and visibility, and voids the attempt.
- Service interests are seeded in Settings and can be added/labelled by admins; per-lead service keys and follow-up date are editable by assigned reviewers.
- The calling calibration report counts unique called companies with a non-voided call attempt in the selected period, interested companies (`interested` or `qualified_opportunity`), and qualified opportunities, split by fit band and business type.

## Deployment tiers

- **Demo tier:** bounded to ≤45 external subrequests per Workflow instance; enabled by `settings.demo.enabled` and selectable as run mode `demo`.
- **Full tier (default):** the production pipeline; enabled by `settings.full.enabled`, whose `externalSubrequestBudget` defaults to 9,500 (Workers Paid permits 10,000 per instance). Full is the default mode for new runs when enabled.
- **Daily credit budget & queueing:** Geoapify credits (3,000/day default) are tracked per UTC day in `daily_budget_ledger` with per-run `run_budget_holds`. Shortfalls can be queued FIFO for the next UTC reset; a Cron Trigger (`* * * * *`) starts at most one queued run per tick and reserves its credits at execution. `/api/usage` exposes live usage/holds/queue state.

## Attribution (mandatory)

Business data © OpenStreetMap contributors (ODbL) · Powered by Geoapify. The footer links both sources. Every export carries the `Sources` sheet and the attribution note in row 1 of `Prospects`.

## License

Private — internal tool. Not for outreach or auto-contact.
