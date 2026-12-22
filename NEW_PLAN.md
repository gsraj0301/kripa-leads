# NEW_PLAN — Demo / Full tier split (Workers Free compatibility)

**Status:** implemented (2026-12-12); kept as the design record. Actual demo caps were tuned during implementation — see `AGENTS.md` and section 4 below for the shipped values.

## 1. Problem

Cloudflare Workers Free allows **50 external subrequests per Worker invocation**. For Cloudflare Workflows this limit is **per Workflow _instance_** (not per `step.do`): retries, redirects, and every `fetch` inside the whole workflow share one 50-call budget. Splitting work into more steps does **not** reset it (see `developers.cloudflare.com/workflows/reference/limits/`).

Evidence: the Bengaluru run made ~1,000+ Geoapify place-details calls in a single workflow instance, which is impossible under Free — it ran under Paid/trial. The account is now on Free, so a full-scale area run cannot complete. A full-scale Chennai-scale run needs ~5,000–8,000 external subrequests per instance, above even the Paid default of 10,000 in worst cases.

## 2. Tier model

| | Demo tier (Free plan) | Full tier (Paid plan) |
|---|---|---|
| Purpose | Show Kripa a real, end-to-end product demo | Production-scale runs for the business |
| Subrequest cap per instance | ≤ ~45 external (headroom under 50) | 10,000 default; configurable up to 10M |
| Typical run size | ≤4 scored prospects | Hundreds |
| Discovery | 2 category searches + 5 place-details (manufacturer + trade interleaved) | All enabled categories × maxResultsPerCategory |
| Enrichment | ≤ 5 websites × 2 pages | Settings-driven (default 3 pages/site) |
| Extraction | ≤ 4 Groq calls | One per usable prospect |
| robots.txt | fetched (polite) | fetched |
| Code path | Same shared packages; bounded demo config | Unchanged production pipeline |
| Data | Real Geoapify/Groq/website fetches | Real fetches |
| UI badge | `Demo` | `Full` (disabled placeholder when Free) |

Both tiers share `@kripa/shared`, `@kripa/db`, and `@kripa/workflows`. The Full tier is preserved as the production path and exposed in the UI/docs as a placeholder requiring Workers Paid. The Demo tier is gated by `settings.demo`, so nothing scoring-related is hardcoded.

## 3. Demo subrequest budget (external calls per Workflow instance)

Conservative worst-case per site: DoH A+AAAA (2) + robots.txt fetch (1) + robots DoH if uncached (2) + homepage fetch (1) + up to one redirect hop (1) = **~7**. With internal `fetchPublicUrl` retries and Groq retries possible, still counted against the single instance budget.

- Discovery: 2 category searches (2) + 5 place-details (5) = **7**
- Enrichment: 5 sites × ~7 = **~35** worst case
- Extraction: 4 Groq calls + retries ≈ **6**
- **Worst case ≈ 48**, above the hard **45** guard; the guard stops gracefully. Real runs usually fetch fewer pages and use fewer retries.

Internal D1 calls stay well under the Free internal cap (1,000). A hard `externalSubrequestBudget` guard wraps injected `fetch` and throws `DemoBudgetExceeded` at call 46; the workflow stops gracefully (marks remaining prospects `not_scored` with `demo_limit`, emits a `run_warning`, completes the run) instead of failing hard.

Demo step retries are disabled (`{ retries: { limit: 0, delay: 0 } }` — `delay` is required by the `WorkflowStepConfig` type) so retries cannot multiply the budget.

## 4. Configuration (settings)

`packages/shared/src/settings.ts`:
- Add `DemoConfigSchema` + `DEMO_DEFAULTS`:
  ```
  { enabled: true, maxCategories: 2, maxPlaceDetails: 5,
    maxWebsites: 5, maxExtractions: 4, maxPagesPerProspect: 2,
    maxRedirects: 1, externalSubrequestBudget: 45 }
  ```
- Add `demo` to `SettingsConfigSchema` with `.default(DEMO_DEFAULTS)`. Schema defaults auto-fill missing fields on read, so previously stored settings stay valid — no data migration needed.

## 5. Run mode (model + migration)

