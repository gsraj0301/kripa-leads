#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${SMOKE_PORT:-8787}"
LOG="${TMPDIR:-/tmp}/kripa-smoke-wrangler.log"
BASE="http://127.0.0.1:${PORT}"

cd "$ROOT"

if [[ ! -f .dev.vars ]]; then
  echo "Missing .dev.vars. Copy .env and add ENVIRONMENT=development, AUTH_DEV_BYPASS=true." >&2
  exit 1
fi

echo "==> building web assets"
npm run build:web >/dev/null

echo "==> applying local D1 migrations"
npx wrangler d1 migrations apply leads-kripa --local >/dev/null

echo "==> seeding review fixture"
SEED_SQL="${TMPDIR:-/tmp}/kripa-review-seed.sql"
cat > "$SEED_SQL" <<'SQL'
DELETE FROM deliveries;
DELETE FROM do_not_contact_requests;
DELETE FROM prospect_snoozes;
DELETE FROM qualification_grid_attempts;
DELETE FROM qualification_grid_prospects;
DELETE FROM qualification_grid_reviewers;
DELETE FROM qualification_grids;
DELETE FROM do_not_contact;
DELETE FROM events WHERE run_id IN ('smoke-run', 'smoke-grid-run');
DELETE FROM prospects WHERE run_id IN ('smoke-run', 'smoke-grid-run');
DELETE FROM runs WHERE id IN ('smoke-run', 'smoke-grid-run');
INSERT INTO runs (id, area_text, resolved_place_id, resolved_label, segment_ids_json, include_previously_delivered, plan_json, segments_snapshot_json, scoring_snapshot_json, scoring_config_version, status, counts_json, created_at, updated_at)
VALUES ('smoke-run', 'Chennai', 'place-smoke', 'Chennai, TN, India', '["msme"]', 0, '{}', '{"segments":[]}', '{}', 1, 'completed', '{}', '2026-11-21T10:00:00.000Z', '2026-11-21T10:00:00.000Z');
INSERT INTO prospects (id, run_id, segment_id, company_key, name, website, phone, email, address, city, state, postcode, latitude, longitude, fit_score, fit_band, contactability_score, contactability_band, tags_json, facts_json, raw_json, score_explain_json, needs_manual_contact_research, provenance_json, enrichment_json, status, created_at, updated_at)
VALUES ('smoke-prospect', 'smoke-run', 'msme', 'smoke.example', 'Smoke Example Pvt Ltd', 'https://smoke.example/', '+919876543210', 'info@smoke.example', '1 Test Road', 'Chennai', 'Tamil Nadu', '600001', 13.08, 80.27, 55, 'low', 70, 'high', '{}', '{}', '{}', '{}', 0, '{}', '{}', 'scored', '2026-11-21T10:00:00.000Z', '2026-11-21T10:00:00.000Z');
INSERT INTO prospects (id, run_id, segment_id, company_key, name, website, phone, fit_score, fit_band, contactability_score, contactability_band, status, created_at, updated_at)
VALUES ('smoke-below', 'smoke-run', 'msme', 'smoke.below', 'Smoke Below Ltd', 'https://smoke-below.example/', '+919876543211', 30, 'below_floor', 60, 'medium', 'below_floor', '2026-11-21T10:00:00.000Z', '2026-11-21T10:00:00.000Z');
INSERT INTO prospects (id, run_id, segment_id, company_key, name, status, created_at, updated_at)
VALUES ('smoke-raw', 'smoke-run', 'msme', 'smoke.raw', 'Smoke Raw', 'raw', '2026-11-21T10:00:00.000Z', '2026-11-21T10:00:00.000Z');
INSERT INTO runs (id, area_text, resolved_place_id, resolved_label, segment_ids_json, include_previously_delivered, plan_json, segments_snapshot_json, scoring_snapshot_json, scoring_config_version, status, counts_json, created_at, updated_at)
VALUES ('smoke-grid-run', 'Bengaluru', 'place-grid-smoke', 'Bengaluru, KA, India', '["msme"]', 0, '{}', '{"segments":[]}', '{}', 1, 'completed', '{}', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z');
INSERT INTO prospects (id, run_id, segment_id, company_key, name, website, phone, email, address, city, state, postcode, fit_score, fit_band, contactability_score, contactability_band, tags_json, facts_json, raw_json, score_explain_json, needs_manual_contact_research, provenance_json, enrichment_json, status, created_at, updated_at)
VALUES
  ('grid-prospect-1', 'smoke-grid-run', 'msme', 'grid-one.example', 'Grid One Industries', 'https://grid-one.example/', '+919876500001', 'info@grid-one.example', '1 Grid Road', 'Bengaluru', 'Karnataka', '560001', 86, 'high', 75, 'high', '{}', '{}', '{}', '{}', 0, '{}', '{}', 'qualified', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z'),
  ('grid-prospect-2', 'smoke-grid-run', 'msme', 'grid-two.example', 'Grid Two Traders', 'https://grid-two.example/', '+919876500002', 'info@grid-two.example', '2 Grid Road', 'Bengaluru', 'Karnataka', '560002', 55, 'medium', 65, 'medium', '{}', '{}', '{}', '{}', 0, '{}', '{}', 'qualified', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z');
SQL
npx wrangler d1 execute leads-kripa --local --file "$SEED_SQL" >/dev/null

echo "==> starting wrangler dev on :${PORT}"
npx wrangler dev --port "$PORT" >"$LOG" 2>&1 &
PID=$!
cleanup() {
  kill "$PID" 2>/dev/null || true
  wait "$PID" 2>/dev/null || true
}
trap cleanup EXIT

for _ in $(seq 1 60); do
  if curl -sf "${BASE}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

curl -sf "${BASE}/api/health" >/dev/null || {
  echo "Health check failed. See ${LOG}." >&2
  exit 1
}

echo "==> checking health, session, segments"
curl -sf "${BASE}/api/health" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);
  if(!j.ok) throw new Error("health not ok");
  console.log("health ok:", j.environment);
});'

