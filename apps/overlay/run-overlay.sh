#!/bin/bash
# Launch the note-agent overlay (dev build). Resolves node via nvm so launchd (minimal PATH)
# can find it, robust to node version bumps.
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
NODE_BIN="$(command -v node || ls -t $HOME/.nvm/versions/node/*/bin/node 2>/dev/null | head -1)"
export PATH="$(dirname "$NODE_BIN"):$HOME/Library/pnpm:/usr/local/bin:/usr/bin:/bin"
cd "$HOME/dev/note-agent/apps/overlay" || exit 1
export NOTE_AGENT_DEBUG=1 NOTE_AGENT_DEBUG_PORT=9333
exec ./node_modules/.bin/electron .
