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
DELETE FROM events WHERE run_id = 'smoke-run';
DELETE FROM prospects WHERE run_id = 'smoke-run';
DELETE FROM runs WHERE id = 'smoke-run';
INSERT INTO runs (id, area_text, resolved_place_id, resolved_label, segment_ids_json, include_previously_delivered, plan_json, segments_snapshot_json, scoring_snapshot_json, scoring_config_version, status, counts_json, created_at, updated_at)
VALUES ('smoke-run', 'Chennai', 'place-smoke', 'Chennai, TN, India', '["msme"]', 0, '{}', '{"segments":[]}', '{}', 1, 'completed', '{}', '2026-11-21T10:00:00.000Z', '2026-11-21T10:00:00.000Z');
INSERT INTO prospects (id, run_id, segment_id, company_key, name, website, phone, email, address, city, state, postcode, latitude, longitude, fit_score, fit_band, contactability_score, contactability_band, tags_json, facts_json, raw_json, score_explain_json, needs_manual_contact_research, provenance_json, enrichment_json, status, created_at, updated_at)
VALUES ('smoke-prospect', 'smoke-run', 'msme', 'smoke.example', 'Smoke Example Pvt Ltd', 'https://smoke.example/', '+919876543210', 'info@smoke.example', '1 Test Road', 'Chennai', 'Tamil Nadu', '600001', 13.08, 80.27, 55, 'low', 70, 'high', '{}', '{}', '{}', '{}', 0, '{}', '{}', 'scored', '2026-11-21T10:00:00.000Z', '2026-11-21T10:00:00.000Z');
INSERT INTO prospects (id, run_id, segment_id, company_key, name, website, phone, fit_score, fit_band, contactability_score, contactability_band, status, created_at, updated_at)
VALUES ('smoke-below', 'smoke-run', 'msme', 'smoke.below', 'Smoke Below Ltd', 'https://smoke-below.example/', '+919876543211', 30, 'below_floor', 60, 'medium', 'below_floor', '2026-11-21T10:00:00.000Z', '2026-11-21T10:00:00.000Z');
INSERT INTO prospects (id, run_id, segment_id, company_key, name, status, created_at, updated_at)
VALUES ('smoke-raw', 'smoke-run', 'msme', 'smoke.raw', 'Smoke Raw', 'raw', '2026-11-21T10:00:00.000Z', '2026-11-21T10:00:00.000Z');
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
  if(j.prospects.length!==2) throw new Error("expected 2 reviewable prospects across runs, got "+j.prospects.length);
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
  --command "DELETE FROM prospects; DELETE FROM deliveries; DELETE FROM runs; DELETE FROM settings; DELETE FROM events;" >/dev/null

echo "smoke test passed"