curl -sf "${BASE}/api/me" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);
  if(!j.actor?.email) throw new Error("missing actor");
  if(j.role!=="admin") throw new Error("expected dev bypass admin role, got "+j.role);
  if(j.logoutUrl!==null) throw new Error("expected no logout URL in dev mode");
  console.log("actor:", j.actor.email, "("+j.actor.mode+", "+j.role+")");
});'

curl -sf "${BASE}/api/segments" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);
  const ids=j.segments.map(x=>x.id);
  const expected="msme,manufacturer_distributor,pharma,retail,it_services,healthcare_hospitals,traders,ngos,construction,real_estate,media,finance,insurance,services";
  if(ids.join(",")!==expected) throw new Error("unexpected enabled segments: "+ids.join(","));
  console.log("enabled segments:", ids.join(","));
});'

echo "==> checking settings bootstrap and update"
curl -sf "${BASE}/api/settings" > "${TMPDIR:-/tmp}/kripa-settings.json"
node -e '
const fs=require("fs");
const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")).settings;
if(j.configVersion<1) throw new Error("bad version");
if(typeof j.provisional!=="boolean") throw new Error("missing provisional flag");
fs.writeFileSync(process.argv[2], JSON.stringify({segments:j.segments,rubrics:j.rubrics,retention:j.retention,discovery:j.discovery}));
' "${TMPDIR:-/tmp}/kripa-settings.json" "${TMPDIR:-/tmp}/kripa-settings-put.json"

curl -sf -X PUT -H 'content-type: application/json' \
  --data-binary "@${TMPDIR:-/tmp}/kripa-settings-put.json" \
  "${BASE}/api/settings" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).settings;
  if(j.approved!==false || j.provisional!==true) throw new Error("update should return to provisional");
  if(j.enrichment?.maxPagesPerProspect!==3 || j.enrichment?.respectRobots!==true) throw new Error("enrichment defaults missing");
  if(j.extraction?.maxInputChars!==3000 || j.extraction?.runTokenBudget!==140000) throw new Error("extraction defaults missing");
  if(j.scoring?.bands?.fit?.high!==80) throw new Error("scoring defaults missing");
  console.log("settings update ok, version", j.configVersion);
});'

curl -sf -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/settings/approve" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).settings;
  if(!j.approved || j.provisional) throw new Error("approval flags wrong");
  console.log("settings approval ok");
});'

echo "==> checking usage endpoint"
curl -sf "${BASE}/api/usage" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).usage;
  if(typeof j.geoapify?.used!=="number" || typeof j.geoapify?.available!=="number" || typeof j.geoapify?.held!=="number") {
    throw new Error("geoapify usage missing");
  }
  if(j.geoapify.available + j.geoapify.used + j.geoapify.held !== j.geoapify.dailyBudget) {
    throw new Error("usage accounting mismatch");
  }
  if(typeof j.groq?.remaining!=="number" || typeof j.queuedRuns!=="number") {
    throw new Error("groq or queue usage missing");
  }
  console.log("usage ok:", JSON.stringify(j.geoapify), "queued:", j.queuedRuns);
});'

echo "==> checking discovery routes"
curl -sf "${BASE}/api/runs" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);
  if(!Array.isArray(j.runs)) throw new Error("runs response missing array");
  console.log("runs listed:", j.runs.length);
});'

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -d '{"area":""}' "${BASE}/api/geocode")
[[ "$CODE" == "400" ]] || { echo "expected 400 for invalid geocode input, got $CODE" >&2; exit 1; }

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -d '{"areaText":"","segmentIds":[]}' "${BASE}/api/runs")
[[ "$CODE" == "400" ]] || { echo "expected 400 for invalid run input, got $CODE" >&2; exit 1; }

