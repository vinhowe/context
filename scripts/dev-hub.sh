#!/usr/bin/env bash
# The sandbox hub on neutron (ops/note-hub-dev.service, port 9331): what devices switched to dev
# sync with, so trying things out never touches the real log.
#   scripts/dev-hub.sh reset          start it again, empty
#   scripts/dev-hub.sh reset --prod   start it again as a copy of the real log (and its assets)
#   scripts/dev-hub.sh status
# A reset is a new log, with a new name: devices on dev see the name change and stop syncing
# until their dev copy is thrown away (the sidebar never does that by itself). The real hub's
# name never changes.
set -euo pipefail
DEV="$HOME/.local/share/note-hub-dev"
PROD="$HOME/.local/share/note-hub"

health() { curl -s -m 5 http://localhost:9331/health && echo; }

case "${1:-}" in
status) systemctl --user is-active note-hub-dev && health ;;
reset)
  [ "$DEV" != "$PROD" ] || exit 1
  systemctl --user stop note-hub-dev
  rm -rf "$DEV"
  mkdir -p "$DEV/assets"
  if [ "${2:-}" = --prod ]; then
    HUB_DIR="$PROD" pnpm -s -C "$(dirname "$0")/../hub" cli copy "$DEV" # consistent while prod runs
    cp -al "$PROD/assets/." "$DEV/assets/" # hard links: assets never change, so share the bytes
  fi
  systemctl --user start note-hub-dev
  for _ in $(seq 50); do health 2>/dev/null && exit 0; sleep 0.2; done
  echo "note-hub-dev didn't come up: journalctl --user -u note-hub-dev" >&2
  exit 1
  ;;
*)
  sed -n '2,9p' "$0"
  exit 2
  ;;
esac
