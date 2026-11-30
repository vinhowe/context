#!/usr/bin/env bash
# Crash-safe, cross-worktree serialization lock for all photon (Mac) iPad operations.
#
# Uses a single kernel `fcntl.flock` on `photon:/tmp/canvas-ipad-photon.lock` held by a
# dedicated SSH `python3` process whose lifetime is tied to a write-only FIFO FD in the caller.
# - Zero stale locks: killing the caller (even SIGKILL) closes FD 9 (sole writer of in.fifo)
#   -> ssh sees EOF -> remote python3 exits -> macOS kernel immediately releases flock.
# - Shell-agnostic on photon: payload and holder string are base64-encoded (safe under fish/zsh/bash).
# - Re-entrant: child scripts inherit PHOTON_IPAD_LOCK_HELD=1 and never self-deadlock
#   (e.g. shot-ipad.sh invoking build-ipad.sh).
# - Compatible with Bash 3.2+ and `set -euo pipefail`.

_PHOTON_LOCK_OWNED=0
_PHOTON_LOCK_SSH_PID=""
_PHOTON_LOCK_TMPDIR=""

photon_ipad_acquire_lock() {
  local label="${1:-ipad-job}"
  if [[ "${PHOTON_IPAD_LOCK_HELD:-0}" == "1" ]]; then
    return 0
  fi

  local host_name started holder holder_b64 py_b64
  host_name="$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo unknown)"
  started="$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo unknown)"
  holder="${label} host=${host_name} pid=$$ started=${started}"
  holder_b64="$(printf '%s' "$holder" | base64 | tr -d '\r\n')"

  py_b64="$(base64 <<'PY_EOF' | tr -d '\r\n'
import base64, fcntl, os, signal, sys

lock_path = "/tmp/canvas-ipad-photon.lock"
holder = base64.b64decode(sys.argv[2]).decode("utf-8", "replace") if len(sys.argv) > 2 else "ipad-job"
fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o666)
try:
    os.chmod(lock_path, 0o666)
except OSError:
    pass
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    try:
        os.lseek(fd, 0, os.SEEK_SET)
        cur = os.read(fd, 512).decode("utf-8", "replace").strip() or "unknown"
    except OSError:
        cur = "unknown"
    print("WAITING " + cur, flush=True)
    fcntl.flock(fd, fcntl.LOCK_EX)
os.lseek(fd, 0, os.SEEK_SET)
os.ftruncate(fd, 0)
os.write(fd, (holder + "\n").encode("utf-8"))
print("ACQUIRED", flush=True)

def _stop(_sig, _frame):
    sys.exit(0)

signal.signal(signal.SIGTERM, _stop)
signal.signal(signal.SIGHUP, _stop)
try:
    sys.stdin.read(1)
except Exception:
    pass
PY_EOF
)"

  _PHOTON_LOCK_TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/photon-ipad-lock.XXXXXX")"
  local in_fifo="${_PHOTON_LOCK_TMPDIR}/in.fifo"
  local out_fifo="${_PHOTON_LOCK_TMPDIR}/out.fifo"
  mkfifo "$in_fifo" "$out_fifo"

  # Fork ssh BEFORE opening FD 9 so the parent shell is the SOLE writer of in_fifo.
  # Even on SIGKILL of the parent, closing FD 9 sends immediate EOF to ssh and releases flock.
  ssh -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 photon \
    "python3 -u -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' ${py_b64} ${holder_b64}" \
    <"$in_fifo" >"$out_fifo" &
  _PHOTON_LOCK_SSH_PID=$!

  exec 9>"$in_fifo"
  exec 8<"$out_fifo"

  local acquired=0
  local line=""
  while IFS= read -r line <&8; do
    case "$line" in
      WAITING\ *)
        echo "[photon-lock] Queued behind active photon job (${line#WAITING })..." >&2
        ;;
      ACQUIRED)
        acquired=1
        break
        ;;
    esac
  done

  if [[ "$acquired" -ne 1 ]]; then
    echo "[photon-lock] ERROR: Failed to acquire lock on photon." >&2
    photon_ipad_release_lock
    return 1
  fi

  _PHOTON_LOCK_OWNED=1
  export PHOTON_IPAD_LOCK_HELD=1
}

photon_ipad_release_lock() {
  if [[ -n "${_PHOTON_LOCK_TMPDIR:-}" ]]; then
    exec 9>&- 2>/dev/null || true
    exec 8<&- 2>/dev/null || true
  fi
  if [[ -n "${_PHOTON_LOCK_SSH_PID:-}" ]]; then
    kill "${_PHOTON_LOCK_SSH_PID}" 2>/dev/null || true
    wait "${_PHOTON_LOCK_SSH_PID}" 2>/dev/null || true
    _PHOTON_LOCK_SSH_PID=""
  fi
  if [[ -n "${_PHOTON_LOCK_TMPDIR:-}" ]]; then
    rm -rf "${_PHOTON_LOCK_TMPDIR}" 2>/dev/null || true
    _PHOTON_LOCK_TMPDIR=""
  fi
  if [[ "${_PHOTON_LOCK_OWNED:-0}" == "1" ]]; then
    _PHOTON_LOCK_OWNED=0
    unset PHOTON_IPAD_LOCK_HELD 2>/dev/null || true
  fi
}