echo "==> checking cross-run review queue"
curl -sf "${BASE}/api/review/prospects" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);
  if(j.prospects.length!==4) throw new Error("expected 4 reviewable prospects across runs, got "+j.prospects.length);
  if(j.prospects.some(p=>p.status==="raw")) throw new Error("raw prospect leaked into review queue");
  const p=j.prospects.find(x=>x.id==="smoke-prospect");
  if(!p || p.runAreaText!=="Chennai" || p.runMode!=="full") throw new Error("missing run context in review queue");
  console.log("cross-run review queue ok");
});'

curl -sf "${BASE}/api/review/prospects?status=scored&manual=0" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);
  if(j.prospects.length!==1 || j.prospects[0].id!=="smoke-prospect") throw new Error("review queue filter failed");
  console.log("cross-run review filter ok");
});'

CODE=$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/review/prospects?status=bogus")
[[ "$CODE" == "400" ]] || { echo "expected 400 for invalid cross-run status filter, got $CODE" >&2; exit 1; }

echo "==> checking review routes"
curl -sf "${BASE}/api/runs/smoke-run/prospects?status=scored" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);
  if(j.prospects.length!==1) throw new Error("expected 1 scored prospect, got "+j.prospects.length);
  if(j.prospects[0].id!=="smoke-prospect") throw new Error("unexpected prospect");
  console.log("review list ok");
});'

curl -sf "${BASE}/api/runs/smoke-run/prospects?status=below_floor" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);
  if(j.prospects.length!==1 || j.prospects[0].id!=="smoke-below") {
    throw new Error("expected 1 below_floor prospect");
  }
  console.log("review filter ok");
});'

CODE=$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/runs/smoke-run/prospects?status=bogus")
[[ "$CODE" == "400" ]] || { echo "expected 400 for invalid status filter, got $CODE" >&2; exit 1; }

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH -H 'content-type: application/json' \
  -d '{"email":"not-an-email"}' "${BASE}/api/runs/smoke-run/prospects/smoke-prospect")
[[ "$CODE" == "400" ]] || { echo "expected 400 for invalid email, got $CODE" >&2; exit 1; }

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH -H 'content-type: application/json' \
  -d '{"website":"ftp://smoke.example/"}' "${BASE}/api/runs/smoke-run/prospects/smoke-prospect")
[[ "$CODE" == "400" ]] || { echo "expected 400 for non-http website, got $CODE" >&2; exit 1; }

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH -H 'content-type: application/json' \
  -d '{"phone":"12"}' "${BASE}/api/runs/smoke-run/prospects/smoke-prospect")
[[ "$CODE" == "400" ]] || { echo "expected 400 for invalid phone, got $CODE" >&2; exit 1; }

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-run/prospects/smoke-raw/approve")
[[ "$CODE" == "409" ]] || { echo "expected 409 when approving a raw prospect, got $CODE" >&2; exit 1; }

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-run/prospects/smoke-prospect/reset")
[[ "$CODE" == "409" ]] || { echo "expected 409 when resetting a scored prospect, got $CODE" >&2; exit 1; }

curl -sf -X PATCH -H 'content-type: application/json' \
  -d '{"phone":"+919000000001"}' \
  "${BASE}/api/runs/smoke-run/prospects/smoke-prospect" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).prospect;
  if(j.phone!=="+919000000001") throw new Error("phone not updated");
  console.log("contact edit ok");
});'

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X PATCH -H 'content-type: application/json' \
  -d '{"phone":null,"email":null,"website":null}' \
  "${BASE}/api/runs/smoke-run/prospects/smoke-prospect")
[[ "$CODE" == "400" ]] || { echo "expected 400 when clearing all contact channels, got $CODE" >&2; exit 1; }

curl -sf -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-run/prospects/smoke-prospect/approve" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).prospect;
  if(j.status!=="qualified") throw new Error("expected qualified, got "+j.status);
  console.log("approval ok");
});'

curl -sf "${BASE}/api/runs/smoke-run/events?prospectId=smoke-prospect" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);
  const types=j.events.map(e=>e.eventType);
  if(!types.includes("prospect_edited") || !types.includes("prospect_qualified")) {
    throw new Error("missing review events: "+types.join(","));
  }
  console.log("review events ok");
});'

curl -sf -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-run/prospects/smoke-prospect/reject" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).prospect;
  if(j.status!=="rejected") throw new Error("expected rejected, got "+j.status);
  console.log("rejection ok");
});'

curl -sf -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-run/prospects/smoke-prospect/reset" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).prospect;
  if(j.status!=="scored") throw new Error("expected scored, got "+j.status);
  console.log("review reset ok");
});'

curl -sf -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-run/prospects/smoke-below/approve" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).prospect;
  if(j.status!=="qualified") throw new Error("expected qualified, got "+j.status);
  console.log("below-floor approval ok");
});'

curl -sf "${BASE}/api/runs/smoke-run" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).run;
  if(j.counts.qualified!==1 || j.counts.belowFloor!==0 || j.counts.scored!==1) {
    throw new Error("review counts did not track approval: "+JSON.stringify(j.counts));
  }
  console.log("review counts after approval ok");
});'

