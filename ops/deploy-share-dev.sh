#!/usr/bin/env bash
set -euo pipefail

# Deploy the fail-closed Context dev share Worker with fresh release WASM + web build.
# Asymmetric Ed25519: derives ONLY the public key from CANVAS_SHARE_SIGNING_KEY (private seed never leaves Neutron).

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${CONTEXT_DEV_ENV_FILE:-$HOME/.config/context/dev.env}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE (copy ops/context-server-dev.env.example and generate secrets)." >&2
  exit 1
fi

set -a
# shellcheck source=/dev/null
source "$ENV_FILE"
set +a

: "${CANVAS_ORIGIN_SECRET:?CANVAS_ORIGIN_SECRET must be set in $ENV_FILE}"
: "${CANVAS_SHARE_SIGNING_KEY:?CANVAS_SHARE_SIGNING_KEY must be set in $ENV_FILE}"
KID="${CANVAS_SHARE_KID:-k1}"

WRANGLER_CONFIG="${WRANGLER_CONFIG:-wrangler.local.jsonc}"
if [[ ! -f "$ROOT_DIR/apps/canvas-share-worker/$WRANGLER_CONFIG" ]]; then
  echo "Missing apps/canvas-share-worker/$WRANGLER_CONFIG (copy wrangler.jsonc and fill in domain/KV/origin)." >&2
  exit 1
fi

echo "[deploy-share-dev] Building release WASM and canvas-web static bundle..."
(cd "$ROOT_DIR" && just build-wasm-release && pnpm --filter @context/canvas-web build)

echo "[deploy-share-dev] Deploying Worker canvas-share-dev..."
(cd "$ROOT_DIR/apps/canvas-share-worker" && pnpm dlx --allow-build=esbuild,workerd wrangler deploy -c "$WRANGLER_CONFIG")

echo "[deploy-share-dev] Syncing ORIGIN_SHARED_SECRET and Ed25519 public verify key..."
SHARE_VERIFY_KEYS_JSON="$(
  node -e '
    const { createPrivateKey, createPublicKey } = require("node:crypto");
    const [kid, seedB64] = process.argv.slice(1);
    const seed = Buffer.from(seedB64, "base64url");
    if (seed.length !== 32) throw new Error("CANVAS_SHARE_SIGNING_KEY must be 32 bytes");
    const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
    const spki = createPublicKey(createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" }))
      .export({ format: "der", type: "spki" });
    const pubB64 = spki.subarray(spki.length - 32).toString("base64url");
    process.stdout.write(JSON.stringify({ [kid]: pubB64 }));
  ' "$KID" "$CANVAS_SHARE_SIGNING_KEY"
)"
printf '%s' "$CANVAS_ORIGIN_SECRET" | (cd "$ROOT_DIR/apps/canvas-share-worker" && pnpm dlx --allow-build=esbuild,workerd wrangler secret put ORIGIN_SHARED_SECRET -c "$WRANGLER_CONFIG")
printf '%s' "$SHARE_VERIFY_KEYS_JSON" | (cd "$ROOT_DIR/apps/canvas-share-worker" && pnpm dlx --allow-build=esbuild,workerd wrangler secret put SHARE_VERIFY_KEYS_JSON -c "$WRANGLER_CONFIG")

echo "[deploy-share-dev] Done. Private signing seed never left Neutron."
