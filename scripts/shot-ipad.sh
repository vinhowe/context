#!/usr/bin/env bash
# Deterministic headless iPad Simulator screenshot capture on photon (Mac).
# STRICTLY HEADLESS: uses `xcrun simctl` only — NEVER opens Simulator.app GUI,
# and always shuts the simulator down cleanly via an EXIT/INT/TERM trap.
#
# Usage:
#   scripts/shot-ipad.sh [options] <out.png>
#   scripts/shot-ipad.sh [options] --batch <scene>:<out.png> [--batch <scene>:<out.png> ...]
#
# Options:
#   --scene <name>        default | empty | peers | selection | palette | review | editing | slug-math | media-lock | media-pdf | stress | widget-zoom (default: default)
#   --batch <s:out.png>   capture multiple scenes in a single simulator boot (repeatable)
#   --query <text>        prefill Command Palette search query (used with --scene palette)
#   --appearance <mode>   light | dark (default: light)
#   --dock <edge>         bottom | top | left | right (overrides canvas.toolbarDockEdge)
#   --wait <secs>         post-launch settle sleep in seconds (default: $SHOT_SETTLE_SECS or 4.0)
#   --skip-build          reuse existing Debug-Dev Simulator build on photon
#   --device <udid>       explicit iPad simulator UDID on photon
#   -h, --help            show this help message
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/load-env.sh
source "${REPO_ROOT}/scripts/lib/load-env.sh"
context_load_env "${REPO_ROOT}"
MAC_HOST="${DEPLOY_MAC_HOST:?Set DEPLOY_MAC_HOST in .env}"
REMOTE_DIR="dev/canvas-ipad-build"
BUNDLE_ID="${IOS_BUNDLE_ID_DEV:-com.example.context.canvas.dev}"
PREFERRED_UDID="${IPAD_SIM_UDID:-}"

SCENE="default"
QUERY=""
APPEARANCE="light"
DOCK=""
SETTLE_SECS="${SHOT_SETTLE_SECS:-4.0}"
SKIP_BUILD=0
DEVICE_UDID=""
OUT_PATH=""
BATCH_SPECS=()

