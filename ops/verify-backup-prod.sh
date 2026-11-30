#!/usr/bin/env bash
# Verify Context SQLite backup recoverability and schema/FK integrity.
#
# Usage:
#   ops/verify-backup-prod.sh                    # restores latest Litestream replica via ~/.config/context/prod.env
#   ops/verify-backup-prod.sh --local-sqlite <path>  # verifies an online SQLite backup of a local DB (dry-run)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${CONTEXT_PROD_ENV_FILE:-$HOME/.config/context/prod.env}"
LOCAL_DB=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --local-sqlite)
      [[ $# -ge 2 ]] || { echo "[verify-backup] Missing path for --local-sqlite" >&2; exit 2; }
      LOCAL_DB="$2"
      shift 2
      ;;
    -h|--help)
      sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "[verify-backup] Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

SCRATCH_BASE="${HOME}/.cache/tmp"
mkdir -p "${SCRATCH_BASE}"
WORK_DIR="$(mktemp -d "${SCRATCH_BASE}/canvas-backup-verify.XXXXXX")"
trap 'rm -rf "${WORK_DIR}"' EXIT INT TERM HUP
RESTORED_DB="${WORK_DIR}/restored.sqlite"

if [[ -n "${LOCAL_DB}" ]]; then
  [[ -f "${LOCAL_DB}" ]] || { echo "[verify-backup] Missing SQLite DB: ${LOCAL_DB}" >&2; exit 1; }
  echo "[verify-backup] Creating consistent online SQLite backup from ${LOCAL_DB}..."
  python3 -c '
import sqlite3, sys
src = sqlite3.connect(sys.argv[1])
dst = sqlite3.connect(sys.argv[2])
with dst:
    src.backup(dst)
dst.close()
src.close()
' "${LOCAL_DB}" "${RESTORED_DB}"
else
  if [[ ! -f "${ENV_FILE}" ]]; then
    echo "[verify-backup] Missing ${ENV_FILE} (copy ops/context-server-prod.env.example)." >&2
    exit 1
  fi
  set -a
  # shellcheck source=/dev/null
  source "${ENV_FILE}"
  set +a
  : "${CANVAS_DATA_DIR:?CANVAS_DATA_DIR must be set in ${ENV_FILE}}"
  : "${LITESTREAM_REPLICA_URL:?LITESTREAM_REPLICA_URL must be set in ${ENV_FILE}}"

  LITESTREAM_BIN="$(command -v litestream || echo "$HOME/.local/bin/litestream")"
  [[ -x "${LITESTREAM_BIN}" ]] || { echo "[verify-backup] litestream binary not found." >&2; exit 1; }
  echo "[verify-backup] Restoring latest Litestream snapshot into ${RESTORED_DB}..."
  "${LITESTREAM_BIN}" restore -config "${ROOT_DIR}/ops/litestream-context-prod.yml" -o "${RESTORED_DB}" "${CANVAS_DATA_DIR}/canvas.sqlite"
fi

python3 -c '
import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
integrity = conn.execute("PRAGMA integrity_check;").fetchall()
if integrity != [("ok",)]:
    print(f"[verify-backup] FAIL integrity_check: {integrity}", file=sys.stderr)
    sys.exit(1)
fk = conn.execute("PRAGMA foreign_key_check;").fetchall()
if fk:
    print(f"[verify-backup] FAIL foreign_key_check: {fk[:10]}", file=sys.stderr)
    sys.exit(1)
tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type=\"table\";").fetchall()}
required = {"boards", "board_ops", "blobs", "board_blobs", "folders"}
missing = sorted(required - tables)
if missing:
    print(f"[verify-backup] FAIL missing tables: {missing}", file=sys.stderr)
    sys.exit(1)
counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t};").fetchone()[0] for t in sorted(required)}
print(f"[verify-backup] OK integrity=ok fk_errors=0 counts={counts}")
' "${RESTORED_DB}"
