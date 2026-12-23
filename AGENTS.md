# AGENTS.md

Durable constraints for this repository. Read `docs/PLAN.md` before changing anything.

## Project

Internal lead discovery and qualification tool for Kripa Associates, served at `leads.kripa.tech`. It finds businesses in a chosen area, enriches from their own websites, scores them on two separate axes, and exports a reviewed Excel sheet. It does not send outreach.

Status: M1–M7 plus budget hardening deployed at `leads.kripa.tech` (Worker version `ac83818f-eff4-412c-a024-66246a4f79cf`). Access JWT middleware, D1 schema, settings API, Geoapify geocoding/Places/Details discovery, dedupe, delivery exclusion, run counts, credit budget, website enrichment with SSRF guard, robots handling, HTMLRewriter facts and provenance, Groq extraction with quote verification, and deterministic Fit/Contactability scoring with explain evidence and token accounting are implemented. M5 review is live: filtered prospect lists, contact editing, human approve/reject/reset (`qualified` only by human action), research-flag toggle, and run events. The web app plans, starts, monitors, and reviews runs through routed pages: Dashboard, New run, Runs, Run detail, Settings (admin only), and Not found. M6 export is live (`POST /api/runs/:id/export`, `do_not_contact` suppression, deliveries/exports audit, run.status=exported, 5,000-row cap, shortfall reporting) and enabled for the demo at settings config v8; admins only. M7 pre-flight fixes, the Demo tier, the `manufacturer_distributor` segment, non-root homepage evidence handling, and reason-specific `not_scored` details are deployed. Budget hardening adds a UTC-day Geoapify credit ledger (`daily_budget_ledger`) with per-run holds, mode-aware subrequest caps (Demo ≤45, Full default 9,500), explicit queue-for-next-reset, FIFO Cron scheduling, `/api/usage`, and UI for live budget/queue/pause/failure states. Migrations `0001`–`0009` are applied remotely; config v8 enables Full (default), Demo, and exports. Local code adds 12 industry verticals plus admin-created custom business types cloned from a template, and moves planning/run inspection/usage/approval to admin-only while reviewers get the cross-run `/review` queue; migration `0010_business_types.sql` is added locally and still needs remote apply/deploy. A visual design system (`PRODUCT.md` + `DESIGN.md`) derived from `kripa.tech` (teal brand, gold accent, ivory surfaces, Fraunces/Karla/IBM Plex Mono) is implemented by the web app. Admin/reviewer roles are enforced: `ADMIN_EMAILS` grants planning/starting runs, all run/usage views, settings and custom-type changes, prospect approval/rejection/reset, and export downloads; other authenticated Access users only get the cross-run review queue, contact editing, and manual-research flagging. Security headers are set on all responses. Handed over to Kripa Associates on 2026-12-23 for live lead discovery and qualification; Cloudflare Access One-time PIN sign-in is active and verified for `rgoutham@kripa.tech`.

Runtime: Node 24.13.1 (`.nvmrc`) with Wrangler 4.176.0. `@cloudflare/vitest-pool-workers` cannot resolve module paths containing spaces, so tests are plain Vitest unit tests plus `scripts/smoke-local.sh` (real D1 + Worker over HTTP). 152 unit tests across 10 files pass; typecheck, web build, and smoke pass.

## Design

