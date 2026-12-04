#!/usr/bin/env bash
# Syncs the minimal Rust + iPad workspace to photon (Mac) and builds CanvasIPad.
# Modes:
#   scripts/build-ipad.sh sim     — Build single-slice aarch64-apple-ios-sim staticlib + Simulator app
#   scripts/build-ipad.sh device  — Build aarch64-apple-ios staticlib, sign via context-signing keychain, install onto muon
set -euo pipefail

MODE="${1:-sim}"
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
DEVICE_UDID="${IPAD_DEVICE_UDID:-}"

if [[ "$MODE" != "sim" && "$MODE" != "device" ]]; then
  echo "Usage: $0 [sim|device]" >&2
  exit 1
fi
if [[ "$MODE" == "device" && -z "$DEVICE_UDID" ]]; then
  echo "[build-ipad] Set IPAD_DEVICE_UDID in .env for device installs" >&2
  exit 1
fi

# Serialize all photon iPad operations across concurrent agents/worktrees.
# shellcheck source=scripts/lib/photon-ipad-lock.sh
source "${REPO_ROOT}/scripts/lib/photon-ipad-lock.sh"
trap 'photon_ipad_release_lock' EXIT INT TERM HUP
photon_ipad_acquire_lock "build-ipad:${MODE}"

echo "[build-ipad] Syncing canonical 2.5D icons & design tokens -> apps/canvas-ipad/Sources..."
node "${REPO_ROOT}/scripts/export-ipad-icons.ts"
node "${REPO_ROOT}/scripts/export-ipad-tokens.ts"

echo "[build-ipad] Syncing crates + assets/fonts + vector NotoEmoji + 3D toolbar asset + AppIcon.icon + apps/canvas-ipad to ${MAC_HOST}:~/${REMOTE_DIR}..."
ssh -o BatchMode=yes "${MAC_HOST}" "mkdir -p ~/${REMOTE_DIR}/apps/canvas-server ~/${REMOTE_DIR}/apps/canvas-ipad ~/${REMOTE_DIR}/apps/canvas-web/src/lib/gpu ~/${REMOTE_DIR}/apps/sidebar/resources/AppIcon.icon ~/${REMOTE_DIR}/crates ~/${REMOTE_DIR}/copy ~/${REMOTE_DIR}/assets/fonts ~/${REMOTE_DIR}/assets/fallback-fonts"

rsync -az \
  "${REPO_ROOT}/apps/canvas-web/src/lib/gpu/toolbar-icons-bezier.json" \
  "${MAC_HOST}:${REMOTE_DIR}/apps/canvas-web/src/lib/gpu/toolbar-icons-bezier.json"

rsync -az --delete \
  "${REPO_ROOT}/apps/sidebar/resources/AppIcon.icon/" \
  "${MAC_HOST}:${REMOTE_DIR}/apps/sidebar/resources/AppIcon.icon/"

rsync -az \
  "${REPO_ROOT}/copy/catalog.toml" \
  "${MAC_HOST}:${REMOTE_DIR}/copy/catalog.toml"

rsync -az --delete \
  "${REPO_ROOT}/assets/fonts/" \
  "${MAC_HOST}:${REMOTE_DIR}/assets/fonts/"

rsync -az --delete \
  --include='NotoEmoji-VariableFont_wght.ttf' \
  --exclude='*' \
  "${REPO_ROOT}/assets/fallback-fonts/" \
  "${MAC_HOST}:${REMOTE_DIR}/assets/fallback-fonts/"

rsync -az --delete \
  --exclude 'target/' \
  --exclude 'Build/' \
  --exclude '*.xcodeproj/' \
  --exclude 'pkg/' \
  "${REPO_ROOT}/Cargo.toml" \
  "${REPO_ROOT}/Cargo.lock" \
  "${MAC_HOST}:${REMOTE_DIR}/"

rsync -az --delete \
  --exclude 'pkg/' \
  "${REPO_ROOT}/crates/" \
  "${MAC_HOST}:${REMOTE_DIR}/crates/"

rsync -az --delete \
  "${REPO_ROOT}/apps/canvas-server/" \
  "${MAC_HOST}:${REMOTE_DIR}/apps/canvas-server/"

rsync -az --delete \
  --exclude 'Build/' \
  --exclude '*.xcodeproj/' \
  "${REPO_ROOT}/apps/canvas-ipad/" \
  "${MAC_HOST}:${REMOTE_DIR}/apps/canvas-ipad/"

