# Kripa Leads

A lead discovery and qualification tool for Kripa Associates that finds businesses in a chosen area, enriches them from their own websites, scores them on two separate axes (Fit and Contactability), and exports a reviewed Excel sheet. It does not send outreach — nothing auto-qualifies and nothing auto-contacts.

**Current deployment:** `https://leads.kripa.tech` behind Cloudflare Access (Worker version `ac83818f-eff4-412c-a024-66246a4f79cf`). Migrations `0001`–`0009` applied remotely. Settings config v8 enables Full (default, 9,500 external-subrequest budget), Demo (selectable, ≤45), and admin-gated Excel exports.

## Tech stack

- **Runtime:** Node.js 24.13.1 (`.nvmrc`), TypeScript (ES modules), npm workspaces, Wrangler 4.176.0
- **Worker:** Single Cloudflare Worker serving API routes, Workflows, and static assets
- **Storage:** Cloudflare D1 — nine tables: `settings`, `runs`, `prospects`, `deliveries`, `events`, `exports`, `do_not_contact`, `daily_budget_ledger`, `run_budget_holds`
- **Providers:** Geoapify (Places, Place Details, Geocoding), Groq (extraction), Cloudflare Access (auth)
- **Frontend:** React 18 + React Router 6 + Vite 5 + Tailwind

## Repo layout

```
apps/api         Hono API routes, auth middleware, role guards
apps/web         React SPA: Dashboard, New run wizard, Runs, Run detail, Settings
apps/workflows   LeadRunWorkflow: discovery → enrichment → scoring → completed
packages/shared  Zod schemas, provider clients, SSRF guard, scoring, coverage, API shapes
packages/db      D1 migrations (0001–0009) + queries
docs/            PLAN.md and architecture reference
spikes/          M0 coverage diagnostics (not production code)
scripts/         smoke-local.sh local D1 + Worker smoke test
```

## Roles and access

- **Authentication:** Cloudflare Access (OTP/JWT) remains in front of the app. The Worker validates the Access JWT and returns `role` plus an Access logout URL from `/api/me`.
- **Admin vs reviewer:** `ADMIN_EMAILS` is a comma-separated Worker var (currently `rgoutham@kripa.tech,surya@kripa.tech,gsurya@swasthicomputers.com`).
  - **Admin:** everything a reviewer can do, plus change/approve Settings and download Excel exports.
  - **Reviewer:** plan and start runs, review prospects, edit contacts, approve/reject/reset, and preview export rows. Settings is hidden.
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

Vars in `wrangler.jsonc`: `ENVIRONMENT=production`, `AUTH_DEV_BYPASS=false`, and `ADMIN_EMAILS` (admin email allowlist). The Cloudflare Access application policy must also allow each intended Kripa staff email.

## Web app pages

- **Dashboard** `/` — live UTC-day budget/credits/queue, signed-in role, provisional configuration notice, recent runs, scoring explanation.
- **New run** `/runs/new` — three-step wizard: area geocode, business type selection, run mode and estimate/budget review. Shows shortfalls, AI pause notice, and optional queue-for-next-reset.
- **Runs** `/runs` — all runs with status, queue/pause metadata, and counts.
- **Run detail** `/runs/:id` — start confirmation, live progress stages, queued/paused/cancelled/failed states, live usage, warnings, cancel action, run summary, not-assessed reasons, technical details, prospect review cards, "Why this score", per-prospect history, export preview, and admin-only Excel download.
- **Settings** `/settings` — admin-only: segments, Demo config, Full enablement and external-subrequest budget, Excel exports, daily credit budget, approval status, and audit notes.
- **Not found** — fallback route.

## Pipeline

1. **Plan** — operator enters area + segment(s), geocodes, chooses a place, selects mode, and creates a plan showing estimated credits, tokens, and minutes. Creation atomically reserves daily credits; a shortfall blocks unless the operator explicitly queues for the next UTC reset. Starting does not spend quota until the operator confirms.
2. **Discovery** — provider Places per category (paged), place details for contacts, dedupe, exclude previously delivered unless toggled on, and exclude `do_not_contact` domains.
3. **Validation** — require name + at least one contact channel (phone/website/email).
4. **Enrichment** — fetch up to 3 same-domain pages, SSRF guard, robots.txt via cache, extract facts with HTMLRewriter (two-pass).
5. **Extraction** — model reads budgeted page text and returns tags with verbatim quotes; code verifies each quote appears in the text; failed quotes force the tag false.
6. **Scoring** — pure `scoreProspect`: Fit (verified service tags, size, tenure, geography) and Contactability (reachable channel, working site, contact path, freshness), each 0–100. Unknown credit only for size and tenure.
7. **Review** — human approve/reject/reset; `qualified` only by human action; rejecting writes the domain to `do_not_contact`; approving `not_scored` requires a note.
8. **Export** — admin downloads a client-side SheetJS XLSX with `Prospects`, `Sources` (attribution), and `Run Summary` sheets. The server records the export, marks included companies delivered, marks the run `exported`, and writes a `run_exported` audit event.

## Segments

- `msme` — Indian MSMEs, funded startups, proprietors (`office.company`, `office.it`, `commercial`).
- `ca_firm` — parked (no usable data at scale).
- `manufacturer_distributor` — manufacturers and traders (`production.factory`, `commercial.trade`); both categories searched and interleaved in demo runs.

## Verification

- `npm run typecheck` — clean across all workspaces.
- `npm test` — 148 unit tests in 10 files pass.
- `npm run smoke` — passes against real local D1 + Worker over HTTP, including dev admin role, usage ledger, settings, review, and export checks.

## Deployment tiers

- **Demo tier:** bounded to ≤45 external subrequests per Workflow instance; enabled by `settings.demo.enabled` and selectable as run mode `demo`.
- **Full tier (default):** the production pipeline; enabled by `settings.full.enabled`, whose `externalSubrequestBudget` defaults to 9,500 (Workers Paid permits 10,000 per instance). Full is the default mode for new runs when enabled.
- **Daily credit budget & queueing:** Geoapify credits (3,000/day default) are tracked per UTC day in `daily_budget_ledger` with per-run `run_budget_holds`. Shortfalls can be queued FIFO for the next UTC reset; a Cron Trigger (`* * * * *`) starts at most one queued run per tick and reserves its credits at execution. `/api/usage` exposes live usage/holds/queue state.

## Attribution (mandatory)

Business data © OpenStreetMap contributors (ODbL) · Powered by Geoapify. The footer links both sources. Every export carries the `Sources` sheet and the attribution note in row 1 of `Prospects`.

## License

Private — internal tool. Not for outreach or auto-contact.
