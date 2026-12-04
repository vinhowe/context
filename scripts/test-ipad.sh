#!/usr/bin/env bash
# Runs CanvasIPadTests (unit/FFI/Metal) and CanvasIPadUITests (XCUITest) on photon (Mac).
# STRICTLY HEADLESS: uses `xcrun simctl` only — NEVER opens Simulator.app GUI, boots with
# audio/telephony/media LaunchDaemons disabled, passes -shot-offline via the Canvas-Dev scheme,
# and shuts the simulator down cleanly via EXIT/INT/TERM/HUP trap (unless --keep-sim succeeds).
#
# Usage:
#   scripts/test-ipad.sh [options]
#
# Options:
#   --unit-only        run only CanvasIPadTests
#   --ui-only          run only CanvasIPadUITests
#   --only <spec>      run only matching test target/class/method (repeatable; e.g. CanvasIPadTests/TrackATests/testFoo)
#   --skip-build       reuse existing simulator build on photon (test-without-building)
#   --force-build      bypass incremental Rust/xcodegen fingerprint skip
#   --keep-sim         reuse a warm audio-disabled simulator across runs (still shuts down on failure)
#   --fresh-sim        force CoreSimulatorService reset + cold boot (overrides warm reuse)
#   --device <udid>    explicit iPad simulator UDID on photon
#   -h, --help         show this help message
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/lib/load-env.sh
source "${REPO_ROOT}/scripts/lib/load-env.sh"
context_load_env "${REPO_ROOT}"
PRIMARY_ROOT="$(context_primary_repo_root "${REPO_ROOT}")"
BUILD_COMMIT="$(git -C "${REPO_ROOT}" rev-parse HEAD 2>/dev/null || echo "")"
BUILD_BRANCH="$(git -C "${REPO_ROOT}" symbolic-ref --short HEAD 2>/dev/null || git -C "${REPO_ROOT}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")"
BUILD_DIRTY="$(git -C "${REPO_ROOT}" status --porcelain 2>/dev/null | head -n 1 | grep -q . && echo 1 || echo 0)"
MAC_HOST="${DEPLOY_MAC_HOST:?Set DEPLOY_MAC_HOST in .env}"
REMOTE_DIR="dev/canvas-ipad-build"
BUNDLE_ID="${IOS_BUNDLE_ID_DEV:-com.example.context.canvas.dev}"
PREFERRED_UDID="${IPAD_SIM_UDID:-}"

UNIT_ONLY=0
UI_ONLY=0
SKIP_BUILD=0
FORCE_BUILD=0
KEEP_SIM=0
FRESH_SIM=0
DEVICE_UDID=""
ONLY_SPECS=()