curl -sf -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-run/prospects/smoke-below/reset" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).prospect;
  if(j.status!=="below_floor") throw new Error("expected below_floor, got "+j.status);
  console.log("below-floor reset ok");
});'

curl -sf "${BASE}/api/runs/smoke-run" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).run;
  if(j.counts.qualified!==0 || j.counts.rejected!==0 || j.counts.belowFloor!==1 || j.counts.scored!==1) {
    throw new Error("review counts did not restore: "+JSON.stringify(j.counts));
  }
  console.log("review counts ok");
});'

echo "==> checking export endpoint"
curl -sf "${BASE}/api/settings" > "${TMPDIR:-/tmp}/kripa-export-settings.json"
node -e '
const fs=require("fs");
const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")).settings;
j.exports.enabled=true;
fs.writeFileSync(process.argv[2], JSON.stringify({
  segments:j.segments,rubrics:j.rubrics,retention:j.retention,
  discovery:j.discovery,enrichment:j.enrichment,extraction:j.extraction,
  scoring:j.scoring,exports:j.exports,planYields:j.planYields,
}));
' "${TMPDIR:-/tmp}/kripa-export-settings.json" "${TMPDIR:-/tmp}/kripa-export-settings-put.json"
curl -sf -X PUT -H 'content-type: application/json' \
  --data-binary "@${TMPDIR:-/tmp}/kripa-export-settings-put.json" \
  "${BASE}/api/settings" >/dev/null

curl -sf -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-run/export" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);
  if(j.rowCount!==1) throw new Error("expected 1 exported prospect, got "+j.rowCount);
  if(!j.exportedCompanyKeys.includes("smoke.example")) throw new Error("missing smoke.example");
  console.log("export endpoint ok");
});'

curl -sf "${BASE}/api/runs/smoke-run" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s).run;
  if(j.status!=="exported") throw new Error("expected run status exported, got "+j.status);
  console.log("export status ok");
});'

CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-run/export")
[[ "$CODE" == "409" ]] || { echo "expected 409 on re-export after delivery, got $CODE" >&2; exit 1; }
echo "export shortfall ok"

echo "==> checking qualification grids, attempts, snooze, DNC, and reports"
TMP="${TMPDIR:-/tmp}"
GRID1=$(curl -sf -X POST -H 'content-type: application/json' \
  -d '{"name":"Smoke grid one","description":"Primary calling grid","segmentIds":["msme"],"reviewerEmails":["reviewer@kripa.tech"]}' \
  "${BASE}/api/grids" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(!j.grid?.id) throw new Error("grid create failed");if(j.grid.reviewerEmails[0]!=="reviewer@kripa.tech") throw new Error("reviewer not saved");console.log(j.grid.id);})')
echo "  grid1: ${GRID1}"

curl -sf -X POST -H 'content-type: application/json' -d '{"runId":"smoke-grid-run","fitBand":"high"}' \
  "${BASE}/api/grids/${GRID1}/candidates" > "${TMP}/kripa-grid-candidates1.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
if(j.meta.totalApproved!==1 || j.meta.eligible!==1) throw new Error("fitBand candidate filter failed: "+JSON.stringify(j.meta));
if(j.candidates[0].prospectId!=="grid-prospect-1") throw new Error("wrong high-fit candidate");
' "${TMP}/kripa-grid-candidates1.json"

curl -sf -X POST -H 'content-type: application/json' \
  -d '{"runId":"smoke-grid-run","fitBand":"high","prospectIds":["grid-prospect-1"]}' \
  "${BASE}/api/grids/${GRID1}/leads/bulk" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);if(j.added!==1) throw new Error("bulk add failed: "+JSON.stringify(j));
  if(j.grid.leadCount!==1) throw new Error("grid lead count wrong");
  console.log("  bulk add high-fit approved lead ok");
});'

curl -sf "${BASE}/api/grids/${GRID1}/leads" > "${TMP}/kripa-grid1-leads.json"
GRID1_LEAD=$(node -e 'const j=require(process.argv[1]);const l=j.leads.find(x=>x.prospectId==="grid-prospect-1");if(!l) throw new Error("grid1 lead missing");console.log(l.id);' "${TMP}/kripa-grid1-leads.json")
echo "  grid1 lead: ${GRID1_LEAD}"

# Log the first attempt on grid1, then move the lead and verify history preservation.
curl -sf "${BASE}/api/grids/${GRID1}/leads" > "${TMP}/kripa-grid1-leads.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const l=j.leads.find(x=>x.prospectId==="grid-prospect-1");
fs.writeFileSync(process.argv[2], JSON.stringify({expectedRevision:l.revision,expectedUpdatedAt:l.updatedAt,attemptDate:new Date().toISOString(),channel:"call",outcomeKey:"interested",note:"Spoke to owner; wants GST and audit help"}));
' "${TMP}/kripa-grid1-leads.json" "${TMP}/kripa-grid-attempt1.json"
curl -sf -X POST -H 'content-type: application/json' --data-binary "@${TMP}/kripa-grid-attempt1.json" \
  "${BASE}/api/grids/${GRID1}/leads/${GRID1_LEAD}/attempts" > "${TMP}/kripa-grid-attempt1-response.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const l=j.lead;if(l.stageKey!=="interested"||l.attemptsCount!==1||l.history.length!==1) throw new Error("attempt not applied: "+JSON.stringify(l));
