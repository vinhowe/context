#!/usr/bin/env bash
# Build Context, the Chrome extension, and ship the unpacked dist to $DEPLOY_MAC_HOST:~/dev/context.
# Load it in Chrome via chrome://extensions -> Developer mode -> Load unpacked. A redeploy is picked
# up within a minute: the service worker watches build.txt and reloads itself (fresh.ts).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/load-env.sh
source "${ROOT}/scripts/lib/load-env.sh"
context_load_env "${ROOT}"
REMOTE="${DEPLOY_MAC_HOST:?Set DEPLOY_MAC_HOST in .env}"
cd "${ROOT}/packages/context"
pnpm build
rsync -az --delete dist/ "${REMOTE}:dev/context/"
echo "shipped -> ${REMOTE}:~/dev/context"