if [[ ! -f "${REPO_ROOT}/apps/canvas-ipad/Configs/Local.xcconfig" && -f "${PRIMARY_ROOT}/apps/canvas-ipad/Configs/Local.xcconfig" ]]; then
  rsync -az "${PRIMARY_ROOT}/apps/canvas-ipad/Configs/Local.xcconfig" \
    "${MAC_HOST}:${REMOTE_DIR}/apps/canvas-ipad/Configs/Local.xcconfig"
fi

ssh -o BatchMode=yes "${MAC_HOST}" "bash -c 'set -euo pipefail
export PATH=\"/opt/homebrew/bin:\$HOME/.cargo/bin:\$PATH\"
export RUSTUP_TOOLCHAIN=stable
cd \"\$HOME/${REMOTE_DIR}\"

if [[ \"${MODE}\" == \"sim\" ]]; then
  RUST_TARGET=aarch64-apple-ios-sim
else
  RUST_TARGET=aarch64-apple-ios
fi

rustup target list --installed | grep -qx \"\$RUST_TARGET\" || rustup target add \"\$RUST_TARGET\"

echo \"[build-ipad] Building libcanvas_ffi.a for \$RUST_TARGET...\"
if [[ \"${MODE}\" == \"device\" && \"\${IPAD_RUST_PROFILE:-release}\" == \"release\" ]]; then
  IPHONEOS_DEPLOYMENT_TARGET=26.0 CARGO_BUILD_JOBS=4 cargo build --release -p canvas-ffi --target \"\$RUST_TARGET\"
  RUST_LIB_PATH=\"target/\$RUST_TARGET/release/libcanvas_ffi.a\"
else
  IPHONEOS_DEPLOYMENT_TARGET=26.0 CARGO_BUILD_JOBS=4 cargo build -p canvas-ffi --target \"\$RUST_TARGET\"
  RUST_LIB_PATH=\"target/\$RUST_TARGET/debug/libcanvas_ffi.a\"
fi

mkdir -p apps/canvas-ipad/Build/lib
cp \"\$RUST_LIB_PATH\" apps/canvas-ipad/Build/lib/libcanvas_ffi.a

cd apps/canvas-ipad
echo \"[build-ipad] Running xcodegen...\"
xcodegen generate

if [[ \"${MODE}\" == \"sim\" ]]; then
  echo \"[build-ipad] Building Canvas-Dev for iPad Simulator (compile-only, zero simulators booted)...\"
  xcodebuild \
    -project CanvasIPad.xcodeproj \
    -scheme Canvas-Dev \
    -configuration Debug-Dev \
    -sdk iphonesimulator \
    -destination \"generic/platform=iOS Simulator\" \
    ARCHS=arm64 \
    ONLY_ACTIVE_ARCH=YES \
    -derivedDataPath Build/DerivedData \
    CODE_SIGNING_ALLOWED=NO \
    BUILD_COMMIT="${BUILD_COMMIT}" \
    BUILD_BRANCH="${BUILD_BRANCH}" \
    BUILD_DIRTY="${BUILD_DIRTY}" \
    build 2>&1 | grep -E \"error:|warning:|BUILD SUCCEEDED|BUILD FAILED\" | tail -n 30
else
  echo \"[build-ipad] Unlocking context-signing keychain and building for device (${DEVICE_UDID})...\"
  KC=\"\$HOME/Library/Keychains/context-signing.keychain-db\"
  PW=\"\$(cat \"\$HOME/.config/context-signing/keychain-password\")\"
  security unlock-keychain -p \"\$PW\" \"\$KC\"
  security list-keychains -d user -s \"\$KC\" \"\$HOME/Library/Keychains/login.keychain-db\"

  xcodebuild \
    -project CanvasIPad.xcodeproj \
    -scheme Canvas-Dev \
    -configuration Debug-Dev \
    -destination \"platform=iOS,id=${DEVICE_UDID}\" \
    -derivedDataPath Build/DerivedData-Device \
    -allowProvisioningUpdates \
    BUILD_COMMIT="${BUILD_COMMIT}" \
    BUILD_BRANCH="${BUILD_BRANCH}" \
    BUILD_DIRTY="${BUILD_DIRTY}" \
    build | tail -n 25

  APP_PATH=\"Build/DerivedData-Device/Build/Products/Debug-Dev-iphoneos/Context.app\"
  echo \"[build-ipad] Installing \$APP_PATH onto device...\"
  xcrun devicectl device install app --device \"${DEVICE_UDID}\" \"\$APP_PATH\"
fi
'"