- `PRODUCT.md` — strategic context: register (`product`), users, purpose, brand personality, anti-references, design principles, accessibility.
- `DESIGN.md` — visual system: OKLCH palette (teal #0B3B36 brand, gold #C9A227 accent, ivory #F7F4EC page), typography (Fraunces headings, Karla body, IBM Plex Mono labels), layout (1120px max, hairline borders, pill buttons, 6/12/20px radii), motion (150–250ms, reduced-motion honored).
- The web app (`apps/web/src/index.css` + `tailwind.config.js`) implements these tokens as CSS variables and Tailwind theme extensions. Match `DESIGN.md` when editing UI; do not reintroduce default Tailwind slate or AI-slop patterns.
- Routed pages: admin-only Dashboard `/`, New run `/runs/new`, Runs `/runs`, Run detail `/runs/:id`, Settings `/settings`; shared Review `/review`; Not found. Reviewers are redirected from admin pages to `/review`. Shared shell/layout, modal, and explain panel live under `apps/web/src/components/`. Keep Settings hidden from reviewers and enforce admin-only API actions server-side.
- Roles are derived from `ADMIN_EMAILS` in the Worker environment (`requireAdmin`). Planning/geocoding/run lists/run detail/start/cancel, `/api/usage`, approve/reject/reset, settings mutation, and exports are admin-only. Reviewers can list `/api/review/prospects`, edit contacts, toggle the research flag, and view prospect-scoped history. Never replace this with a custom password system or weaken Cloudflare Access.

## Commands

| Task | Command |
|---|---|
| Install | `npm install` |
| M0 coverage spike | `node spikes/geoapify_probe.mjs` |
| Typecheck | `npm run typecheck` |
| Unit tests | `npm test` |
| Local end-to-end smoke | `npm run smoke` |
| Local Worker dev | `npm run dev` |
| Web dev server (proxies `/api` to :8787) | `npm run dev:web` |
| Build web assets | `npm run build:web` |
| Apply D1 migrations locally | `npx wrangler d1 migrations apply leads-kripa --local` |
| Apply D1 migrations remote | `npx wrangler d1 migrations apply leads-kripa --remote` |
| Deploy | `npm run deploy` |

Secrets: local scripts read `.env`; Wrangler reads `.dev.vars` with the same keys. Never commit either file. `.dev.vars` also carries `ENVIRONMENT=development` and `AUTH_DEV_BYPASS=true` for local login; production must use `ENVIRONMENT=production` with no bypass and `wrangler secret put` for the Access values.

Required keys: `GEOAPIFY_API_KEY`, `GROQ_API_KEY`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`. All four are set as remote Worker secrets. `.env` may quote values; strip surrounding quotes before copying a key into `.dev.vars` or piping it to `wrangler secret put`.

Worker vars in `wrangler.jsonc`: `ENVIRONMENT=production`, `AUTH_DEV_BYPASS=false`, and `ADMIN_EMAILS` (currently `rgoutham@kripa.tech,surya@kripa.tech,gsurya@swasthicomputers.com`; compared lowercase). Cloudflare Access must still allow each intended Kripa staff email in its application policy. No password system is used.

## Invariants

- Never hardcode categories, tag points, scoring weights, floors, budgets, or credentials. All of it lives in `settings` (segments, rubric, thresholds) or environment variables.
- Every prospect belongs to exactly one segment. Scoring loads that segment's rubric snapshot. Adding a segment is configuration, not code; admin custom types clone an existing segment/rubric with generated immutable IDs and Geoapify category validation.
- Seeded business types live in settings and clone the MSME tag/rubric profile: `msme`, `ca_firm` (disabled), `manufacturer_distributor`, `pharma`, `retail`, `it_services`, `healthcare_hospitals`, `traders`, `ngos`, `construction`, `real_estate`, `media`, `finance`, `insurance`, `services`. Selected types start unselected in New run; overlapping category keys are surfaced in the UI and owned by the first matching selected type.
- Two scores only: `fit_score` and `contactability_score`, each 0-100. No composite score unless explicitly requested.
- Scoring is a pure function of stored tags, facts, and a versioned config snapshot. The model extracts evidence; code computes numbers.
- Three observability states per component: `observed_true`, `observed_false`, `not_observable`. Unknown credit is allowed only for size and tenure. Service fit never gets unknown credit.
- No usable page text means `not_scored` (both scores null). Never fabricate 50/100 for a dead site.
- A tag marked present must carry a quote that appears verbatim in the fetched page text. Verify in code; a failed check makes the tag false.
- Quote quality: quotes must be ≥5 words or ≥25 chars; quotes equal to a menu/link/heading label are rejected. Failed quotes make the tag false.
- Tag strength: each tag is `strong` or `weak` in settings. Weak tags score half points (rounded up, min 1). Above-floor requires at least one strong tag OR two verified tags from different evidence pages (about/home/team).
- Page-restricted tags (e.g. `multi_outlet`, `distribution_network`, `hiring_team`) only count from about/home/team page text, not product/feature pages. Non-root homepages (`/home`, `/index.*`, language-prefixed homes, Google Sites-style paths, or a URL matching the recorded final homepage) count as home.
- Aggregators and defunct signals are exclusions (`fit = 0`), not additive deductions. No hidden caps that silently discard solos.
- Validity is `name + at least one contact channel`. Enrichment is `website fetched successfully`. Report counts separately.
- Delivered means included in an export. Exclude those companies from future runs forever unless the per-run `include_previously_delivered` toggle is on.
- Reject writes the prospect domain to `do_not_contact` suppression list with a reason, checked at discovery in all future runs.
- `qualified` requires human approval. Nothing auto-qualifies and nothing auto-contacts. Approving a `not_scored` prospect requires a note explaining why.
- Admin/reviewer roles are enforced in the API (`requireAdmin`). Reviewers must not plan/start/cancel runs, read `/api/usage`, mutate settings, approve/reject/reset prospects, or download exports. `/api/me` returns role and Access logout URL; exports remain disabled on Free/Full unless explicitly enabled in settings.
- Provenance on every stored field: source, source URL, retrieved at, and one of `verified` (code-observed), `extracted` (model-extracted with quote), `assumed`.
- If a number cannot be met, report the shortfall and offer widening options. Never pad the list.
- Fixtures are allowed for provider responses. Mock data must never appear in production code paths.

## Budgets

- Geoapify free tier: 3,000 credits/day. Estimate before a run, count actual usage, abort before exceeding. Account per UTC day in `daily_budget_ledger` with reserved credits in per-run `run_budget_holds`; reserve atomically at plan/start. Shortfall blocks creation unless the operator explicitly chooses queue-for-next-reset (`status=queued`). A `* * * * *` Cron Trigger starts at most one queued run per tick FIFO after UTC reset and defers boundary lookup/spend until execution. No sleeping queue workflows. `/api/usage` exposes live ledger/holds/queue.
- Groq free tier: 30 RPM, 1,000 RPD, 8,000 TPM, 200,000 TPD. Per-prospect input capped at 3,000 chars. Run token budget defaults to 140,000. Pause with `step.sleep` until the next UTC day when quota is short.
- Dev and test runs use recorded fixtures. Only the M0 spike and a real run spend live quota.

## Deployment tiers (Demo / Full)

- The Cloudflare Workers Free plan caps external subrequests at **50 per Workflow _instance_** (not per step); retries and redirects inside a step share that budget. Chunking steps does **not** reset it.
- **Demo tier** (Free-compatible): a small real run sized to stay under ~45 external subrequests per instance (2 category searches + 5 place-details, ≤5 websites × ≤2 pages, ≤4 Groq calls). Gated by `settings.demo` and run mode `demo`. Manufacturer and trade categories are always both searched and interleaved under the cap. Good enough to show Kripa a live product.
- **Full tier** (Paid): the production pipeline, enabled at remote config v8 and default for new runs; Workers Paid allows 10,000 subrequests/instance (up to 10M). Uses `settings.full.externalSubrequestBudget` (default 9,500). Demo remains selectable. Paid workflow steps use no automatic retries; budget/subrequest failures release holds and surface advice to reduce scope.
- Mode-specific caps apply to the workflow instance fetch (`Demo` 45 / `Full` configured budget); workflow mode comes from the run snapshot, not changing global settings. See `NEW_PLAN.md` for design history.

## Attribution

- UI footer: `Business data © OpenStreetMap contributors (ODbL) · Powered by Geoapify` with both links.
- Every export carries the `Sources` sheet and the attribution note in row 1 of `Prospects`.
- Geoapify attribution is mandatory on the free plan; OSM attribution is always mandatory.

## Data and privacy

- Store business contact channels only; prefer role addresses over named personal addresses.
- Maintain a `do_not_contact` suppression list checked at export **and at discovery**. Honour deletion requests within 30 days.
- Retention: deliveries forever (company key only), rejected prospects and enrichment text 12 months, raw provider payloads 90 days, events 12 months, run and export metadata 24 months.

## Pending sign-offs

- Kripa to confirm Geoapify terms and attribution wording in writing.
- Kripa to confirm the Groq commercial-use reading (Services Agreement, free tier).
- Kripa to approve default rubric weights, `fit_floor`, retention numbers, and Solo policy (`off`).
- Book Kripa's 60-90 minute hand-labeling session when M1 starts.
- Excel exports were enabled for the demo at config v6 on 2026-12-22, and config v8 now enables Full (default, budget 9,500), Demo, and exports (audit events recorded); Kripa sign-off on commercial terms and final rubric/retention numbers is still pending.
- Cloudflare Access policy is confirmed with One-time PIN enabled and `rgoutham@kripa.tech` allowed; further Kripa staff emails still need to be added to the Access application policy before they can sign in (`ADMIN_EMAILS` only assigns roles after Access authenticates a user).
