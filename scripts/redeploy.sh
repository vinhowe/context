#!/usr/bin/env bash
# Dev loop: sync overlay to photon, rebuild, relaunch under CDP, screenshot, show main log.
# Run from neutron. Screenshot -> /tmp/overlay-shot.png on neutron.
set -e
REMOTE=photon
rsync -az --exclude node_modules --exclude out \
  /home/user/dev/note-agent/apps/overlay/ "$REMOTE":dev/note-agent/apps/overlay/
# shared package too (types), in case it changed
rsync -az --exclude node_modules --exclude dist \
  /home/user/dev/note-agent/packages/shared/ "$REMOTE":dev/note-agent/packages/shared/
# Build vault widgets on neutron and ship only the static dist (no build deps on photon);
# the overlay's main process serves it over localhost to the sandboxed iframes. Build the REAL
# vault's apps (NOTE_AGENT_VAULT), so time-block etc. come from where they actually live.
( cd /home/user/dev/note-agent/packages/widget-host && NOTE_AGENT_VAULT=/home/user/obsidian/main pnpm exec vite build >/tmp/widget-build.log 2>&1 && echo WIDGET_BUILD_OK || { tail -20 /tmp/widget-build.log; exit 1; } )
ssh "$REMOTE" 'mkdir -p dev/note-agent/packages/widget-host'
rsync -az --delete /home/user/dev/note-agent/packages/widget-host/dist/ "$REMOTE":dev/note-agent/packages/widget-host/dist/
ssh "$REMOTE" 'bash -lc "cd ~/dev/note-agent/apps/overlay && \
  pnpm exec electron-vite build >/tmp/build.log 2>&1 && echo BUILD_OK || { tail -25 /tmp/build.log; exit 1; }; \
  if launchctl print gui/\$(id -u)/com.vinhowe.note-overlay >/dev/null 2>&1; then \
    launchctl kickstart -k gui/\$(id -u)/com.vinhowe.note-overlay; \
  else \
    pkill -f \"Electron .\" 2>/dev/null; sleep 1; \
    NOTE_AGENT_DEBUG=1 NOTE_AGENT_DEBUG_PORT=9333 nohup pnpm exec electron . >/tmp/overlay.log 2>&1 & \
  fi; \
  sleep 7; node tools/shot.mjs 9333 /tmp/overlay-shot.png 2>&1; \
  echo ===MAIN_LOG===; tail -8 /tmp/overlay.log"'
scp "$REMOTE":/tmp/overlay-shot.png /tmp/overlay-shot.png
echo "screenshot -> /tmp/overlay-shot.png"
