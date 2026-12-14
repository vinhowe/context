---
name: verify-ipad
description: Build, capture headless screenshots, and run unit/UI tests for `apps/canvas-ipad` on photon (Mac) or physical iPad via `scripts/ipad.ts`.
---

# Verify Canvas iPad (`apps/canvas-ipad`)

All iPad commands run **strictly headless** on `photon` via `xcrun simctl` (wrappers `scripts/build-ipad.sh`, `scripts/shot-ipad.sh`, `scripts/test-ipad.sh` delegating to `scripts/ipad.ts`).

**Hard rules:**
- **Never run `open -a Simulator`** or drive the user's macOS GUI.
- Run interactive remote-Mac (`photon`/`muon`) debug loops flat (top-level or 1-hop), never behind nested subagents.
- Scripts automatically disable audio/telephony/media LaunchDaemons, pass `-shot-offline`, and clean up the simulator on exit.

## Build & Deploy

```bash
# Build single-slice aarch64-apple-ios-sim staticlib + Simulator app
scripts/build-ipad.sh sim

# Build device staticlib, sign, and install onto physical iPad (muon)
scripts/build-ipad.sh device
```

## Headless Screenshots (`before` / `after`)

```bash
# Single scene
scripts/shot-ipad.sh --scene default --appearance light /path/to/out.png

# Batch multiple scenes in one simulator boot (much faster)
scripts/shot-ipad.sh --batch default:/path/to/default.png --batch palette:/path/to/palette.png --query "text"

# Reuse an existing Debug-Dev Simulator build on photon
scripts/shot-ipad.sh --skip-build --scene selection --tool ink /path/to/out.png
```

Valid scenes: `default`, `empty`, `peers`, `selection`, `palette`, `review`, `editing`, `slug-math`, `media-lock`, `media-pdf`, `stress`, `widget-zoom`.

## Unit & UI Tests

```bash
# Unit/FFI/Metal tests only (fast)
scripts/test-ipad.sh --unit-only

# Targeted test class/method, reusing warm audio-disabled simulator
scripts/test-ipad.sh --unit-only --keep-sim --only CanvasIPadTests/TrackATests

# XCUITest suite
scripts/test-ipad.sh --ui-only
```