fs.writeFileSync(process.argv[2], JSON.stringify({expectedRevision:l.revision,expectedUpdatedAt:l.updatedAt,attemptDate:"2020-01-01T00:00:00.000Z",channel:"call",outcomeKey:"no_response",note:"Old note"}));
' "${TMP}/kripa-grid-attempt1-response.json" "${TMP}/kripa-grid-attempt-old.json"

CODE=$(curl -s -o "${TMP}/kripa-grid-stale-attempt.json" -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -d '{"expectedRevision":0,"expectedUpdatedAt":"2020-01-01T00:00:00.000Z","attemptDate":"2026-12-23T10:00:00.000Z","channel":"call","outcomeKey":"no_response"}' \
  "${BASE}/api/grids/${GRID1}/leads/${GRID1_LEAD}/attempts")
[[ "$CODE" == "409" ]] || { echo "expected 409 stale attempt, got $CODE" >&2; exit 1; }
node -e '
const j=require(process.argv[1]);if(j.error?.code!=="stale_grid_lead"||j.error?.details?.currentLead?.stageKey!=="interested") throw new Error("stale conflict payload missing latest lead: "+JSON.stringify(j));
' "${TMP}/kripa-grid-stale-attempt.json"

CODE=$(curl -s -o "${TMP}/kripa-grid-backdated.json" -w '%{http_code}' -X POST -H 'content-type: application/json' \
  --data-binary "@${TMP}/kripa-grid-attempt-old.json" \
  "${BASE}/api/grids/${GRID1}/leads/${GRID1_LEAD}/attempts")
[[ "$CODE" == "400" ]] || { echo "expected 400 backdated attempt, got $CODE" >&2; exit 1; }
node -e 'const j=require(process.argv[1]);if(j.error?.code!=="backdated_attempt") throw new Error("wrong backdated error");' "${TMP}/kripa-grid-backdated.json"

# Create second grid and check duplicate blocking + explicit move.
GRID2=$(curl -sf -X POST -H 'content-type: application/json' \
  -d '{"name":"Smoke grid two","description":"Secondary calling grid","segmentIds":["msme"],"reviewerEmails":[]}' \
  "${BASE}/api/grids" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).grid.id));')
echo "  grid2: ${GRID2}"
curl -sf -X POST -H 'content-type: application/json' -d '{"runId":"smoke-grid-run"}' \
  "${BASE}/api/grids/${GRID2}/candidates" > "${TMP}/kripa-grid-candidates2.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const c=j.candidates.find(x=>x.prospectId==="grid-prospect-1");
if(!c||c.eligible||!c.duplicate||c.duplicate.otherGridName!=="Smoke grid one") throw new Error("duplicate conflict not shown: "+JSON.stringify(c));
if(j.meta.excludedDuplicate!==1||j.meta.eligible!==1) throw new Error("candidate meta wrong: "+JSON.stringify(j.meta));
fs.writeFileSync(process.argv[2], JSON.stringify({targetGridId:process.argv[3],expectedRevision:c.duplicate.otherRevision,expectedUpdatedAt:c.duplicate.otherUpdatedAt}));
fs.writeFileSync(process.argv[4], c.duplicate.otherLeadId);
' "${TMP}/kripa-grid-candidates2.json" "${TMP}/kripa-grid-move-body.json" "${GRID2}" "${TMP}/kripa-grid-other-lead-id.txt"
OTHER_LEAD_ID=$(cat "${TMP}/kripa-grid-other-lead-id.txt")

curl -sf -X POST -H 'content-type: application/json' \
  -d '{"runId":"smoke-grid-run","prospectIds":["grid-prospect-1"]}' \
  "${BASE}/api/grids/${GRID2}/leads/bulk" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  const j=JSON.parse(s);if(j.added!==0||j.skippedDuplicate!==1||j.duplicates.length!==1) throw new Error("duplicate bulk skip failed: "+JSON.stringify(j));
  console.log("  duplicate active-grid block ok");
});'

curl -sf -X POST -H 'content-type: application/json' \
  -d '{"runId":"smoke-grid-run","prospectIds":["grid-prospect-2"]}' \
  "${BASE}/api/grids/${GRID2}/leads/bulk" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(j.added!==1) throw new Error("second grid add failed");});'

