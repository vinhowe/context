#!/bin/bash
# Launch the sidebar (built output): Electron's own binary, straight away (no node or nvm in
# between: they took over a second of every cold start). Launched by launchd (not ssh) so macOS
# attributes Accessibility / Screen Recording to the app itself.
# When this began, for the app's cold-start log line (main/startup.ts).
export SIDEBAR_LAUNCHED_AT="$(perl -MTime::HiRes=time -e 'printf "%d", time * 1000')"
export PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
cd "$HOME/dev/note-agent/apps/sidebar" || exit 1
# Apply any staged update built into out.next before starting Electron.
if [ -f out.next/update.json ]; then
  rm -rf out.prev && [ -d out ] && mv out out.prev
  mv out.next out && rm -rf out.prev
fi
export SIDEBAR_DEBUG=1 SIDEBAR_DEBUG_PORT=9334
# Local overrides (e.g. SIDEBAR_DATA=/tmp/sidebar-test for a throwaway log while testing).
[ -f "$HOME/.note-sidebar.env" ] && set -a && . "$HOME/.note-sidebar.env" && set +a
# As context (context-app.sh), or as Electron while there's no context.app.
APP="$HOME/Library/Application Support/context-sidebar/context.app/Contents/MacOS/Electron"
[ -x "$APP" ] || APP="node_modules/electron/dist/$(cat node_modules/electron/path.txt)"
exec "$APP" .
