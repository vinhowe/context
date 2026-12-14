# Context

Two systems share this repo (`note-agent`, workspace scope `@context/*`):
- **Threads & Agents:** `apps/sidebar/`, `hub/`, `packages/agents/`, `packages/context/`, `packages/editor/` (read-only upstream T3 submodule in `vendor/t3code`).
- **Infinite Canvas:** `crates/*`, `apps/canvas-{web,ipad,server,share-worker}`, `packages/dev-review/`, `packages/ui-theme/`, `copy/catalog.toml`.

## Design Docs & Skills (read before changing an area)

- Sidebar / Threads / Hub: [apps/sidebar/DESIGN.md](apps/sidebar/DESIGN.md), [apps/sidebar/CLAUDE.md](apps/sidebar/CLAUDE.md), `.agents/skills/verify-sidebar/SKILL.md`
- Agents / T3 adapter: [packages/agents/README.md](packages/agents/README.md), [packages/agents/CLAUDE.md](packages/agents/CLAUDE.md), `.agents/skills/bump-t3/SKILL.md`
- Shared UI & Icons: [packages/ui/CLAUDE.md](packages/ui/CLAUDE.md)
- Infinite Canvas (Rust, WebGPU, iPad Metal, Sync, Widgets): [docs/canvas-architecture.md](docs/canvas-architecture.md), `.agents/skills/verify-canvas/SKILL.md`, `.agents/skills/verify-ipad/SKILL.md`
- Live Context.app debugging: prefer the `context-debug` MCP server (`.mcp.json` -> `scripts/context-debug-mcp.sh`) over ad-hoc SSH/CDP.

## How we work

- **Leave it better than you found it, in small honest steps.** One topic per commit; commit a baseline before a big refactor. Committing local work is the default; **never push unless asked**.
- **Build with the grain (Conceptual Integrity & Orthogonal Primitives).**
  - Express features as general capabilities, never special cases (strengthen the underlying primitive rather than adding branch hacks).
  - Keep internal abstractions exercised today; invest deeper upfront only where stored state or wire contracts would require migration later.
  - Surface grain conflicts early: if a request fights the architecture, propose the cleaner primitive before coding.
- **Cohesion over line caps.** No numeric length/complexity caps; keep cohesive modules together (no micro-helper slicing or `-b`/`-c` overflow files), and never skip hooks (`--no-verify`).
- **Types tell the truth.** External data starts as `unknown` and is validated. No `any`, no `!` outside tests. Non-test Rust denies panics, indexing/slicing, `unsafe_code`, and core I/O (`crates/canvas-*/clippy.toml`).
- **Delete rather than keep "just in case".** `pnpm knip` stays clean; event logs keep facts, anything derived can return later.
- **Behaviour changes are deliberate.** Update the sidebar behavior record in the same commit (`pnpm test:behavior --update`) and say so.
- **Done means seen working where it runs.** Verify on `photon` or physical iPad without driving the user's screen while they use it.
- **Fast feedback stays fast.** Prettier (`format-staged`) and `cargo fmt` format on commit. `pre-commit` and agent `Stop` hooks run changed-scoped cached `pnpm check` (~4-6s warm); `pre-commit` adds `just check-rust` for staged Rust changes. Slower suites (`pnpm test:behavior`, `pnpm check --all`) stay opt-in.

## Don't Hurt Yourself (Blast-Radius Rules)

1. **Never kill by pattern.** Never `pkill -f` or pattern-kill by name/worktree path — parallel worktrees, live servers, and your own agent share `neutron`/`photon`. Kill only PIDs you spawned, and never detach dev servers unless asked.
2. **Never touch live user state.** Never write to `~/.t3/userdata` or live `photon` Context data (use `SIDEBAR_DATA=/tmp/sidebar-test`), never `open -a Simulator`, and never pass `--now` to `scripts/redeploy-sidebar.sh` unless asked.
3. **Respect `/tmp` and worktree setup.** `/tmp` on `neutron` is 7.8 GiB `tmpfs`: pass `TMPDIR=$HOME/.cache/tmp` for Cargo/worktrees/Chromium and use `scripts/disk-tmp.ts` in Node scripts. Wait while `.t3/setup-running` names a live PID before running `pnpm install`.

## Hit Every Surface

Walk the relevant chain before calling cross-cutting work done and note which surfaces applied:
- **Canvas:** `crates/` -> `scripts/gen-canvas-bindings.ts` -> `apps/canvas-web` -> `apps/canvas-ipad` -> `apps/canvas-server` / `apps/canvas-share-worker` -> `copy/catalog.toml`.
- **Threads & Agents:** `apps/sidebar` (main, preload, 3-layer renderer) -> `packages/agents` -> `hub` -> `packages/context` -> `packages/ui` -> `copy/catalog.toml` -> `apps/sidebar/src/shared/keybind-audit.test.ts`.

## Taste & UI Guardrails

Compact, text-first, proportional-type, vim-navigable UIs with plain words. Never `"·"` or `"—"` in UI text (use layout, chips, or commas). Use `<Icon>` from `@context/ui` (never Lucide or Unicode UI symbols; see [packages/ui/CLAUDE.md](packages/ui/CLAUDE.md) and `scripts/add-icon.ts`).

Canvas & shared UI: pure achromatic OKLCH grayscale (`C = 0`) for neutral chrome/grid, Concentric Geometry Law (uniform container padding, derived outer radii, continuous squircles), and UI Copy Provenance in `copy/catalog.toml` (AI-authored copy stays `status = "draft"` until user-approved; never self-approve or run `apply-copy` unless asked).

## Commands

- `pnpm check` (pnpm 12: use `--loglevel=silent`, not `-s` which means `--sequential`): changed-scoped cached checks (`--all`, `--no-cache`, `--since <ref>`, `--plan`). Fresh clone: [README.md](README.md#install--verify).
- `just check-rust` / `just build-wasm` / `just check-pr` / `just verify-render-parity`; `pnpm test:behavior` (`--update`, `--against <ref>`); `pnpm worktree:prune`; `pnpm bump:t3` & `pnpm smoke:t3`.
- Surface runbooks (`context-debug` MCP, `redeploy-sidebar.sh`, `canvas-dev-use`, headless iPad `simctl`): `.agents/skills/`.

## Issues

Shared across worktrees (`packages/issues`, `<git-common-dir>/issues/ops.jsonl`; `pnpm issue --help`):

- **Orient & claim:** `pnpm issue ready [--app X]`, `show <id>`, `claim <id>` before starting. Inspect any blocker flagged `WARN: upstream reopened`.
- **File side bugs:** `pnpm issue add "<title>" [--app X] [--later] [--blocked-by ID] [--from ID]` and `block <id> <blocker-id>`.
- **Finish & review:** one clean commit per issue, then `pnpm issue verify <id> --commit HEAD --note - [--attach <after.png> --caption "after" | --proof "<evidence>"] <<'EOF'` (1-sentence outcome + 2-4 bullets; only `close` when asked). Capture `before`/`after` shots (`pnpm shot ...` or `scripts/shot-ipad.sh`), run `bash scripts/redeploy-sidebar.sh` for desktop fixes, and use `pnpm issue review [--against <ref>] [--html]` to batch-review verified items.
