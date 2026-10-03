#!/bin/bash
# Launch the sidebar (built output). Resolves node via nvm so launchd's minimal PATH works.
# Launched by launchd (not ssh) so macOS attributes Accessibility / Screen Recording to the
# app itself.
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
NODE_BIN="$(command -v node || ls -t $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | head -1)"
export PATH="$(dirname "$NODE_BIN"):$HOME/Library/pnpm:/usr/local/bin:/usr/bin:/bin"
cd "$HOME/dev/note-agent/apps/sidebar" || exit 1
export SIDEBAR_DEBUG=1 SIDEBAR_DEBUG_PORT=9334
# Local overrides (e.g. SIDEBAR_DATA=/tmp/sidebar-test for a throwaway log while testing).
[ -f "$HOME/.note-sidebar.env" ] && set -a && . "$HOME/.note-sidebar.env" && set +a
exec ./node_modules/.bin/electron .
