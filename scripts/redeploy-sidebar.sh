#!/usr/bin/env bash
# Dev loop for the sidebar prototype: sync to photon, install, build native + bundles, relaunch
# via launchd (so TCC attributes Accessibility/Screen Recording to the app, not ssh), screenshot.
# Run from neutron. Screenshot -> /tmp/sidebar-shot.png on neutron. Leaves the overlay alone.
set -e
REMOTE=photon
ROOT=/home/user/dev/note-agent
rsync -az --delete --exclude node_modules --exclude out --exclude native/build \
  "$ROOT/apps/sidebar/" "$REMOTE":dev/note-agent/apps/sidebar/
rsync -az --delete --exclude node_modules --exclude dist \
  "$ROOT/packages/dev-review/" "$REMOTE":dev/note-agent/packages/dev-review/
rsync -az --delete --exclude node_modules --exclude dist \
  "$ROOT/packages/ui-theme/" "$REMOTE":dev/note-agent/packages/ui-theme/
rsync -az --delete --exclude node_modules --exclude dist \
  "$ROOT/packages/agents/" "$REMOTE":dev/note-agent/packages/agents/
( cd "$ROOT" && rsync -azR --delete --exclude node_modules --exclude dist \
  vendor/t3code/packages/client-runtime \
  vendor/t3code/packages/contracts \
  vendor/t3code/packages/shared \
  vendor/t3code/packages/source-control-core \
  "$REMOTE":dev/note-agent/ )
( cd "$ROOT" && rsync -azR \
  vendor/t3code/package.json vendor/t3code/pnpm-lock.yaml vendor/t3code/pnpm-workspace.yaml vendor/t3code/.pnpmfile.cjs \
  vendor/t3code/tsconfig.base.json vendor/t3code/tsconfig.effect.json \
  vendor/t3code/patches \
  vendor/t3code/packages/*/package.json vendor/t3code/apps/*/package.json \
  vendor/t3code/evals/package.json vendor/t3code/infra/*/package.json \
  vendor/t3code/oxlint-plugin-t3code/package.json vendor/t3code/scripts/package.json \
  "$REMOTE":dev/note-agent/ )
( cd "$ROOT" && rsync -azR package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json copy/catalog.toml scripts/cdp.ts \
  server/package.json hub/package.json hub/src/protocol.ts packages/*/package.json apps/*/package.json "$REMOTE":dev/note-agent/ )
ssh "$REMOTE" 'bash -lc "cd ~/dev/note-agent && \
  pnpm -C vendor/t3code install --frozen-lockfile --prefer-offline --filter @t3tools/client-runtime... >/tmp/pnpm-t3-install.log 2>&1 && echo T3_INSTALL_OK || { tail -20 /tmp/pnpm-t3-install.log; exit 1; }; \
  pnpm install --frozen-lockfile --prefer-offline --filter @context/sidebar... >/tmp/pnpm-install.log 2>&1 && echo INSTALL_OK || { tail -20 /tmp/pnpm-install.log; exit 1; }; \
  cd apps/sidebar && N=native/build/Release/wm.node && \
  if [ ! -f \$N ] || [ -n \"\$(find native -maxdepth 1 -newer \$N -type f)\" ]; then \
    pnpm exec node-gyp rebuild --directory=native --python=/opt/homebrew/bin/python3.12 >/tmp/gyp-sidebar.log 2>&1 && echo NATIVE_BUILD_OK || { tail -25 /tmp/gyp-sidebar.log; exit 1; }; \
  else echo NATIVE_UP_TO_DATE; fi; \
  pnpm exec electron-vite build >/tmp/build-sidebar.log 2>&1 && echo BUILD_OK || { tail -25 /tmp/build-sidebar.log; exit 1; }; \
  bash context-app.sh >/tmp/context-app.log 2>&1 && tail -1 /tmp/context-app.log || { echo CONTEXT_APP_FAILED; tail -5 /tmp/context-app.log; }; \
  PL=~/Library/LaunchAgents/com.vinhowe.note-sidebar.plist; \
  cmp -s com.vinhowe.note-sidebar.plist \$PL || { cp com.vinhowe.note-sidebar.plist \$PL; launchctl bootout gui/\$(id -u)/com.vinhowe.note-sidebar 2>/dev/null; \
    for i in 1 2 3 4 5 6 7 8 9 10; do launchctl print gui/\$(id -u)/com.vinhowe.note-sidebar >/dev/null 2>&1 || break; sleep 0.5; done; true; }; \
  launchctl print gui/\$(id -u)/com.vinhowe.note-sidebar >/dev/null 2>&1 || launchctl bootstrap gui/\$(id -u) \$PL; \
  : > /tmp/sidebar.log; \
  touch /tmp/note-sidebar-restarting; \
  launchctl kickstart -k gui/\$(id -u)/com.vinhowe.note-sidebar; \
  for i in \$(seq 1 30); do curl -s localhost:9334/json >/dev/null && break; sleep 0.5; done; sleep 1; \
  node --experimental-strip-types --no-warnings ../../scripts/cdp.ts 9334 shot /tmp/sidebar-shot.png 2>&1; \
  echo ===LOG===; tail -12 /tmp/sidebar.log"'
rm -f /tmp/sidebar-shot.png # (none this time, if the sidebar is in a private thread)
scp -q "$REMOTE":/tmp/sidebar-shot.png /tmp/sidebar-shot.png 2>/dev/null && echo "screenshot -> /tmp/sidebar-shot.png"