# Force a stale revision to verify the move conflict path.
node -e '
const fs=require("fs");const b=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
b.expectedRevision=b.expectedRevision+99;
fs.writeFileSync(process.argv[2], JSON.stringify(b));
' "${TMP}/kripa-grid-move-body.json" "${TMP}/kripa-grid-move-stale-body.json"
CODE=$(curl -s -o "${TMP}/kripa-grid-stale-move.json" -w '%{http_code}' -X POST -H 'content-type: application/json' \
  --data-binary "@${TMP}/kripa-grid-move-stale-body.json" \
  "${BASE}/api/grids/${GRID1}/leads/${OTHER_LEAD_ID}/move")
[[ "$CODE" == "409" ]] || { echo "expected 409 stale move, got $CODE" >&2; exit 1; }
node -e 'const j=require(process.argv[1]);if(j.error?.code!=="stale_grid_lead") throw new Error("stale move payload wrong");' "${TMP}/kripa-grid-stale-move.json"
curl -sf -X POST -H 'content-type: application/json' -d '{"runId":"smoke-grid-run"}' \
  "${BASE}/api/grids/${GRID2}/candidates" > "${TMP}/kripa-grid-candidates2.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const c=j.candidates.find(x=>x.prospectId==="grid-prospect-1");
if(!c?.duplicate||c.duplicate.latestStageLabel!=="Interested") throw new Error("updated duplicate stage missing");
fs.writeFileSync(process.argv[2], JSON.stringify({targetGridId:process.argv[3],expectedRevision:c.duplicate.otherRevision,expectedUpdatedAt:c.duplicate.otherUpdatedAt}));
' "${TMP}/kripa-grid-candidates2.json" "${TMP}/kripa-grid-move-body.json" "${GRID2}"
curl -sf -X POST -H 'content-type: application/json' --data-binary "@${TMP}/kripa-grid-move-body.json" \
  "${BASE}/api/grids/${GRID1}/leads/${OTHER_LEAD_ID}/move" > "${TMP}/kripa-grid-move-response.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
if(!j.moved||j.lead.gridId!==process.argv[2]||j.lead.history.length!==1||j.lead.stageKey!=="interested") throw new Error("move did not preserve history: "+JSON.stringify(j));
' "${TMP}/kripa-grid-move-response.json" "${GRID2}"
echo "  move preserves call history ok"

# Service interest and follow-up edit plus stale conflict.
curl -sf "${BASE}/api/grids/${GRID2}/leads" > "${TMP}/kripa-grid2-leads.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const l=j.leads.find(x=>x.prospectId==="grid-prospect-1");
fs.writeFileSync(process.argv[2], JSON.stringify({expectedRevision:l.revision,expectedUpdatedAt:l.updatedAt,serviceInterestKeys:["gst","audit"],followUpDate:"2027-01-15"}));
fs.writeFileSync(process.argv[3], l.id);
' "${TMP}/kripa-grid2-leads.json" "${TMP}/kripa-grid-patch.json" "${TMP}/kripa-grid2-high-lead.txt"
HIGH_LEAD=$(cat "${TMP}/kripa-grid2-high-lead.txt")
curl -sf -X PATCH -H 'content-type: application/json' --data-binary "@${TMP}/kripa-grid-patch.json" \
  "${BASE}/api/grids/${GRID2}/leads/${HIGH_LEAD}" > "${TMP}/kripa-grid-patch-response.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
if(j.lead.serviceInterestKeys.join(",")!=="gst,audit"||j.lead.followUpDate!=="2027-01-15") throw new Error("lead metadata not saved");
fs.writeFileSync(process.argv[2], JSON.stringify({expectedRevision:j.lead.revision,expectedUpdatedAt:j.lead.updatedAt,serviceInterestKeys:["gst"],followUpDate:null}));
' "${TMP}/kripa-grid-patch-response.json" "${TMP}/kripa-grid-patch2.json"
CODE=$(curl -s -o "${TMP}/kripa-grid-stale-patch.json" -w '%{http_code}' -X PATCH -H 'content-type: application/json' \
  -d '{"expectedRevision":0,"expectedUpdatedAt":"2020-01-01T00:00:00.000Z","followUpDate":"2027-02-01"}' \
  "${BASE}/api/grids/${GRID2}/leads/${HIGH_LEAD}")
[[ "$CODE" == "409" ]] || { echo "expected 409 stale lead edit, got $CODE" >&2; exit 1; }
node -e '
const j=require(process.argv[1]);if(j.error?.code!=="stale_grid_lead"||!j.error?.details?.currentLead) throw new Error("stale lead patch missing current lead");
' "${TMP}/kripa-grid-stale-patch.json"
echo "  service/follow-up edit and stale conflict ok"

