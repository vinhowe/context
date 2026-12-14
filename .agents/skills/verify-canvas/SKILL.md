---
name: verify-canvas
description: Build, verify, screenshot, profile, and stage Infinite Canvas changes across Rust crates, WASM, WebGPU (`apps/canvas-web`), and `apps/canvas-server`.
---

# Verify Infinite Canvas (Rust + WASM + WebGPU)

## 1. Fast Core & PR Gate

```bash
# Always pass disk-backed TMPDIR on neutron (/tmp is 7.8 GiB tmpfs)
TMPDIR="$HOME/.cache/tmp" just check-rust

# Rebuild Canvas WASM bundle (required after crates/canvas-* changes before web tests)
TMPDIR="$HOME/.cache/tmp" just build-wasm

# Full PR gate (pnpm check + check-rust + build-wasm + canvas-web build)
TMPDIR="$HOME/.cache/tmp" just check-pr
```

## 2. Browser Visual, Parity & HTML-in-Canvas Gates

```bash
# Real-browser visual, DOM-overlap, live preview, and reload-persistence check
just verify-canvas-web

# Tier 2 WebGPU vs pure-Rust GpuFrame pixel parity gate
just verify-render-parity

# Live Chrome WebGPU HTML-in-Canvas widget compositing & z-order gate
just verify-html-in-canvas

# Tightly cropped before/after screenshots for `pnpm issue verify`
pnpm shot canvas --help
```

## 3. Live Workbench Slot (`canvas-dev`) & Perf Telemetry

Switch the live `canvas-dev` workbench slot (with isolated SQLite DB) between `main` and a worktree:

```bash
just canvas-dev-status
just canvas-dev-use <worktree-name> --build
just canvas-dev-use main
```

Query commit-over-commit 120Hz frame-time and hitch telemetry:

```bash
just perf --help
pnpm perf
```

## 4. Cross-Surface Check

If a change touches `crates/canvas-client`, `crates/canvas-engine`, `crates/canvas-ffi`, or `copy/catalog.toml`:
- Re-run `node scripts/gen-canvas-bindings.ts` when FFI/WASM/DTO specs change.
- Verify `apps/canvas-ipad` parity (see `.agents/skills/verify-ipad/SKILL.md`).
- Keep AI-authored copy in `copy/catalog.toml` as `status = "draft"`; never self-approve.