usage() {
  sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --unit-only) UNIT_ONLY=1; shift ;;
    --ui-only) UI_ONLY=1; shift ;;
    --only)
      [[ $# -ge 2 ]] || { echo "[test-ipad] Missing value for --only" >&2; exit 2; }
      ONLY_SPECS+=("$2"); shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --force-build) FORCE_BUILD=1; shift ;;
    --keep-sim) KEEP_SIM=1; shift ;;
    --fresh-sim) FRESH_SIM=1; shift ;;
    --device)
      [[ $# -ge 2 ]] || { echo "[test-ipad] Missing value for --device" >&2; exit 2; }
      DEVICE_UDID="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *)
      echo "[test-ipad] Unknown option: $1" >&2
      usage >&2
      exit 2 ;;
  esac
done

if [[ "$UNIT_ONLY" -eq 1 && "$UI_ONLY" -eq 1 ]]; then
  echo "[test-ipad] Cannot combine --unit-only and --ui-only" >&2
  exit 2
fi
if [[ "${#ONLY_SPECS[@]}" -gt 0 && ( "$UNIT_ONLY" -eq 1 || "$UI_ONLY" -eq 1 ) ]]; then
  echo "[test-ipad] Cannot combine --only with --unit-only or --ui-only" >&2
  exit 2
fi

# Serialize all photon iPad operations across concurrent agents/worktrees.
# shellcheck source=scripts/lib/photon-ipad-lock.sh
source "${REPO_ROOT}/scripts/lib/photon-ipad-lock.sh"
trap 'photon_ipad_release_lock' EXIT INT TERM HUP
photon_ipad_acquire_lock "test-ipad:unit=${UNIT_ONLY}:ui=${UI_ONLY}:only=${#ONLY_SPECS[@]}:skip=${SKIP_BUILD}:keep=${KEEP_SIM}"

ssh -o BatchMode=yes "${MAC_HOST}" "mkdir -p ~/${REMOTE_DIR}/scripts/lib ~/${REMOTE_DIR}/apps/canvas-server ~/${REMOTE_DIR}/apps/canvas-ipad ~/${REMOTE_DIR}/apps/canvas-web/src/lib/gpu ~/${REMOTE_DIR}/apps/sidebar/resources/AppIcon.icon ~/${REMOTE_DIR}/crates ~/${REMOTE_DIR}/copy ~/${REMOTE_DIR}/assets/fonts ~/${REMOTE_DIR}/assets/fallback-fonts"
rsync -az "${REPO_ROOT}/scripts/lib/ipad-test-helpers.py" "${MAC_HOST}:${REMOTE_DIR}/scripts/lib/ipad-test-helpers.py"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "[test-ipad] Syncing crates + assets/fonts + vector NotoEmoji + 3D toolbar asset + AppIcon.icon + apps/canvas-ipad to ${MAC_HOST}:~/${REMOTE_DIR}..."
  rsync -az "${REPO_ROOT}/apps/canvas-web/src/lib/gpu/toolbar-icons-bezier.json" \
    "${MAC_HOST}:${REMOTE_DIR}/apps/canvas-web/src/lib/gpu/toolbar-icons-bezier.json"
  rsync -az --delete "${REPO_ROOT}/apps/sidebar/resources/AppIcon.icon/" \
    "${MAC_HOST}:${REMOTE_DIR}/apps/sidebar/resources/AppIcon.icon/"
  rsync -az "${REPO_ROOT}/copy/catalog.toml" "${MAC_HOST}:${REMOTE_DIR}/copy/catalog.toml"
  rsync -az --delete "${REPO_ROOT}/assets/fonts/" "${MAC_HOST}:${REMOTE_DIR}/assets/fonts/"
  rsync -az --delete --include='NotoEmoji-VariableFont_wght.ttf' --exclude='*' \
    "${REPO_ROOT}/assets/fallback-fonts/" "${MAC_HOST}:${REMOTE_DIR}/assets/fallback-fonts/"
  rsync -az --delete --exclude 'target/' --exclude 'Build/' --exclude '*.xcodeproj/' --exclude 'pkg/' \
    "${REPO_ROOT}/Cargo.toml" "${REPO_ROOT}/Cargo.lock" "${MAC_HOST}:${REMOTE_DIR}/"
  rsync -az --delete --exclude 'pkg/' "${REPO_ROOT}/crates/" "${MAC_HOST}:${REMOTE_DIR}/crates/"
  rsync -az --delete "${REPO_ROOT}/apps/canvas-server/" "${MAC_HOST}:${REMOTE_DIR}/apps/canvas-server/"
  rsync -az --delete --exclude 'Build/' --exclude '*.xcodeproj/' \
    "${REPO_ROOT}/apps/canvas-ipad/" "${MAC_HOST}:${REMOTE_DIR}/apps/canvas-ipad/"
  if [[ ! -f "${REPO_ROOT}/apps/canvas-ipad/Configs/Local.xcconfig" && -f "${PRIMARY_ROOT}/apps/canvas-ipad/Configs/Local.xcconfig" ]]; then
    rsync -az "${PRIMARY_ROOT}/apps/canvas-ipad/Configs/Local.xcconfig" \
      "${MAC_HOST}:${REMOTE_DIR}/apps/canvas-ipad/Configs/Local.xcconfig"
  fi
fi

q() { printf '%q' "$1"; }

REMOTE_ARGS="$(q "$REMOTE_DIR") $(q "$BUNDLE_ID") $(q "$PREFERRED_UDID") $(q "$DEVICE_UDID") $(q "$UNIT_ONLY") $(q "$UI_ONLY") $(q "$SKIP_BUILD") $(q "$FORCE_BUILD") $(q "$KEEP_SIM") $(q "$FRESH_SIM") $(q "$BUILD_COMMIT") $(q "$BUILD_BRANCH") $(q "$BUILD_DIRTY")"
for spec in ${ONLY_SPECS[@]+"${ONLY_SPECS[@]}"}; do
  REMOTE_ARGS+=" $(q "$spec")"
done

echo "[test-ipad] Running headless iPad test suite on ${MAC_HOST} (unit_only=${UNIT_ONLY}, ui_only=${UI_ONLY}, only=${#ONLY_SPECS[@]}, skip_build=${SKIP_BUILD}, force_build=${FORCE_BUILD}, keep_sim=${KEEP_SIM}, fresh_sim=${FRESH_SIM})..."
ssh -o BatchMode=yes "${MAC_HOST}" "bash -s -- ${REMOTE_ARGS}" <<'REMOTE_EOF'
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
FORCE_BUILD="$8"
KEEP_SIM="$9"
FRESH_SIM="${10}"
BUILD_COMMIT="${11}"
BUILD_BRANCH="${12}"
BUILD_DIRTY="${13}"
shift 13
ONLY_COUNT="$#"
ONLY_SPECS=()
if [[ "$ONLY_COUNT" -gt 0 ]]; then
  ONLY_SPECS=("$@")
fi

UDID=""
TEST_PASSED=0
WARM_MARKER=""

cleanup_remote() {
  if [[ -n "${UDID:-}" ]]; then
    xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
    if [[ "$KEEP_SIM" -eq 1 && "$TEST_PASSED" -eq 1 ]]; then
      echo "[test-ipad] Keeping warm audio-disabled simulator booted (${UDID}) due to --keep-sim."
    else
      [[ -n "${WARM_MARKER:-}" ]] && rm -f "$WARM_MARKER" 2>/dev/null || true
      xcrun simctl shutdown "$UDID" 2>/dev/null || true
    fi
  fi
}
trap cleanup_remote EXIT INT TERM HUP

REPO_REMOTE="$HOME/${REMOTE_DIR}"
HELPER="${REPO_REMOTE}/scripts/lib/ipad-test-helpers.py"
cd "$REPO_REMOTE"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  RUST_TARGET="aarch64-apple-ios-sim"
  rustup target list --installed | grep -qx "$RUST_TARGET" || rustup target add "$RUST_TARGET"
  mkdir -p apps/canvas-ipad/Build/lib

  RUST_FP_FILE="apps/canvas-ipad/Build/.rust-sim.sha256"
  RUST_FP="$(python3 "$HELPER" fingerprint-rust "$REPO_REMOTE")"
  PREV_RUST_FP="$(cat "$RUST_FP_FILE" 2>/dev/null || true)"

  if [[ "$FORCE_BUILD" -eq 0 && "$RUST_FP" == "$PREV_RUST_FP" && -f "apps/canvas-ipad/Build/lib/libcanvas_ffi.a" && -f "target/$RUST_TARGET/debug/libcanvas_ffi.a" ]]; then
    echo "[test-ipad] Skipping cargo build (Rust inputs unchanged)."
  else
    echo "[test-ipad] Building libcanvas_ffi.a for $RUST_TARGET..."
    IPHONEOS_DEPLOYMENT_TARGET=26.0 CARGO_BUILD_JOBS=4 cargo build -p canvas-ffi --target "$RUST_TARGET"
    cp "target/$RUST_TARGET/debug/libcanvas_ffi.a" apps/canvas-ipad/Build/lib/libcanvas_ffi.a
    printf '%s\n' "$RUST_FP" > "$RUST_FP_FILE"
  fi

  cd apps/canvas-ipad
  XCG_FP_FILE="Build/.xcodegen.sha256"
  XCG_FP="$(python3 "$HELPER" fingerprint-xcodegen "$REPO_REMOTE")"
  PREV_XCG_FP="$(cat "$XCG_FP_FILE" 2>/dev/null || true)"
  if [[ "$FORCE_BUILD" -eq 0 && "$XCG_FP" == "$PREV_XCG_FP" && -f "CanvasIPad.xcodeproj/project.pbxproj" ]]; then
    echo "[test-ipad] Skipping xcodegen (project.yml + file list unchanged)."
  else
    echo "[test-ipad] Running xcodegen..."
    xcodegen generate
    printf '%s\n' "$XCG_FP" > "$XCG_FP_FILE"
  fi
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
devices = [d for rt, ds in data.get("devices", {}).items() if "iOS" in rt for d in ds if d.get("isAvailable", True)]
for d in devices:
    if d.get("udid") == preferred:
        print(d["udid"]); sys.exit(0)
for pat in ("iPad Pro 11-inch (M4)", "iPad Pro", "iPad"):
    for d in devices:
        if pat in d.get("name", ""):
            print(d["udid"]); sys.exit(0)
sys.exit(1)
' "$PREFERRED_UDID"
  )" || { echo "[test-ipad] ERROR: No available iPad Simulator found on photon." >&2; exit 1; }
fi

DEVICE_INFO="$(
  xcrun simctl list devices -j | python3 -c '
import json, sys
uid = sys.argv[1]
for ds in json.load(sys.stdin).get("devices", {}).values():
    for d in ds:
        if d.get("udid") == uid:
            print(d.get("state", "") + "\t" + d.get("name", "")); sys.exit(0)
sys.exit(1)
' "$UDID"
)" || { echo "[test-ipad] ERROR: Simulator UDID not found on photon: $UDID" >&2; exit 1; }

