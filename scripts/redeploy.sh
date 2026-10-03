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
# Native cursor addon (two-finger scroll drag, native/cursor.c): compile on photon when the
# source is newer than the .node (rsync preserves mtimes). node-gyp is an overlay
# devDependency: ship the workspace manifests + lockfile and do a frozen install (a no-op
# when nothing changed; both machines run pnpm 10). Python is pinned to Homebrew's —
# photon's /usr/local Python 3.7 can't parse gyp.
# Every workspace member's manifest must match the lockfile, or the frozen install refuses.
( cd /home/user/dev/note-agent && rsync -azR package.json pnpm-lock.yaml pnpm-workspace.yaml scripts/cdp.ts \
  server/package.json hub/package.json packages/*/package.json apps/*/package.json "$REMOTE":dev/note-agent/ )
ssh "$REMOTE" 'bash -lc "cd ~/dev/note-agent && \
  pnpm install --frozen-lockfile --prefer-offline >/tmp/pnpm-install.log 2>&1 && echo INSTALL_OK || { tail -20 /tmp/pnpm-install.log; exit 1; }; \
  cd apps/overlay && N=native/build/Release/cursor.node && \
  if [ ! -f \$N ] || [ native/cursor.c -nt \$N ] || [ native/binding.gyp -nt \$N ]; then \
    pnpm exec node-gyp rebuild --directory=native --python=/opt/homebrew/bin/python3.12 >/tmp/gyp.log 2>&1 && echo NATIVE_BUILD_OK || { tail -25 /tmp/gyp.log; exit 1; }; \
  else echo NATIVE_UP_TO_DATE; fi"'
ssh "$REMOTE" 'bash -lc "cd ~/dev/note-agent/apps/overlay && \
  pnpm exec electron-vite build >/tmp/build.log 2>&1 && echo BUILD_OK || { tail -25 /tmp/build.log; exit 1; }; \
  if launchctl print gui/\$(id -u)/com.vinhowe.note-overlay >/dev/null 2>&1; then \
    launchctl kickstart -k gui/\$(id -u)/com.vinhowe.note-overlay; \
  else \
    pkill -f \"Electron .\" 2>/dev/null; sleep 1; \
    NOTE_AGENT_DEBUG=1 NOTE_AGENT_DEBUG_PORT=9333 nohup pnpm exec electron . >/tmp/overlay.log 2>&1 & \
  fi; \
  sleep 7; node --experimental-strip-types --no-warnings ../../scripts/cdp.ts 9333 shot /tmp/overlay-shot.png 2>&1; \
  echo ===MAIN_LOG===; tail -8 /tmp/overlay.log"'
scp "$REMOTE":/tmp/overlay-shot.png /tmp/overlay-shot.png
echo "screenshot -> /tmp/overlay-shot.png"
