#!/usr/bin/env bash
# Crash-safe, cross-worktree serialization lock for all photon (Mac) iPad operations.
# Thin wrapper over `scripts/lib/photon-lock.sh` using lock name `canvas-ipad`.

# shellcheck source=scripts/lib/photon-lock.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/photon-lock.sh"

photon_ipad_acquire_lock() {
  local label="${1:-ipad-job}"
  if [[ "${PHOTON_IPAD_LOCK_HELD:-0}" == "1" ]]; then
    return 0
  fi
  photon_acquire_lock "canvas-ipad" "$label"
  export PHOTON_IPAD_LOCK_HELD=1
}

photon_ipad_release_lock() {
  photon_release_lock
  unset PHOTON_IPAD_LOCK_HELD 2>/dev/null || true
}
