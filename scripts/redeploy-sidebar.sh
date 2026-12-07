#!/usr/bin/env bash
# Dev loop for the sidebar prototype: sync to photon, install, build native + bundles.
# Default: stage into `out.next` and write `out.next/update.json` so the running desktop app shows
# a "Restart to update" bubble without interrupting your screen.
# Pass `--now` to immediately swap and kickstart via launchd (taking a screenshot to /tmp/sidebar-shot.png).
set -e
NOW=0
if [ "${1:-}" = "--now" ]; then
  NOW=1
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/load-env.sh
source "${ROOT}/scripts/lib/load-env.sh"
context_load_env "${ROOT}"
REMOTE="${DEPLOY_MAC_HOST:?Set DEPLOY_MAC_HOST in .env}"
SHA="$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
COMMIT="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo "")"
BRANCH="$(git -C "$ROOT" symbolic-ref --short HEAD 2>/dev/null || git -C "$ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")"
DIRTY="$(git -C "$ROOT" status --porcelain 2>/dev/null | head -n 1 | grep -q . && echo 1 || echo 0)"
SUBJECT="$(git -C "$ROOT" log -1 --pretty=%s 2>/dev/null || echo 'staged update')"
BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Serialize concurrent sidebar deploys to photon across worktrees.
if [ "${PHOTON_LOCK_HELD_sidebar:-0}" != "1" ]; then
  exec node "${ROOT}/scripts/lib/photon-lock.ts" "sidebar" "redeploy-sidebar:${BRANCH:-detached}@${SHA}" -- bash "$0" "$@"
fi

# Guard against syncing a missing or mid-optimization truncated (0-byte) WASM binary.
WASM_BIN="$ROOT/crates/canvas-wasm/pkg/canvas_wasm_bg.wasm"
if [ ! -s "$WASM_BIN" ] || [ "$(wc -c < "$WASM_BIN")" -lt 100000 ]; then
  echo "ERROR: $WASM_BIN is missing or truncated; run 'just build-wasm' first." >&2
  exit 1
fi

rsync -az --delete --exclude node_modules --exclude out --exclude out.next --exclude out.staging --exclude out.prev --exclude native/build --exclude .svelte-check \
  "$ROOT/apps/sidebar/" "$REMOTE":dev/note-agent/apps/sidebar/
rsync -az --delete --exclude node_modules --exclude build --exclude .svelte-kit --exclude .svelte-check --exclude test-results --exclude .playwright-cli \
  "$ROOT/apps/canvas-web/" "$REMOTE":dev/note-agent/apps/canvas-web/
( cd "$ROOT" && rsync -azRL --delete \
  crates/canvas-wasm/pkg assets/fonts assets/fallback-fonts \
  "$REMOTE":dev/note-agent/ )
rsync -az --delete --exclude node_modules --exclude dist --exclude .svelte-check \
  "$ROOT/packages/dev-review/" "$REMOTE":dev/note-agent/packages/dev-review/
rsync -az --delete --exclude node_modules --exclude dist \
  "$ROOT/packages/editor/" "$REMOTE":dev/note-agent/packages/editor/
rsync -az --delete --exclude node_modules --exclude dist \
  "$ROOT/packages/issues/" "$REMOTE":dev/note-agent/packages/issues/
rsync -az --delete --exclude node_modules --exclude dist \
  "$ROOT/packages/ui/" "$REMOTE":dev/note-agent/packages/ui/
rsync -az --delete --exclude node_modules --exclude dist \
  "$ROOT/packages/ui-theme/" "$REMOTE":dev/note-agent/packages/ui-theme/
rsync -az --delete --exclude node_modules --exclude dist \
  "$ROOT/packages/agents/" "$REMOTE":dev/note-agent/packages/agents/
rsync -az --delete --exclude node_modules --exclude dist \
  "$ROOT/vendor/t3code/packages/" "$REMOTE":dev/note-agent/vendor/t3code/packages/
( cd "$ROOT" && rsync -azR \
  vendor/t3code/package.json vendor/t3code/pnpm-lock.yaml vendor/t3code/pnpm-workspace.yaml vendor/t3code/.pnpmfile.cjs \
  vendor/t3code/tsconfig.base.json vendor/t3code/tsconfig.effect.json \
  vendor/t3code/patches \
  vendor/t3code/apps/*/package.json \
  vendor/t3code/evals/package.json vendor/t3code/infra/*/package.json \
  vendor/t3code/oxlint-plugin-t3code/package.json vendor/t3code/scripts/package.json \
  "$REMOTE":dev/note-agent/ )
( cd "$ROOT" && rsync -azR package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json copy/catalog.toml scripts/cdp.ts scripts/prepare-worktree.ts \
  hub/package.json hub/src/protocol.ts hub/src/pagemeta.ts hub/src/pagefetch.ts packages/*/package.json apps/*/package.json "$REMOTE":dev/note-agent/ )

UPDATE_JSON="$(node -e '
  const [sha, commit, branch, dirty, subject, builtAt] = process.argv.slice(1);
  console.log(JSON.stringify({
    sha,
    ...(commit ? { commit } : {}),
    ...(branch ? { branch } : {}),
    ...(dirty === "1" ? { dirty: true } : {}),
    subject,
    builtAt,
  }));
' "$SHA" "$COMMIT" "$BRANCH" "$DIRTY" "$SUBJECT" "$BUILT_AT")"

