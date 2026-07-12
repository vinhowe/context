#!/usr/bin/env bash
# One-shot deploy for the notes@example.com email pipeline. Reads the Cloudflare token from
# ~/.cf-token. Idempotent: safe to re-run. Creates the KV namespace, deploys the Worker,
# enables Email Routing, and routes notes@example.com -> the Worker.
set -euo pipefail
cd "$(dirname "$0")/.."

TOKEN="$(cat ~/.cf-token)"
export CLOUDFLARE_API_TOKEN="$TOKEN"
DOMAIN="example.com"
ADDRESS="notes@example.com"
WORKER="notes-email-inbox"
API="https://api.cloudflare.com/client/v4"
auth=(-H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json")

jqr() { jq -r "$1"; }

echo "== resolving account + zone =="
ACCOUNT_ID="$(curl -s "${auth[@]}" "$API/accounts" | jqr '.result[0].id')"
ZONE_ID="$(curl -s "${auth[@]}" "$API/zones?name=$DOMAIN" | jqr '.result[0].id')"
[ -n "$ACCOUNT_ID" ] && [ "$ACCOUNT_ID" != "null" ] || { echo "no account (token scope?)"; exit 1; }
[ -n "$ZONE_ID" ] && [ "$ZONE_ID" != "null" ] || { echo "no zone for $DOMAIN (token scope?)"; exit 1; }
export CLOUDFLARE_ACCOUNT_ID="$ACCOUNT_ID"
echo "account=$ACCOUNT_ID zone=$ZONE_ID"

echo "== KV namespace (create or reuse) =="
KV_TITLE="notes-email-inbox"
KV_ID="$(curl -s "${auth[@]}" "$API/accounts/$ACCOUNT_ID/storage/kv/namespaces?per_page=100" \
  | jqr ".result[] | select(.title==\"$KV_TITLE\") | .id")"
if [ -z "$KV_ID" ]; then
  KV_ID="$(curl -s "${auth[@]}" -X POST "$API/accounts/$ACCOUNT_ID/storage/kv/namespaces" \
    --data "{\"title\":\"$KV_TITLE\"}" | jqr '.result.id')"
fi
[ -n "$KV_ID" ] && [ "$KV_ID" != "null" ] || { echo "KV namespace failed"; exit 1; }
echo "kv=$KV_ID"
# Patch wrangler.toml so the Worker binds to this namespace.
sed -i "s/^id = \".*\"/id = \"$KV_ID\"/" wrangler.toml

echo "== install deps + deploy worker =="
# pnpm skips dependency build scripts by default, so wrangler's native cruft (sharp) never
# tries to compile from source. Only postal-mime needs bundling into the Worker.
[ -d node_modules/postal-mime ] || pnpm install --config.confirmModulesPurge=false
pnpm exec wrangler deploy

echo "== enable Email Routing + DNS =="
# Adds the Cloudflare MX/SPF records for the zone, then flips routing on.
curl -s "${auth[@]}" -X POST "$API/zones/$ZONE_ID/email/routing/dns" --data '{}' | jqr '{dns: .success, errors: [.errors[]?.message]}'
curl -s "${auth[@]}" -X POST "$API/zones/$ZONE_ID/email/routing/enable" --data '{}' | jqr '{enable: .success, errors: [.errors[]?.message]}'

echo "== route $ADDRESS -> $WORKER (create or update) =="
RULE_ID="$(curl -s "${auth[@]}" "$API/zones/$ZONE_ID/email/routing/rules?per_page=100" \
  | jqr ".result[] | select(.matchers[0].value==\"$ADDRESS\") | .tag")"
RULE_BODY="$(cat <<JSON
{"name":"notes to worker","enabled":true,
 "matchers":[{"type":"literal","field":"to","value":"$ADDRESS"}],
 "actions":[{"type":"worker","value":["$WORKER"]}]}
JSON
)"
if [ -z "$RULE_ID" ]; then
  curl -s "${auth[@]}" -X POST "$API/zones/$ZONE_ID/email/routing/rules" --data "$RULE_BODY" | jqr '.success'
else
  curl -s "${auth[@]}" -X PUT "$API/zones/$ZONE_ID/email/routing/rules/$RULE_ID" --data "$RULE_BODY" | jqr '.success'
fi

echo
echo "DONE. account=$ACCOUNT_ID zone=$ZONE_ID kv=$KV_ID"
echo "Set these on the server: NOTE_AGENT_CF_ACCOUNT=$ACCOUNT_ID NOTE_AGENT_CF_KV=$KV_ID"
