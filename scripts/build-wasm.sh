#!/usr/bin/env bash
# Shared Canvas WASM build entrypoint used by both `just build-wasm` and `.github/workflows/ci.yml`
# so local and CI artifacts use identical SIMD flags, wasm-bindgen output, and optional wasm-opt.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "${ROOT}"

TARGET_DIR="${CARGO_TARGET_DIR:-target}"
OUT_DIR="crates/canvas-wasm/pkg"

# Never write through a symlinked pkg directory back into another checkout's artifacts.
if [[ -L "${OUT_DIR}" ]]; then
  rm -f "${OUT_DIR}"
fi
mkdir -p "${OUT_DIR}"

RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown -p canvas-wasm
wasm-bindgen --target web --out-dir "${OUT_DIR}" "${TARGET_DIR}/wasm32-unknown-unknown/release/canvas_wasm.wasm"

if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -O3 \
    --enable-simd \
    --enable-bulk-memory \
    --enable-nontrapping-float-to-int \
    --enable-sign-ext \
    --enable-mutable-globals \
    "${OUT_DIR}/canvas_wasm_bg.wasm" \
    -o "${OUT_DIR}/canvas_wasm_bg.wasm.opt"
  mv "${OUT_DIR}/canvas_wasm_bg.wasm.opt" "${OUT_DIR}/canvas_wasm_bg.wasm"
fi
