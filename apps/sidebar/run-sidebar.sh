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
# One-time migration from legacy note-sidebar paths to Context.
if [ -d "$HOME/Library/Application Support/note-sidebar" ] && [ ! -e "$HOME/Library/Application Support/Context" ]; then
  mv "$HOME/Library/Application Support/note-sidebar" "$HOME/Library/Application Support/Context"
fi
if [ -d "$HOME/Library/Logs/note-sidebar" ] && [ ! -e "$HOME/Library/Logs/Context" ]; then
  mv "$HOME/Library/Logs/note-sidebar" "$HOME/Library/Logs/Context"
fi
if [ -f "$HOME/.note-sidebar.env" ] && [ ! -e "$HOME/.context.env" ]; then
  mv "$HOME/.note-sidebar.env" "$HOME/.context.env"
fi
if [ -d "$HOME/Library/Application Support/context-sidebar" ]; then
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u "$HOME/Library/Application Support/context-sidebar/context.app" 2>/dev/null || true
  rm -rf "$HOME/Library/Application Support/context-sidebar"
fi
# Local overrides (e.g. SIDEBAR_DATA=/tmp/sidebar-test for a throwaway log, or SIDEBAR_DEBUG=0 to disable CDP).
[ -f "$HOME/.context.env" ] && set -a && . "$HOME/.context.env" && set +a
export SIDEBAR_DEBUG="${SIDEBAR_DEBUG:-1}"
export SIDEBAR_DEBUG_PORT="${SIDEBAR_DEBUG_PORT:-9334}"
# As Context (context-app.sh), or as Electron while there's no Context.app.
APP="$HOME/Applications/Context.app/Contents/MacOS/Electron"
[ -x "$APP" ] || APP="node_modules/electron/dist/$(cat node_modules/electron/path.txt)"
exec "$APP" .
