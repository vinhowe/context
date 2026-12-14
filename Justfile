set shell := ["bash", "-euo", "pipefail", "-c"]

default:
    @just --list

# Fast inner-loop verification (TS + Rust)
check-fast:
    pnpm check
    just check-rust

# Rust workspace verification (fmt + panic-free clippy + tests)
check-rust:
    cargo fmt --all -- --check
    cargo clippy --workspace --all-targets -- -D warnings
    cargo test --workspace

# Full PR quality gate (TS/Svelte check + Rust + WASM + Canvas web build)
check-pr: check-fast
    just build-wasm
    pnpm --filter @context/canvas-web build

# Real-browser visual, DOM-overlap, Live Preview, and reload-persistence verification
verify-canvas-web:
    node --experimental-strip-types scripts/verify-canvas-web.ts

# Tier 2 cross-platform WebGPU vs pure-Rust GpuFrame pixel parity gate
verify-render-parity:
    node --experimental-strip-types scripts/verify-render-parity.ts

# Live Chrome 157+ WebGPU HTML-in-Canvas widget compositing & z-order gate
verify-html-in-canvas:
    node --experimental-strip-types scripts/verify-html-in-canvas.ts

# Auto-format workspace (TS/Svelte/JSON + Rust)
fmt:
    pnpm format
    cargo fmt --all

# Individual checks
lint:
    pnpm lint

typecheck:
    pnpm typecheck

test:
    pnpm test

# Dev loops
dev-canvas-web:
    pnpm --filter @context/canvas-web dev

dev-canvas-server:
    cargo run -p canvas-server

build-wasm: build-wasm-release

build-wasm-release:
    @if [[ -L crates/canvas-wasm/pkg ]]; then echo "Refusing to write through a linked WASM package. Run pnpm run prepare to migrate a legacy worktree." >&2; exit 1; fi
    RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown -p canvas-wasm
    wasm-bindgen --target web --out-dir crates/canvas-wasm/pkg "${CARGO_TARGET_DIR:-target}/wasm32-unknown-unknown/release/canvas_wasm.wasm"
    if command -v wasm-opt >/dev/null 2>&1; then wasm-opt -O3 --enable-simd --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals crates/canvas-wasm/pkg/canvas_wasm_bg.wasm -o crates/canvas-wasm/pkg/canvas_wasm_bg.wasm.opt && mv crates/canvas-wasm/pkg/canvas_wasm_bg.wasm.opt crates/canvas-wasm/pkg/canvas_wasm_bg.wasm; fi

build-ipad-sim:
    bash scripts/build-ipad.sh sim

deploy-ipad:
    bash scripts/build-ipad.sh device

# Deploy helpers
deploy-share-dev:
    bash ops/deploy-share-dev.sh

restart-context-dev:
    cargo build -p canvas-server
    systemctl --user restart context-server-dev.service

# Switch the live canvas-dev.tailnet.ts.net workbench slot to main or a worktree (with isolated SQLite DB)
canvas-dev-use target="status" *flags="":
    bash scripts/canvas-dev-use.sh "{{target}}" {{flags}}

canvas-dev-status:
    bash scripts/canvas-dev-use.sh status

# Query commit-over-commit Canvas hitch telemetry (`just perf --help` for full optimization loop)
perf *args="":
    node scripts/perf-report.ts {{args}}

redeploy-sidebar:
    bash scripts/redeploy-sidebar.sh

redeploy-context:
    bash scripts/redeploy-context.sh
