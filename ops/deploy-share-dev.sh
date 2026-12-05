#!/usr/bin/env bash
set -euo pipefail

# Deploy the fail-closed Context dev share Worker with fresh release WASM + web build.
# Guest share links use 256-bit post-quantum opaque (`ctx_s2_...`) tokens indexed in Cloudflare KV.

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

WRANGLER_CONFIG="${WRANGLER_CONFIG:-wrangler.local.jsonc}"
if [[ ! -f "$ROOT_DIR/apps/canvas-share-worker/$WRANGLER_CONFIG" ]]; then
  echo "Missing apps/canvas-share-worker/$WRANGLER_CONFIG (copy wrangler.jsonc and fill in domain/KV/origin)." >&2
  exit 1
fi

echo "[deploy-share-dev] Building release WASM and canvas-web static bundle..."
(cd "$ROOT_DIR" && just build-wasm-release && pnpm --filter @context/canvas-web build)

echo "[deploy-share-dev] Deploying Worker canvas-share-dev..."
(cd "$ROOT_DIR/apps/canvas-share-worker" && pnpm dlx --allow-build=esbuild,workerd wrangler deploy -c "$WRANGLER_CONFIG")

echo "[deploy-share-dev] Syncing ORIGIN_SHARED_SECRET..."
printf '%s' "$CANVAS_ORIGIN_SECRET" | (cd "$ROOT_DIR/apps/canvas-share-worker" && pnpm dlx --allow-build=esbuild,workerd wrangler secret put ORIGIN_SHARED_SECRET -c "$WRANGLER_CONFIG")

echo "[deploy-share-dev] Done."
