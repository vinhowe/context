#!/usr/bin/env bash
# Build Context, the Chrome extension, and ship the unpacked dist to photon:~/dev/context.
# Load it in Chrome via chrome://extensions → Developer mode → Load unpacked. After a redeploy,
# hit the extension's reload button there (Chrome won't pick up changed files by itself).
set -e
cd /home/user/dev/note-agent/packages/context
pnpm exec vite build
rsync -az --delete dist/ photon:dev/context/
echo "shipped -> photon:~/dev/context"