# Snooze via Not interested on medium lead.
curl -sf "${BASE}/api/grids/${GRID2}/leads" > "${TMP}/kripa-grid2-leads.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const l=j.leads.find(x=>x.prospectId==="grid-prospect-2");
if(!l) throw new Error("medium lead missing");
fs.writeFileSync(process.argv[2], JSON.stringify({expectedRevision:l.revision,expectedUpdatedAt:l.updatedAt,attemptDate:new Date().toISOString(),channel:"call",outcomeKey:"not_interested",note:"Not interested right now"}));
fs.writeFileSync(process.argv[3], l.id);
' "${TMP}/kripa-grid2-leads.json" "${TMP}/kripa-grid-snooze-attempt.json" "${TMP}/kripa-grid2-medium-lead.txt"
MEDIUM_LEAD=$(cat "${TMP}/kripa-grid2-medium-lead.txt")
curl -sf -X POST -H 'content-type: application/json' --data-binary "@${TMP}/kripa-grid-snooze-attempt.json" \
  "${BASE}/api/grids/${GRID2}/leads/${MEDIUM_LEAD}/attempts" > "${TMP}/kripa-grid-snooze-response.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
if(!j.lead.hidden||j.lead.hiddenReason!=="snoozed"||!j.lead.snoozedUntil||j.lead.stageKey!=="not_interested") throw new Error("snooze did not hide lead: "+JSON.stringify(j.lead));
' "${TMP}/kripa-grid-snooze-response.json"
echo "  not-interested snooze ok"

# Calling report: 2 called companies, 1 interested, 50%.
curl -sf "${BASE}/api/reports/calling?from=2020-01-01&to=2030-01-01&runId=smoke-grid-run" > "${TMP}/kripa-grid-report1.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")).report;
if(j.calledCompanies!==2||j.interestedCompanies!==1||j.interestRate!==50||j.qualifiedOpportunities!==0) throw new Error("report totals wrong: "+JSON.stringify(j));
const high=j.byFitBand.find(r=>r.key==="high");if(high.called!==1||high.interested!==1||high.interestRate!==100) throw new Error("high fit band wrong");
const medium=j.byFitBand.find(r=>r.key==="medium");if(medium.called!==1||medium.interested!==0) throw new Error("medium fit band wrong");
const msme=j.byBusinessType.find(r=>r.key==="msme");if(msme.called!==2) throw new Error("business type aggregation wrong");
console.log("  calling report calibration ok");
' "${TMP}/kripa-grid-report1.json"

# Opt-out: dismiss requires note, restores stage/hides and voids attempt.
curl -sf "${BASE}/api/grids/${GRID2}/leads" > "${TMP}/kripa-grid2-leads.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const l=j.leads.find(x=>x.prospectId==="grid-prospect-1");
fs.writeFileSync(process.argv[2], JSON.stringify({expectedRevision:l.revision,expectedUpdatedAt:l.updatedAt,attemptDate:new Date().toISOString(),channel:"call",outcomeKey:"asked_not_to_contact",note:"Asked us not to call again"}));
' "${TMP}/kripa-grid2-leads.json" "${TMP}/kripa-grid-optout-attempt.json"
curl -sf -X POST -H 'content-type: application/json' --data-binary "@${TMP}/kripa-grid-optout-attempt.json" \
  "${BASE}/api/grids/${GRID2}/leads/${HIGH_LEAD}/attempts" > "${TMP}/kripa-grid-optout-response.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
if(!j.lead.hidden||!j.lead.pendingDoNotContact||j.lead.hiddenReason!=="opt_out_pending") throw new Error("opt-out did not hide lead");
' "${TMP}/kripa-grid-optout-response.json"
curl -sf "${BASE}/api/do-not-contact-requests?status=pending" > "${TMP}/kripa-grid-dnc-pending.json"
DNC_ID=$(node -e 'const j=require(process.argv[1]);if(j.requests.length!==1) throw new Error("expected 1 pending DNC request, got "+j.requests.length);if(!j.requests[0].memberships.length) throw new Error("memberships missing");console.log(j.requests[0].id);' "${TMP}/kripa-grid-dnc-pending.json")
CODE=$(curl -s -o "${TMP}/kripa-grid-dismiss-missing-note.json" -w '%{http_code}' -X POST -H 'content-type: application/json' \
  -d '{"action":"dismiss"}' "${BASE}/api/do-not-contact-requests/${DNC_ID}/resolve")
[[ "$CODE" == "400" ]] || { echo "expected 400 dismiss without note, got $CODE" >&2; exit 1; }
curl -sf -X POST -H 'content-type: application/json' \
  -d '{"action":"dismiss","note":"Caller reached wrong business; verified with owner"}' \
  "${BASE}/api/do-not-contact-requests/${DNC_ID}/resolve" > "${TMP}/kripa-grid-dismiss-response.json"
node -e 'const j=require(process.argv[1]);if(j.request.status!=="dismissed") throw new Error("dismiss failed");' "${TMP}/kripa-grid-dismiss-response.json"
curl -sf "${BASE}/api/grids/${GRID2}/leads" > "${TMP}/kripa-grid2-after-dismiss.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const l=j.leads.find(x=>x.id===process.argv[2]);
if(!l||l.hidden||l.stageKey!=="interested"||l.attemptsCount!==1||l.history.length!==2) throw new Error("dismiss did not restore prior stage/visibility: "+JSON.stringify(l));
if(!l.history.some(a=>a.outcomeKey==="asked_not_to_contact"&&a.voidedAt)) throw new Error("dismissed attempt not voided");
' "${TMP}/kripa-grid2-after-dismiss.json" "${HIGH_LEAD}"
curl -sf "${BASE}/api/reports/calling?from=2020-01-01&to=2030-01-01&runId=smoke-grid-run" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s).report;if(j.calledCompanies!==2||j.interestedCompanies!==1) throw new Error("dismissed attempt leaked into report");});
'
echo "  opt-out dismiss restores prior stage and voids attempt ok"