UPDATE_B64="$(printf '%s' "$UPDATE_JSON" | base64 | tr -d '\n')"
BRANCH_B64="$(printf '%s' "$BRANCH" | base64 | tr -d '\n')"

ssh "$REMOTE" "env UPDATE_B64=$UPDATE_B64 BRANCH_B64=$BRANCH_B64 BUILD_COMMIT=$COMMIT BUILD_DIRTY=$DIRTY NOW=$NOW bash -lc 'set -e
  export BUILD_BRANCH=\"\$(printf \"%s\" \"\$BRANCH_B64\" | base64 -d)\"
  cd ~/dev/note-agent
  pnpm -C vendor/t3code install --frozen-lockfile --prefer-offline --filter @t3tools/client-runtime... --filter @t3tools/ssh... >/tmp/pnpm-t3-install.log 2>&1 && echo T3_INSTALL_OK || { tail -20 /tmp/pnpm-t3-install.log; exit 1; }
  pnpm install --frozen-lockfile --prefer-offline --filter @context/sidebar... >/tmp/pnpm-install.log 2>&1 && echo INSTALL_OK || { tail -20 /tmp/pnpm-install.log; exit 1; }
  cd apps/sidebar
  N=native/build/Release/wm.node
  if [ ! -f \"\$N\" ] || [ -n \"\$(find native -maxdepth 1 -newer \"\$N\" -type f)\" ]; then
    pnpm exec node-gyp rebuild --directory=native --python=/opt/homebrew/bin/python3.12 >/tmp/gyp-sidebar.log 2>&1 && echo NATIVE_BUILD_OK || { tail -25 /tmp/gyp-sidebar.log; exit 1; }
  else
    echo NATIVE_UP_TO_DATE
  fi
  rm -rf out.staging src/renderer/out.staging
  pnpm exec electron-vite build --outDir \"\$PWD/out.staging\" >/tmp/build-sidebar.log 2>&1 && echo BUILD_OK || { tail -25 /tmp/build-sidebar.log; exit 1; }
  test -f out.staging/main/index.js && test -f out.staging/preload/index.mjs && test -f out.staging/renderer/index.html || { echo BUILD_INCOMPLETE; ls -la out.staging; exit 1; }
  find out.staging/renderer/assets -maxdepth 1 -name \"canvas_wasm_bg*.wasm\" -size +100k | grep -q . || { echo BUILD_MISSING_WASM; ls -la out.staging/renderer/assets/*wasm* 2>&1 || true; exit 1; }
  printf \"%s\" \"\$UPDATE_B64\" | base64 -d > out.staging/update.json && printf \"\n\" >> out.staging/update.json
  rm -rf out.next && mv out.staging out.next
  bash context-app.sh >/tmp/context-app.log 2>&1 && tail -1 /tmp/context-app.log || { echo CONTEXT_APP_FAILED; tail -5 /tmp/context-app.log; }
  PL=~/Library/LaunchAgents/com.vinhowe.context.plist
  OLD_PL=~/Library/LaunchAgents/com.vinhowe.note-sidebar.plist
  RUNNING_NEW=0; launchctl print gui/\$(id -u)/com.vinhowe.context >/dev/null 2>&1 && RUNNING_NEW=1 || true
  RUNNING_OLD=0; launchctl print gui/\$(id -u)/com.vinhowe.note-sidebar >/dev/null 2>&1 && RUNNING_OLD=1 || true
  if [ \"\$NOW\" = \"1\" ] || { [ \"\$RUNNING_NEW\" = \"0\" ] && [ \"\$RUNNING_OLD\" = \"0\" ]; }; then
    if [ \"\$RUNNING_OLD\" = \"1\" ] || [ -f \"\$OLD_PL\" ]; then
      launchctl bootout gui/\$(id -u)/com.vinhowe.note-sidebar 2>/dev/null || true
      for i in 1 2 3 4 5 6 7 8 9 10; do launchctl print gui/\$(id -u)/com.vinhowe.note-sidebar >/dev/null 2>&1 || break; sleep 0.5; done; true
      rm -f \"\$OLD_PL\"
    fi
    cmp -s com.vinhowe.context.plist \"\$PL\" || { cp com.vinhowe.context.plist \"\$PL\"; launchctl bootout gui/\$(id -u)/com.vinhowe.context 2>/dev/null || true;
      for i in 1 2 3 4 5 6 7 8 9 10; do launchctl print gui/\$(id -u)/com.vinhowe.context >/dev/null 2>&1 || break; sleep 0.5; done; true; }
    launchctl print gui/\$(id -u)/com.vinhowe.context >/dev/null 2>&1 || launchctl bootstrap gui/\$(id -u) \"\$PL\"
    : > /tmp/sidebar.log
    touch /tmp/context-restarting
    launchctl kickstart -k gui/\$(id -u)/com.vinhowe.context
    for i in \$(seq 1 30); do curl -s localhost:9334/json >/dev/null && break; sleep 0.5; done; sleep 1
    node ../../scripts/cdp.ts 9334 shot /tmp/sidebar-shot.png 2>&1 || true
    echo ===LOG===; tail -12 /tmp/sidebar.log
  else
    echo UPDATE_STAGED
  fi
'"
if [ "$NOW" = "1" ]; then
  rm -f /tmp/sidebar-shot.png
  scp -q "$REMOTE":/tmp/sidebar-shot.png /tmp/sidebar-shot.png 2>/dev/null && echo "screenshot -> /tmp/sidebar-shot.png" || true
fi
