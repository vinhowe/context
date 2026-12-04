#!/usr/bin/env bash
# Switch the live Canvas dev workbench slot (context-server-dev + context-web-dev)
# between main and any git worktree with an isolated SQLite DB.
#
# Usage:
#   scripts/canvas-dev-use.sh status
#   scripts/canvas-dev-use.sh main
#   scripts/canvas-dev-use.sh <worktree-name|path> [--build]
set -euo pipefail

SCRIPT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/load-env.sh
source "${SCRIPT_ROOT}/scripts/lib/load-env.sh"
context_load_env "${SCRIPT_ROOT}"

MAIN_REPO="$(context_primary_repo_root "${SCRIPT_ROOT}")"
DEV_HOST="${CANVAS_DEV_HOST:-canvas-dev.local}"
WORKTREE_ROOT="${HOME}/.gemini/antigravity/worktrees/note-agent"
SYSTEMD_DIR="${HOME}/.config/systemd/user"
SRV_DROPIN="${SYSTEMD_DIR}/context-server-dev.service.d/slot.conf"
WEB_DROPIN="${SYSTEMD_DIR}/context-web-dev.service.d/slot.conf"

show_status() {
  local target="${MAIN_REPO}"
  local db="${MAIN_REPO}/.local/canvas-dev"
  if [[ -f "${SRV_DROPIN}" ]]; then
    target="$(awk -F= '/^WorkingDirectory=/{print $2}' "${SRV_DROPIN}")"
    db="$(awk -F= '/^Environment=CANVAS_DATA_DIR=/{print $3}' "${SRV_DROPIN}")"
  fi
  local branch="unknown"
  if [[ -d "${target}" ]]; then
    branch="$(git -C "${target}" branch --show-current 2>/dev/null || echo detached)"
  fi
  local srv_state web_state
  srv_state="$(systemctl --user is-active context-server-dev.service 2>/dev/null || true)"
  web_state="$(systemctl --user is-active context-web-dev.service 2>/dev/null || true)"
  echo "${DEV_HOST} workbench slot:"
  echo "  target:  ${target}"
  echo "  branch:  ${branch}"
  echo "  db dir:  ${db}"
  echo "  server:  ${srv_state} (127.0.0.1:4511)"
  echo "  web:     ${web_state} (127.0.0.1:5175)"
}

wait_healthy() {
  for _ in $(seq 1 40); do
    if curl -sf http://127.0.0.1:4511/health >/dev/null 2>&1 \
      && curl -sf http://127.0.0.1:5175/ >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.25
  done
  echo "[canvas-dev-use] WARNING: timed out waiting for 4511/5175 health check" >&2
  return 1
}

TARGET_ARG="${1:-status}"
BUILD_FLAG="${2:-}"

if [[ "${TARGET_ARG}" == "status" ]]; then
  show_status
  exit 0
fi

if [[ "${TARGET_ARG}" == "main" ]]; then
  rm -f "${SRV_DROPIN}" "${WEB_DROPIN}"
  systemctl --user daemon-reload
  systemctl --user restart context-server-dev.service context-web-dev.service
  wait_healthy
  show_status
  exit 0
fi

if [[ -d "${TARGET_ARG}" ]]; then
  TARGET_DIR="$(cd "${TARGET_ARG}" && pwd -P)"
elif [[ -d "${WORKTREE_ROOT}/${TARGET_ARG}" ]]; then
  TARGET_DIR="$(cd "${WORKTREE_ROOT}/${TARGET_ARG}" && pwd -P)"
else
  echo "Worktree not found: ${TARGET_ARG} (checked path and ${WORKTREE_ROOT}/${TARGET_ARG})" >&2
  exit 1
fi

if [[ "${TARGET_DIR}" == "${MAIN_REPO}" ]]; then
  rm -f "${SRV_DROPIN}" "${WEB_DROPIN}"
else
  if [[ "${BUILD_FLAG}" == "--build" ]]; then
    (cd "${TARGET_DIR}" && cargo build -p canvas-server && just build-wasm)
  fi
  if [[ ! -x "${TARGET_DIR}/target/debug/canvas-server" ]]; then
    echo "Missing ${TARGET_DIR}/target/debug/canvas-server — pass --build or run 'cargo build -p canvas-server' there first." >&2
    exit 1
  fi
  if [[ ! -f "${TARGET_DIR}/crates/canvas-wasm/pkg/canvas_wasm.js" ]]; then
    echo "Missing ${TARGET_DIR}/crates/canvas-wasm/pkg/canvas_wasm.js — pass --build or run 'just build-wasm' there first." >&2
    exit 1
  fi

  DB_DIR="${TARGET_DIR}/.local/canvas-dev"
  mkdir -p "$(dirname "${SRV_DROPIN}")" "$(dirname "${WEB_DROPIN}")" "${DB_DIR}"

  cat > "${SRV_DROPIN}" <<EOF
[Service]
WorkingDirectory=${TARGET_DIR}
Environment=CANVAS_DATA_DIR=${DB_DIR}
ExecStart=
ExecStart=${TARGET_DIR}/target/debug/canvas-server
EOF

  cat > "${WEB_DROPIN}" <<EOF
[Service]
WorkingDirectory=${TARGET_DIR}/apps/canvas-web
EOF
fi

systemctl --user daemon-reload
systemctl --user restart context-server-dev.service context-web-dev.service
wait_healthy
show_status
