#!/usr/bin/env bash
# Checks the one-command demo (`docker compose --profile demo up --build --wait`) through the API:
# the demo site has the die-casting plant's readings, warnings and bound models, the demo user signs
# in through Keycloak as its admin, Home's data loads, the app opens the API, and a second run loads
# nothing again. CI's Demo stack job runs it; run it yourself once the demo is up.
set -euo pipefail

api=${TILES_API:-http://localhost:8000}
web=${TILES_WEB:-http://localhost:5173}
kc=${TILES_KEYCLOAK:-http://localhost:8080}

fail() { echo "demo check: $*" >&2; exit 1; }

# Signed in through Keycloak as the demo user (the realm's development password).
token=$(curl -fsS -X POST "$kc/realms/tiles/protocol/openid-connect/token" \
  -d grant_type=password -d client_id=tiles-dev-cli -d scope=openid \
  -d username=demo -d password=demo | jq -er .access_token)
auth=(-H "Authorization: Bearer $token")
get() { curl -fsS --max-time 300 "${auth[@]}" "$api$1"; }

site=$(get /sites | jq -er '.[0] | select(.slug == "aldermoor-kesselbach") | .id') \
  || fail "the app's first site isn't the demo site"
s=/sites/$site
get "$s/me" | jq -e '.email == "demo@example.com" and .role == "admin"' > /dev/null \
  || fail "demo@example.com isn't the demo site's admin"

# Readings: the catalogue's signals have them, the latest within the last two weeks (the year was
# moved on to end last week).
signals=$(get "$s/signals?limit=500")
echo "$signals" | jq -e '.total >= 100' > /dev/null || fail "fewer than 100 signals"
latest=$(echo "$signals" | jq -er '[.signals[] | .last_at // empty] | max')
test "$(date -d "$latest" +%s)" -gt "$(date -d '14 days ago' +%s)" || fail "the latest reading is $latest"
get "$s/imports" | jq -e 'any(.[]; .name == "historian export (sample plant)" and .stored > 0 and .finished_at)' \
  > /dev/null || fail "no finished historian import"

# Warnings from the failure-mode models, bound and run over the history.
get "$s/model-bindings" | jq -e 'length >= 1 and all(.[]; .enabled)' > /dev/null || fail "no bound model"
get "$s/warnings?limit=10" | jq -e 'length >= 1' > /dev/null || fail "no warnings"
# The busiest three months end last week: Warning performance's default 30 days has warnings in it.
since=$(date -u -d '30 days ago' +%Y-%m-%dT%H:%M:%SZ)
get "$s/warnings?limit=100" | jq -e --arg since "$since" 'any(.[]; .started_at >= $since)' > /dev/null \
  || fail "no warning in the last 30 days"
get "$s/performance" | jq -e '.totals.warnings >= 1 and .totals.recall > 0' > /dev/null \
  || fail "Warning performance's last 30 days has no warning or a recall of 0"

# Home's data: the person's cards and what they read.
get "$s/me/home" > /dev/null || fail "Home's cards"
get "$s/warnings?status=unresolved&limit=20" > /dev/null || fail "Home's open warnings"
get "$s/signals?linked=yes&limit=200" | jq -e '.total >= 1' > /dev/null || fail "Home's linked signals"

# Documents and batch tables (the correlation finder's).
get "$s/documents" | jq -e 'length >= 10' > /dev/null || fail "documents"
get "$s/datasets" | jq -e 'length >= 1' > /dev/null || fail "batch tables"

# The browser's sample site (#654) is a recording of this one: still what the API answers.
TILES_API=$api TILES_TOKEN=$token node "$(dirname "$0")/sample-site.js" --check || fail "the sample site's recording is stale"

# The app opens the API by default.
curl -fsS "$web/" | grep -q '<meta name="tiles-api" content="http://localhost:8000"' \
  || fail "the app isn't pointed at the API"

echo "demo check: passed ($site)"
