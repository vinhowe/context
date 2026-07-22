#!/usr/bin/env bash
# Build the Threshold extension and ship the unpacked dist to photon:~/dev/threshold.
# Load it in Arc via arc://extensions → Developer mode → Load unpacked. After a redeploy,
# hit the extension's reload button there (Arc won't pick up changed files by itself).
set -e
cd /home/user/dev/note-agent/packages/threshold
pnpm exec vite build
rsync -az --delete dist/ photon:dev/threshold/
echo "shipped -> photon:~/dev/threshold"
