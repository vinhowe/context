#!/usr/bin/env bash
# Build Context, the Chrome extension, and ship the unpacked dist to photon:~/dev/context.
# Load it in Chrome via chrome://extensions → Developer mode → Load unpacked. A redeploy is picked
# up within a minute: the service worker watches build.txt and reloads itself (fresh.ts).
set -e
cd "$(dirname "$0")/../packages/context"
pnpm exec vite build
rsync -az --delete dist/ photon:dev/context/
echo "shipped -> photon:~/dev/context"
