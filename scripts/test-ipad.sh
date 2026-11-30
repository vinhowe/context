#!/usr/bin/env bash
# Runs CanvasIPadTests (unit/FFI/Metal) and CanvasIPadUITests (XCUITest) on photon (Mac).
# STRICTLY HEADLESS: uses `xcrun simctl` only — NEVER opens Simulator.app GUI, boots with
# audio/telephony/media LaunchDaemons disabled, passes -shot-offline via the Canvas-Dev scheme,
# and always shuts the simulator down cleanly via an EXIT/INT/TERM/HUP trap.
#
# Usage:
#   scripts/test-ipad.sh [options]
#
# Options:
#   --unit-only        run only CanvasIPadTests
#   --ui-only          run only CanvasIPadUITests
#   --skip-build       reuse existing simulator build on photon (test-without-building)
#   --device <udid>    explicit iPad simulator UDID on photon
#   -h, --help         show this help message
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_COMMIT="$(git -C "${REPO_ROOT}" rev-parse HEAD 2>/dev/null || echo "")"
REMOTE_DIR="dev/canvas-ipad-build"
BUNDLE_ID="dev.vin.canvas.dev"
PREFERRED_UDID="00000000-0000-0000-0000-000000000000"

UNIT_ONLY=0
UI_ONLY=0
SKIP_BUILD=0
DEVICE_UDID=""

