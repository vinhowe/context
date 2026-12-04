#!/usr/bin/env bash
# Crash-safe, cross-worktree serialization lock for photon (Mac) jobs.
#
# Uses a kernel `fcntl.flock` on `photon:/tmp/<name>-photon.lock` held by a dedicated
# SSH `python3` process whose lifetime is tied to a write-only FIFO FD in the caller.
# - Zero stale locks: killing the caller (even SIGKILL) closes FD 9 -> ssh sees EOF -> flock released.
# - Shell-agnostic on photon: payload and holder string are base64-encoded.
# - Re-entrant per lock name via `PHOTON_LOCK_HELD_<safe_name>=1`.
# - Compatible with Bash 3.2+ and `set -euo pipefail`.

_PHOTON_LOCK_OWNED_VAR=""
_PHOTON_LOCK_SSH_PID=""
_PHOTON_LOCK_TMPDIR=""

_photon_lock_var() {
  local safe
  safe="$(printf '%s' "$1" | tr -cs 'A-Za-z0-9' '_')"
  printf 'PHOTON_LOCK_HELD_%s' "$safe"
}

photon_acquire_lock() {
  local lock_name="${1:-default}"
  local label="${2:-photon-job}"
  local held_var
  held_var="$(_photon_lock_var "$lock_name")"
  if [[ "${!held_var:-0}" == "1" ]]; then
    return 0
  fi

  local host_name started holder holder_b64 lock_b64 py_b64
  host_name="$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo unknown)"
  started="$(date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || echo unknown)"
  holder="${label} host=${host_name} pid=$$ started=${started}"
  holder_b64="$(printf '%s' "$holder" | base64 | tr -d '\r\n')"
  lock_b64="$(printf '/tmp/%s-photon.lock' "$lock_name" | base64 | tr -d '\r\n')"

  py_b64="$(base64 <<'PY_EOF' | tr -d '\r\n'
import base64, fcntl, os, signal, sys

lock_path = base64.b64decode(sys.argv[2]).decode("utf-8", "replace")
holder = base64.b64decode(sys.argv[3]).decode("utf-8", "replace") if len(sys.argv) > 3 else "photon-job"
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

  _PHOTON_LOCK_TMPDIR="$(mktemp -d "${TMPDIR:-/tmp}/photon-lock.XXXXXX")"
  local in_fifo="${_PHOTON_LOCK_TMPDIR}/in.fifo"
  local out_fifo="${_PHOTON_LOCK_TMPDIR}/out.fifo"
  mkfifo "$in_fifo" "$out_fifo"

  local remote_host="${DEPLOY_MAC_HOST:-photon}"
  # Fork ssh BEFORE opening FD 9 so the parent shell is the SOLE writer of in_fifo.
  ssh -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 "${remote_host}" \
    "python3 -u -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' ${py_b64} ${lock_b64} ${holder_b64}" \
    <"$in_fifo" >"$out_fifo" &
  _PHOTON_LOCK_SSH_PID=$!

  exec 9>"$in_fifo"
  exec 8<"$out_fifo"

  local acquired=0
  local line=""
  while IFS= read -r line <&8; do
    case "$line" in
      WAITING\ *)
        echo "[photon-lock:${lock_name}] Queued behind active photon job (${line#WAITING })..." >&2
        ;;
      ACQUIRED)
        acquired=1
        break
        ;;
    esac
  done

  if [[ "$acquired" -ne 1 ]]; then
    echo "[photon-lock:${lock_name}] ERROR: Failed to acquire lock on photon." >&2
    photon_release_lock
    return 1
  fi

  _PHOTON_LOCK_OWNED_VAR="$held_var"
  export "${held_var}=1"
}

photon_release_lock() {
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
  if [[ -n "${_PHOTON_LOCK_OWNED_VAR:-}" ]]; then
    unset "${_PHOTON_LOCK_OWNED_VAR}" 2>/dev/null || true
    _PHOTON_LOCK_OWNED_VAR=""
  fi
}
