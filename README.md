# Kripa Leads

A lead discovery and qualification tool for Kripa Associates that finds businesses in a chosen area, enriches them from their own websites, scores them on two separate axes (Fit and Contactability), and exports a reviewed Excel sheet. It does not send outreach — nothing auto-qualifies and nothing auto-contacts.

**Current deployment:** `https://leads.kripa.tech` behind Cloudflare Access (Worker version `3c62e9d1-c89c-405c-836e-e6992c438c1b`). Migrations `0001`–`0008` applied remotely. Excel exports are enabled for the demo configuration (config v6) and admin-gated.

## Tech stack

- **Runtime:** Node.js 24.13.1 (`.nvmrc`), TypeScript (ES modules), npm workspaces, Wrangler 4.176.0
- **Worker:** Single Cloudflare Worker serving API routes, Workflows, and static assets
- **Storage:** Cloudflare D1 — seven tables: `settings`, `runs`, `prospects`, `deliveries`, `events`, `exports`, `do_not_contact`
- **Providers:** Geoapify (Places, Place Details, Geocoding), Groq (extraction), Cloudflare Access (auth)
- **Frontend:** React 18 + React Router 6 + Vite 5 + Tailwind

## Repo layout

```
apps/api         Hono API routes, auth middleware, role guards
apps/web         React SPA: Dashboard, New run wizard, Runs, Run detail, Settings
apps/workflows   LeadRunWorkflow: discovery → enrichment → scoring → completed
packages/shared  Zod schemas, provider clients, SSRF guard, scoring, coverage, API shapes
packages/db      D1 migrations (0001–0008) + queries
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

- **Dashboard** `/` — current mode, signed-in role, provisional configuration notice, recent runs, scoring explanation.
- **New run** `/runs/new` — three-step wizard: area geocode, business type selection, run mode and estimate review.
- **Runs** `/runs` — all runs with status and counts.
- **Run detail** `/runs/:id` — start confirmation, live progress stages, run summary, not-assessed reasons, technical details, prospect review cards, "Why this score", per-prospect history, export preview, and admin-only Excel download.
- **Settings** `/settings` — admin-only: enable/disable segments, demo mode, Excel exports, budgets, approval status, and audit notes.
- **Not found** — fallback route.

## Pipeline

1. **Plan** — operator enters area + segment(s), geocodes, chooses a place, selects mode, and creates a plan showing estimated credits, tokens, and minutes. Starting does not spend quota until the operator confirms.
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
- `npm test` — 138 unit tests in 9 files pass.
- `npm run smoke` — passes against real local D1 + Worker over HTTP, including dev admin role, settings, review, and export checks.

## Deployment tiers

- **Demo tier (Free plan):** bounded to ≤45 external subrequests per Workflow instance; enabled by `settings.demo.enabled`. New runs default to `demo`.
- **Full tier (Paid plan):** production pipeline preserved in code; requires Workers Paid and is shown as a disabled placeholder on Free.

## Attribution (mandatory)

Business data © OpenStreetMap contributors (ODbL) · Powered by Geoapify. The footer links both sources. Every export carries the `Sources` sheet and the attribution note in row 1 of `Prospects`.

## License

Private — internal tool. Not for outreach or auto-contact.