`packages/shared/src/run.ts` + `packages/shared/src/api.ts`:
- `RunSchema.mode: z.enum(["demo", "full"])`; `RunCreateSchema.mode` default `"demo"`.

`packages/db/migrations/0005_demo_mode.sql`:
- Only: `ALTER TABLE runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'full';`
- No settings JSON rewrite; `SettingsConfigSchema` fills `demo` defaults on read.

`packages/db/src/types.ts` + `packages/db/src/queries/runs.ts`:
- `RunRow.mode: string`; `toRun(row).mode = row.mode`; `CreateRunInput.mode`; INSERT column `mode`; store `demo` caps snapshot in `plan_json` at create time.

## 6. Workflow (`apps/workflows/src/*`)

`index.ts`:
- Add a `load-run-config` step **before** discovery returning `{ mode, demo, enrichment }`.
- Build ONE `createBudgetedFetch(limit)`; inject into discovery, enrichment, and Groq.
- Wrap each phase in `try/catch(DemoBudgetExceeded)`: on hit, mark remaining prospects `not_scored`/`demo_limit`, skip remaining phases, finalize counts, emit `run_warning { code: "demo_limit" }`, complete (`status: completed`).
- Network-heavy `step.do` calls use `{ retries: { limit: 0, delay: 0 } }` on demo path.

`discovery.ts`:
- Extend `DiscoveryOptions` with `maxCategories?`/`maxPlaceDetails?`; cap category loop and details loop.

`enrichment.ts`:
- `enrichBatch(env, runId, config, limit, fetchImpl?)`; `enrichmentDeps(fetchImpl?)`; honor demo `maxPagesPerProspect`/`maxRedirects`.

`scoring.ts`:
- Accept `maxExtractions`; pass budgeted `fetchImpl` into `createGroqProvider`; stop loop after `maxExtractions`.

## 7. API (`apps/api/src/routes/runs.ts`)

- Accept `mode` on `POST /runs`; demo credit estimate via `estimateDiscoveryCredits(mode==='demo'?1:categories.length, mode==='demo'?demo.maxPlaceDetails:settings.discovery.maxResultsPerCategory)`; store `mode` in run row + plan snapshot; reject `mode:"full"` with 400 `paid_plan_required` when `settings.demo.enabled`.

## 8. UI (`apps/web/src/App.tsx`)

- `mode` state default `"demo"`.
- Full option `disabled={settings.demo.enabled}` with "Requires Workers Paid plan" placeholder text.
- Estimates use demo caps when mode=demo; POST body includes `mode`.
- Run list shows `Demo`/`Full` badge from `run.mode`.

## 9. Tests

- `apps/api/test/settings-config.test.ts`: add `demo` default assertions.
- New `apps/api/test/demo.test.ts`: `createBudgetedFetch` throws at N; discovery/enrichment caps.
- Keep `apps/api/test/discovery.test.ts`, `enrichment.test.ts`, `export.test.ts` green; run `npm run typecheck`, `npm test`, `npm run smoke`.

## 10. Deploy + validate

- Deploy; create a demo run over a small area; confirm it completes with ≤4 scored prospects.
- Check Workers observability: external subrequest count < 50, internal < 1,000.
- Confirm Full tier visible but not startable on Free.
- Recommend an initial **1-prospect probe** to empirically confirm per-instance budgeting before scaling caps.

## 11. Caveats

- Redirects and retries consume subrequests; the hard guard may stop early rather than overrun.
- Demo spends live Geoapify credits and Groq tokens — run once before the Kripa meeting and leave results.
- Full tier remains non-functional on Free; stated in UI/docs. Phase B `resource_limit` handling (already deployed) backstops any accidental full run.
- Do not commit unless asked.

## 12. Acceptance criteria

Met on 2026-12-12.

1. `npm run typecheck` clean; `npm test` green; `npm run smoke` passes.
2. A demo run completes end-to-end on Free with ≤ 50 external subrequests per instance.
3. UI shows Demo as default, Full as disabled paid-tier placeholder.
4. `NEW_PLAN.md` exists and tier info is added to `AGENTS.md`, `docs/PLAN.md`, `memory.md`.