usage() {
  sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --scene)
      [[ $# -ge 2 ]] || { echo "[shot-ipad] Missing value for --scene" >&2; exit 2; }
      SCENE="$2"
      shift 2
      ;;
    --batch)
      [[ $# -ge 2 ]] || { echo "[shot-ipad] Missing value for --batch (expected scene:out.png)" >&2; exit 2; }
      BATCH_SPECS+=("$2")
      shift 2
      ;;
    --query)
      [[ $# -ge 2 ]] || { echo "[shot-ipad] Missing value for --query" >&2; exit 2; }
      QUERY="$2"
      shift 2
      ;;
    --appearance)
      [[ $# -ge 2 ]] || { echo "[shot-ipad] Missing value for --appearance" >&2; exit 2; }
      APPEARANCE="$2"
      shift 2
      ;;
    --dock)
      [[ $# -ge 2 ]] || { echo "[shot-ipad] Missing value for --dock" >&2; exit 2; }
      DOCK="$2"
      shift 2
      ;;
    --wait)
      [[ $# -ge 2 ]] || { echo "[shot-ipad] Missing value for --wait" >&2; exit 2; }
      SETTLE_SECS="$2"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --device)
      [[ $# -ge 2 ]] || { echo "[shot-ipad] Missing value for --device" >&2; exit 2; }
      DEVICE_UDID="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    -*)
      echo "[shot-ipad] Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [[ -n "$OUT_PATH" ]]; then
        echo "[shot-ipad] Unexpected extra positional argument: $1" >&2
        exit 2
      fi
      OUT_PATH="$1"
      shift
      ;;
  esac
done

if [[ ${#BATCH_SPECS[@]} -eq 0 ]]; then
  if [[ -z "$OUT_PATH" ]]; then
    echo "[shot-ipad] Missing required output path <out.png> (or --batch scene:out.png)" >&2
    usage >&2
    exit 2
  fi
  BATCH_SPECS=("${SCENE}:${OUT_PATH}")
elif [[ -n "$OUT_PATH" ]]; then
  echo "[shot-ipad] Cannot combine positional <out.png> with --batch" >&2
  exit 2
fi

SCENES=()
OUT_PATHS=()
for spec in "${BATCH_SPECS[@]}"; do
  s="${spec%%:*}"
  p="${spec#*:}"
  if [[ "$s" == "$spec" || -z "$s" || -z "$p" ]]; then
    echo "[shot-ipad] Invalid --batch spec '$spec' (expected scene:out.png)" >&2
    exit 2
  fi
  case "$s" in
    default|empty|peers|selection|palette|review|editing|slug-math|media-lock|media-pdf|stress|widget-zoom) ;;
    *)
      echo "[shot-ipad] Invalid scene '$s' (expected: default|empty|peers|selection|palette|review|editing|slug-math|media-lock|media-pdf|stress|widget-zoom)" >&2
      exit 2
      ;;
  esac
  SCENES+=("$s")
  OUT_PATHS+=("$p")
done

case "$APPEARANCE" in
  light|dark) ;;
  *)
    echo "[shot-ipad] Invalid --appearance '$APPEARANCE' (expected: light|dark)" >&2
    exit 2
    ;;
esac

if [[ -n "$DOCK" ]]; then
  case "$DOCK" in
    bottom|top|left|right) ;;
    *)
      echo "[shot-ipad] Invalid --dock '$DOCK' (expected: bottom|top|left|right)" >&2
      exit 2
      ;;
  esac
fi

if ! awk -v s="$SETTLE_SECS" 'BEGIN { if (s ~ /^([0-9]+(\.[0-9]+)?|\.[0-9]+)$/ && (s + 0) > 0) exit 0; exit 1 }'; then
  echo "[shot-ipad] Invalid --wait / SHOT_SETTLE_SECS '$SETTLE_SECS' (expected positive number)" >&2
  exit 2
fi

# Serialize all photon iPad operations across concurrent agents/worktrees.
# shellcheck source=scripts/lib/photon-ipad-lock.sh
source "${REPO_ROOT}/scripts/lib/photon-ipad-lock.sh"
REMOTE_DIR_TMP="/tmp/canvas-ipad-shots-$$-$(date +%s)"

cleanup_local() {
  ssh -o BatchMode=yes "${MAC_HOST}" "rm -rf '${REMOTE_DIR_TMP}'" 2>/dev/null || true
  photon_ipad_release_lock
}
trap cleanup_local EXIT INT TERM HUP
photon_ipad_acquire_lock "shot-ipad:${SCENES[*]}"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "[shot-ipad] Building Canvas-Dev for iPad Simulator..."
  bash "${REPO_ROOT}/scripts/build-ipad.sh" sim
fi

for p in "${OUT_PATHS[@]}"; do
  mkdir -p "$(dirname "$p")"
done

SCENES_CSV="$(IFS=,; echo "${SCENES[*]}")"
echo "[shot-ipad] Capturing ${#SCENES[@]} headless iPad screenshot(s) (scenes=${SCENES_CSV}, appearance=${APPEARANCE}${DOCK:+, dock=${DOCK}}${QUERY:+, query=${QUERY}}, wait=${SETTLE_SECS}s)..."

q() { printf '%q' "$1"; }

ssh -o BatchMode=yes "${MAC_HOST}" "bash -s -- $(q "$REMOTE_DIR") $(q "$BUNDLE_ID") $(q "$PREFERRED_UDID") $(q "$DEVICE_UDID") $(q "$SCENES_CSV") $(q "$QUERY") $(q "$APPEARANCE") $(q "$DOCK") $(q "$REMOTE_DIR_TMP") $(q "$SETTLE_SECS")" <<'REMOTE_EOF'
set -euo pipefail

REMOTE_DIR="$1"
BUNDLE_ID="$2"
PREFERRED_UDID="$3"
REQUESTED_UDID="$4"
SCENES_CSV="$5"
QUERY="$6"
APPEARANCE="$7"
DOCK="$8"
REMOTE_DIR_TMP="$9"
SETTLE_SECS="${10}"

APP_PATH="$HOME/${REMOTE_DIR}/apps/canvas-ipad/Build/DerivedData/Build/Products/Debug-Dev-iphonesimulator/Context.app"
UDID=""

cleanup_remote() {
  local code=$?
  if [[ -n "${UDID:-}" ]]; then
    xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
    xcrun simctl shutdown "$UDID" 2>/dev/null || true
  fi
  if [[ "$code" -ne 0 && -n "${REMOTE_DIR_TMP:-}" ]]; then
    rm -rf "$REMOTE_DIR_TMP" 2>/dev/null || true
  fi
}
trap cleanup_remote EXIT INT TERM HUP
mkdir -p "$REMOTE_DIR_TMP"

if [[ ! -d "$APP_PATH" ]]; then
  echo "[shot-ipad] ERROR: Simulator app not found at $APP_PATH" >&2
  echo "[shot-ipad] Run without --skip-build (or run scripts/build-ipad.sh sim) first." >&2
  exit 1
fi

if [[ -n "$REQUESTED_UDID" ]]; then
  UDID="$REQUESTED_UDID"
else
  UDID="$(
    xcrun simctl list devices available -j | python3 -c '
import json, sys
preferred = sys.argv[1]
data = json.load(sys.stdin)
devices = [
    dev
    for runtime, devs in data.get("devices", {}).items()
    if "iOS" in runtime
    for dev in devs
    if dev.get("isAvailable", True)
]
for dev in devices:
    if dev.get("udid") == preferred:
        print(dev["udid"])
        sys.exit(0)
for pattern in ("iPad Pro 11-inch (M4)", "iPad Pro", "iPad"):
    for dev in devices:
        if pattern in dev.get("name", ""):
            print(dev["udid"])
            sys.exit(0)
sys.exit(1)
' "$PREFERRED_UDID"
  )" || {
    echo "[shot-ipad] ERROR: No available iPad Simulator found on photon." >&2
    exit 1
  }
fi

DEVICE_INFO="$(
  xcrun simctl list devices -j | python3 -c '
import json, sys
uid = sys.argv[1]
data = json.load(sys.stdin)
for devs in data.get("devices", {}).values():
    for dev in devs:
        if dev.get("udid") == uid:
            print(dev.get("state", "") + "\t" + dev.get("name", ""))
            sys.exit(0)
sys.exit(1)
' "$UDID"
)" || {
  echo "[shot-ipad] ERROR: Simulator UDID not found on photon: $UDID" >&2
  exit 1
}

DEVICE_STATE="${DEVICE_INFO%%$'\t'*}"
DEVICE_NAME="${DEVICE_INFO#*$'\t'}"

echo "[shot-ipad] Booting headless simulator (audio/media daemons disabled): ${DEVICE_NAME} (${UDID})..."
if [[ "$DEVICE_STATE" != "Booted" ]]; then
  # Enforce <= 1 booted simulator on photon before booting our target.
  xcrun simctl shutdown all 2>/dev/null || true
  # Disable CoreAudio/telephony/media LaunchDaemons so headless Simulator boots never disrupt
  # Mac system audio or AirPods on photon.
  xcrun simctl boot "$UDID" \
    --disabledJob=com.apple.audio.systemsoundserver-simd \
    --disabledJob=com.apple.telephonyutilities.callservicesd \
    --disabledJob=com.apple.avconferenced \
    --disabledJob=com.apple.mediaremoted
fi
xcrun simctl bootstatus "$UDID" -b >/dev/null

xcrun simctl ui "$UDID" appearance "$APPEARANCE"
xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
xcrun simctl install "$UDID" "$APP_PATH"

IFS=',' read -r -a SCENE_LIST <<< "$SCENES_CSV"
for i in "${!SCENE_LIST[@]}"; do
  S="${SCENE_LIST[$i]}"
  xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
  LAUNCH_ARGS=(-shot-scene "$S" -shot-offline)
  if [[ -n "$QUERY" ]]; then
    LAUNCH_ARGS+=(-shot-query "$QUERY")
  fi
  if [[ -n "$DOCK" ]]; then
    LAUNCH_ARGS+=(-shot-dock "$DOCK")
  fi
  xcrun simctl launch "$UDID" "$BUNDLE_ID" "${LAUNCH_ARGS[@]}" >/dev/null
  # Allow Metal, SwiftUI overlays, and bundled fonts to settle on the first rendered frames.
  sleep "$SETTLE_SECS"
  xcrun simctl io "$UDID" screenshot --type=png "${REMOTE_DIR_TMP}/shot-${i}.png" >/dev/null
  echo "[shot-ipad] Captured scene=${S}"
done
echo "[shot-ipad] Shutting down simulator..."
REMOTE_EOF

for i in "${!OUT_PATHS[@]}"; do
  OUT_P="${OUT_PATHS[$i]}"
  scp -o BatchMode=yes -q "${MAC_HOST}:${REMOTE_DIR_TMP}/shot-${i}.png" "$OUT_P"
  BYTES="$(wc -c < "$OUT_P" | tr -d ' ')"
  echo "[shot-ipad] Saved ${OUT_P} (${BYTES} bytes)"
done
ssh -o BatchMode=yes "${MAC_HOST}" "rm -rf '${REMOTE_DIR_TMP}'" 2>/dev/null || true