DEVICE_STATE="${DEVICE_INFO%%$'\t'*}"
DEVICE_NAME="${DEVICE_INFO#*$'\t'}"
WARM_MARKER="/tmp/canvas-ipad-sim-safe-${UDID}"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "[test-ipad] Building test targets (build-for-testing)..."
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
    BUILD_BRANCH="${BUILD_BRANCH}" \
    BUILD_DIRTY="${BUILD_DIRTY}" \
    build-for-testing
fi

if [[ "$FRESH_SIM" -eq 0 && "$DEVICE_STATE" == "Booted" && -f "$WARM_MARKER" ]]; then
  echo "[test-ipad] Reusing warm audio-disabled simulator: ${DEVICE_NAME} (${UDID})..."
  pkill -f "xcodebuild.*CanvasIPad" 2>/dev/null || true
  xcrun simctl terminate "$UDID" "$BUNDLE_ID" 2>/dev/null || true
else
  echo "[test-ipad] Resetting CoreSimulatorService and booting headless simulator (audio/media daemons disabled): ${DEVICE_NAME} (${UDID})..."
  rm -f "$WARM_MARKER"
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
  touch "$WARM_MARKER"
fi

ONLY_TESTING_ARGS=()
if [[ "$ONLY_COUNT" -gt 0 ]]; then
  for spec in "${ONLY_SPECS[@]}"; do
    ONLY_TESTING_ARGS+=("-only-testing:${spec}")
  done
