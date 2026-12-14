---
name: verify-sidebar
description: Inspect, debug, screenshot, and stage updates for the Electron desktop Context.app (`apps/sidebar`, `packages/agents`, `packages/dev-review`) on photon without disrupting the user's live session.
---

# Verify Sidebar & Desktop Shell

## 1. Prefer the `context-debug` MCP Server First

`scripts/context-debug-mcp.sh` (registered in `.mcp.json` as `context-debug`) bridges directly to the live Context.app debug daemon on `photon` over a 0600 Unix socket / zero-port SSH bridge without opening ports or stealing window focus.

Available tools (`apps/sidebar/src/debug-mcp/server.ts`):
- `context_ping` / `context_targets`: check connectivity and list shell targets (`context`, `sidebar`, etc.).
- `context_state` / `context_dom` / `context_layout`: inspect Svelte app state, DOM snapshots, and element spacing/gaps.
- `context_console` / `context_diag` / `context_audit`: read renderer console ring, diagnostics, and audit log.
- `context_screenshot` / `context_eval`: capture PNGs and evaluate expressions in non-private shells (fail-closed on `data-private` targets).

Fall back to `node scripts/cdp.ts <port>` on `photon` only when debugging a detached dev renderer not attached to the daemon.

## 2. Behavior & Unit Verification

```bash
# Fast changed-scoped checks (types, oxlint, eslint, format, knip, design, invariants, unit tests)
pnpm check

# ~600-step outliner behavior record (update deliberately in the same commit when UI behavior changes)
pnpm test:behavior
pnpm test:behavior --update
pnpm test:behavior --against main
```

## 3. Isolated Live Testing on `photon`

- Never point an experimental launch at the user's live data directory. Test against `SIDEBAR_DATA=/tmp/sidebar-test` (configured in `photon`'s `~/.context.env`) and restore real data afterwards.
- Capture tightly cropped `before` (before editing) and `after` screenshots (`pnpm shot agents ...` or `context_screenshot`) for every visible UI change before calling `pnpm issue verify`.

## 4. Non-Disruptive Desktop Staging

```bash
# Builds and stages into out.next on photon (shows the non-disruptive "Restart to update" pill)
bash scripts/redeploy-sidebar.sh
```

Never pass `--now` to `scripts/redeploy-sidebar.sh` unless the user explicitly asks to restart Context.app immediately.