# Log opt-out again and confirm permanent DNC.
curl -sf "${BASE}/api/grids/${GRID2}/leads" > "${TMP}/kripa-grid2-leads.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const l=j.leads.find(x=>x.prospectId==="grid-prospect-1");
fs.writeFileSync(process.argv[2], JSON.stringify({expectedRevision:l.revision,expectedUpdatedAt:l.updatedAt,attemptDate:new Date().toISOString(),channel:"call",outcomeKey:"asked_not_to_contact",note:"Owner confirmed do not contact"}));
' "${TMP}/kripa-grid2-leads.json" "${TMP}/kripa-grid-optout-attempt2.json"
curl -sf -X POST -H 'content-type: application/json' --data-binary "@${TMP}/kripa-grid-optout-attempt2.json" \
  "${BASE}/api/grids/${GRID2}/leads/${HIGH_LEAD}/attempts" >/dev/null
DNC_ID2=$(curl -sf "${BASE}/api/do-not-contact-requests?status=pending" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(j.requests.length!==1) throw new Error("expected second pending request");console.log(j.requests[0].id);})')
curl -sf -X POST -H 'content-type: application/json' -d '{"action":"confirm","note":"Confirmed on call"}' \
  "${BASE}/api/do-not-contact-requests/${DNC_ID2}/resolve" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(j.request.status!=="confirmed"||j.request.memberships[0]?.hidden!==true) throw new Error("confirm failed: "+JSON.stringify(j));});
'
curl -sf "${BASE}/api/grids/${GRID2}/leads" > "${TMP}/kripa-grid2-after-confirm.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
const l=j.leads.find(x=>x.id===process.argv[2]);
if(!l||!l.hidden||l.hiddenReason!=="do_not_contact"||!l.suppressed) throw new Error("confirmed DNC not hidden: "+JSON.stringify(l));
' "${TMP}/kripa-grid2-after-confirm.json" "${HIGH_LEAD}"
curl -sf "${BASE}/api/do-not-contact-requests?status=pending" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);if(j.requests.length!==0) throw new Error("pending queue not cleared");});
'
echo "  opt-out confirm writes permanent DNC ok"

# Review reject/reset removes active grid memberships while retaining call history.
curl -sf -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-grid-run/prospects/grid-prospect-1/reject" >/dev/null
curl -sf -X POST -H 'content-type: application/json' -d '{}' \
  "${BASE}/api/runs/smoke-grid-run/prospects/grid-prospect-2/reset" >/dev/null
curl -sf "${BASE}/api/grids/${GRID2}/leads" > "${TMP}/kripa-grid2-after-review.json"
node -e '
const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
if(j.leads.some(x=>x.prospectId==="grid-prospect-1"||x.prospectId==="grid-prospect-2")) throw new Error("review reject/reset left active grid memberships");
' "${TMP}/kripa-grid2-after-review.json"
curl -sf "${BASE}/api/reports/calling?from=2020-01-01&to=2030-01-01&runId=smoke-grid-run" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s).report;if(j.calledCompanies!==2||j.interestedCompanies!==1) throw new Error("call history lost after review reject/reset");});
'
echo "  review reject/reset removes active grid memberships, keeps history ok"

echo "==> checking invalid input and API 404"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X PUT -H 'content-type: application/json' \
  -d '{"segments":[],"rubrics":{},"retention":{}}' "${BASE}/api/settings")
[[ "$CODE" == "400" ]] || { echo "expected 400 for invalid settings, got $CODE" >&2; exit 1; }

CODE=$(curl -s -o /dev/null -w '%{http_code}' "${BASE}/api/nope")
[[ "$CODE" == "404" ]] || { echo "expected 404 for unknown API route, got $CODE" >&2; exit 1; }

echo "==> checking static shell"
curl -sf "${BASE}/" | grep -q '<title>Kripa Leads</title>'

cleanup
trap - EXIT

echo "==> resetting local settings and events"
npx wrangler d1 execute leads-kripa --local \
  --command "DELETE FROM do_not_contact_requests; DELETE FROM prospect_snoozes; DELETE FROM qualification_grid_attempts; DELETE FROM qualification_grid_prospects; DELETE FROM qualification_grid_reviewers; DELETE FROM qualification_grids; DELETE FROM do_not_contact; DELETE FROM prospects; DELETE FROM deliveries; DELETE FROM runs; DELETE FROM settings; DELETE FROM events;" >/dev/null

echo "smoke test passed"