elif [[ "$UNIT_ONLY" -eq 1 ]]; then
  ONLY_TESTING_ARGS+=("-only-testing:CanvasIPadTests")
elif [[ "$UI_ONLY" -eq 1 ]]; then
  ONLY_TESTING_ARGS+=("-only-testing:CanvasIPadUITests")
fi

mkdir -p Build/Logs/Test
RESULT_BUNDLE="Build/Logs/Test/last-run.xcresult"
RUN_LOG="Build/Logs/Test/last-run.log"
rm -rf "$RESULT_BUNDLE" "$RUN_LOG"

echo "[test-ipad] Executing xcodebuild test-without-building..."
set +e
xcodebuild \
  -project CanvasIPad.xcodeproj \
  -scheme Canvas-Dev \
  -configuration Debug-Dev \
  -sdk iphonesimulator \
  -destination "platform=iOS Simulator,id=${UDID}" \
  ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=YES \
  -derivedDataPath Build/DerivedData \
  -resultBundlePath "$RESULT_BUNDLE" \
  CODE_SIGNING_ALLOWED=NO \
  BUILD_COMMIT="${BUILD_COMMIT}" \
  BUILD_BRANCH="${BUILD_BRANCH}" \
  BUILD_DIRTY="${BUILD_DIRTY}" \
  ${ONLY_TESTING_ARGS[@]+"${ONLY_TESTING_ARGS[@]}"} \
  test-without-building 2>&1 | tee "$RUN_LOG"
TEST_EXIT="${PIPESTATUS[0]}"
set -e

if [[ "$TEST_EXIT" -ne 0 ]]; then
  python3 "$HELPER" diagnose-xcresult "$RESULT_BUNDLE" "$RUN_LOG" || true
  exit "$TEST_EXIT"
fi

TEST_PASSED=1
REMOTE_EOF