usage() {
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --unit-only)
      UNIT_ONLY=1
      shift
      ;;
    --ui-only)
      UI_ONLY=1
      shift
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    --device)
      [[ $# -ge 2 ]] || { echo "[test-ipad] Missing value for --device" >&2; exit 2; }
      DEVICE_UDID="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[test-ipad] Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ "$UNIT_ONLY" -eq 1 && "$UI_ONLY" -eq 1 ]]; then
  echo "[test-ipad] Cannot combine --unit-only and --ui-only" >&2
  exit 2
fi

# Serialize all photon iPad operations across concurrent agents/worktrees.
# shellcheck source=scripts/lib/photon-ipad-lock.sh
source "${REPO_ROOT}/scripts/lib/photon-ipad-lock.sh"
trap 'photon_ipad_release_lock' EXIT INT TERM HUP
photon_ipad_acquire_lock "test-ipad:unit=${UNIT_ONLY}:ui=${UI_ONLY}:skip=${SKIP_BUILD}"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "[test-ipad] Syncing crates + assets/fonts + vector NotoEmoji + apps/canvas-ipad to photon:~/${REMOTE_DIR}..."
  ssh -o BatchMode=yes photon "mkdir -p ~/${REMOTE_DIR}/apps/canvas-server ~/${REMOTE_DIR}/apps/canvas-ipad ~/${REMOTE_DIR}/crates ~/${REMOTE_DIR}/copy ~/${REMOTE_DIR}/assets/fonts ~/${REMOTE_DIR}/assets/fallback-fonts"

  rsync -az \
    "${REPO_ROOT}/copy/catalog.toml" \
    "photon:${REMOTE_DIR}/copy/catalog.toml"

  rsync -az --delete \
    "${REPO_ROOT}/assets/fonts/" \
    "photon:${REMOTE_DIR}/assets/fonts/"

  rsync -az --delete \
    --include='NotoEmoji-VariableFont_wght.ttf' \
    --exclude='*' \
    "${REPO_ROOT}/assets/fallback-fonts/" \
    "photon:${REMOTE_DIR}/assets/fallback-fonts/"

  rsync -az --delete \
    --exclude 'target/' \
    --exclude 'Build/' \
    --exclude '*.xcodeproj/' \
    --exclude 'pkg/' \
    "${REPO_ROOT}/Cargo.toml" \
    "${REPO_ROOT}/Cargo.lock" \
    "photon:${REMOTE_DIR}/"

  rsync -az --delete \
    --exclude 'pkg/' \
    "${REPO_ROOT}/crates/" \
    "photon:${REMOTE_DIR}/crates/"

  rsync -az --delete \
    "${REPO_ROOT}/apps/canvas-server/" \
    "photon:${REMOTE_DIR}/apps/canvas-server/"

  rsync -az --delete \
    --exclude 'Build/' \
    --exclude '*.xcodeproj/' \
    "${REPO_ROOT}/apps/canvas-ipad/" \
    "photon:${REMOTE_DIR}/apps/canvas-ipad/"
fi

q() { printf '%q' "$1"; }

echo "[test-ipad] Running headless iPad test suite on photon (unit_only=${UNIT_ONLY}, ui_only=${UI_ONLY}, skip_build=${SKIP_BUILD})..."
ssh -o BatchMode=yes photon "bash -s -- $(q "$REMOTE_DIR") $(q "$BUNDLE_ID") $(q "$PREFERRED_UDID") $(q "$DEVICE_UDID") $(q "$UNIT_ONLY") $(q "$UI_ONLY") $(q "$SKIP_BUILD") $(q "$BUILD_COMMIT")" <<'REMOTE_EOF'
set -euo pipefail

export PATH="/opt/homebrew/bin:$HOME/.cargo/bin:$PATH"
export RUSTUP_TOOLCHAIN=stable

REMOTE_DIR="$1"
BUNDLE_ID="$2"
PREFERRED_UDID="$3"
REQUESTED_UDID="$4"
UNIT_ONLY="$5"
UI_ONLY="$6"
SKIP_BUILD="$7"
BUILD_COMMIT="$8"

UDID=""
cleanup_remote() {
  if [[ -n "${UDID:-}" ]]; then
    xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
    xcrun simctl shutdown "$UDID" 2>/dev/null || true
  fi
}
trap cleanup_remote EXIT INT TERM HUP

cd "$HOME/${REMOTE_DIR}"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  RUST_TARGET="aarch64-apple-ios-sim"
  rustup target list --installed | grep -qx "$RUST_TARGET" || rustup target add "$RUST_TARGET"
  echo "[test-ipad] Building libcanvas_ffi.a for $RUST_TARGET..."
  CARGO_BUILD_JOBS=4 cargo build -p canvas-ffi --target "$RUST_TARGET"
  mkdir -p apps/canvas-ipad/Build/lib
  cp "target/$RUST_TARGET/debug/libcanvas_ffi.a" apps/canvas-ipad/Build/lib/libcanvas_ffi.a

  cd apps/canvas-ipad
  echo "[test-ipad] Running xcodegen..."
  xcodegen generate
else
  cd apps/canvas-ipad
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
    echo "[test-ipad] ERROR: No available iPad Simulator found on photon." >&2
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
  echo "[test-ipad] ERROR: Simulator UDID not found on photon: $UDID" >&2
  exit 1
}

DEVICE_STATE="${DEVICE_INFO%%$'\t'*}"
DEVICE_NAME="${DEVICE_INFO#*$'\t'}"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "[test-ipad] Building test targets (build-for-testing, zero simulators booted)..."
  xcodebuild \
    -project CanvasIPad.xcodeproj \
    -scheme Canvas-Dev \
    -configuration Debug-Dev \
    -sdk iphonesimulator \
    -destination "generic/platform=iOS Simulator" \
    ARCHS=arm64 \
    ONLY_ACTIVE_ARCH=YES \
    -derivedDataPath Build/DerivedData \
    CODE_SIGNING_ALLOWED=NO \
    BUILD_COMMIT="${BUILD_COMMIT}" \
    build-for-testing
fi

echo "[test-ipad] Resetting CoreSimulatorService and booting headless simulator (audio/media daemons disabled): ${DEVICE_NAME} (${UDID})..."
pkill -f "xcodebuild.*CanvasIPad" 2>/dev/null || true
xcrun simctl shutdown all 2>/dev/null || true
killall -9 com.apple.CoreSimulator.CoreSimulatorService 2>/dev/null || true
sleep 1
xcrun simctl boot "$UDID" \
  --disabledJob=com.apple.audio.systemsoundserver-simd \
  --disabledJob=com.apple.telephonyutilities.callservicesd \
  --disabledJob=com.apple.avconferenced \
  --disabledJob=com.apple.mediaremoted
xcrun simctl bootstatus "$UDID" -b >/dev/null

ONLY_TESTING_ARGS=()
if [[ "$UNIT_ONLY" -eq 1 ]]; then
  ONLY_TESTING_ARGS+=("-only-testing:CanvasIPadTests")
elif [[ "$UI_ONLY" -eq 1 ]]; then
  ONLY_TESTING_ARGS+=("-only-testing:CanvasIPadUITests")
fi

echo "[test-ipad] Executing xcodebuild test-without-building..."
xcodebuild \
  -project CanvasIPad.xcodeproj \
  -scheme Canvas-Dev \
  -configuration Debug-Dev \
  -sdk iphonesimulator \
  -destination "platform=iOS Simulator,id=${UDID}" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=YES \
  -derivedDataPath Build/DerivedData \
  CODE_SIGNING_ALLOWED=NO \
  BUILD_COMMIT="${BUILD_COMMIT}" \
  ${ONLY_TESTING_ARGS[@]+"${ONLY_TESTING_ARGS[@]}"} \
  test-without-building
REMOTE_EOF
