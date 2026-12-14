# Context

Two systems share this repo (`note-agent`, workspace scope `@context/*`):
- **Threads & Agents:** `apps/sidebar/`, `hub/`, `packages/agents/`, `packages/context/`, `packages/editor/` (read-only upstream T3 submodule in `vendor/t3code`).
- **Infinite Canvas:** `crates/*`, `apps/canvas-{web,ipad,server,share-worker}`, `packages/dev-review/`, `packages/ui-theme/`, `copy/catalog.toml`.

## Design Docs & Skills (read before changing an area)

- Sidebar / Threads / Hub: [apps/sidebar/DESIGN.md](apps/sidebar/DESIGN.md), [apps/sidebar/CLAUDE.md](apps/sidebar/CLAUDE.md), skill `.agents/skills/verify-sidebar/SKILL.md`
- Agents / T3 adapter: [packages/agents/README.md](packages/agents/README.md), [packages/agents/CLAUDE.md](packages/agents/CLAUDE.md), skill `.agents/skills/bump-t3/SKILL.md`
- Shared UI & Icons: [packages/ui/CLAUDE.md](packages/ui/CLAUDE.md)
- Infinite Canvas (Rust, WebGPU, iPad Metal, Sync, Widgets): [docs/canvas-architecture.md](docs/canvas-architecture.md), skills `.agents/skills/verify-canvas/SKILL.md` & `.agents/skills/verify-ipad/SKILL.md`
- Live Context.app debugging: prefer the `context-debug` MCP server (`.mcp.json` -> `scripts/context-debug-mcp.sh`) over ad-hoc SSH/CDP.

## How we work

- **Leave it better than you found it, in small honest steps.** One topic per commit. Commit a baseline before a big refactor so the refactor's diff reads on its own. Committing local work is the default (expected per issue/task); **never push unless asked**.
- **Build with the grain (Conceptual Integrity & Orthogonal Primitives).**
  - *Express features as general capabilities, never special cases:* strengthen the underlying primitive so the behavior falls out cleanly (e.g., z-ordered `opacity` draw batches rather than an `isEraserDimmed` renderer branch).
  - *Keep internal abstractions exercised today:* generalize internal code only as far as current callers use; invest deeper upfront only where changing course later requires migrating stored state (persisted schemas, sync wire contracts, coordinate/color spaces).
  - *Surface grain conflicts early:* if a request fights the architecture or forces contortions across layers, raise the tradeoff and propose the cleaner primitive before coding.
- **Cohesion over line caps.** No numeric file-length, function-length, parameter-count, or complexity limits. Fight for the smallest conceptual model and keep cohesive modules together — never slice into getter/setter callback bags, single-caller micro-helpers, or `-b`/`-c` overflow files, and never skip a hook (`--no-verify`).
- **Types tell the truth.** External data starts as `unknown` and is validated. No `any`, no `!` outside tests. Non-test Rust denies panics, indexing/slicing, `unsafe_code`, and core I/O (`crates/canvas-*/clippy.toml`).
- **Delete rather than keep "just in case".** `pnpm knip` stays clean; event logs keep the facts, anything derived can return later.
- **Behaviour changes are deliberate.** Changing what the sidebar shows or does means updating its behavior record in the same commit (`pnpm test:behavior --update`), and saying so.
- **Done means seen working where it runs.** Verify on `photon` (Mac) or physical iPad before calling it done, without driving the user's screen while they're using it.
- **Fast feedback stays fast.** Formatting is Prettier's (on commit) and `cargo fmt`'s. `pre-commit` and agent `Stop` hooks run changed-scoped, cached `pnpm check` (~4–6s warm). Pre-commit adds `just check-rust` for staged Rust changes. Anything slower (`pnpm test:behavior`, `pnpm check --all`) stays opt-in.

## Don't Hurt Yourself (Blast-Radius Rules)

1. **Never kill by pattern.** Never `pkill -f` or pattern-kill by name/worktree path — parallel worktrees, live dev servers, and your own agent share `neutron`/`photon`. Kill only PIDs you spawned, and never detach dev servers unless asked.
2. **Never touch live user state.** Never write to `~/.t3/userdata` or live `photon` Context data (use `SIDEBAR_DATA=/tmp/sidebar-test`), never `open -a Simulator`, and never pass `--now` to `scripts/redeploy-sidebar.sh` unless asked.
3. **Respect `/tmp` and worktree setup.** `/tmp` on `neutron` is 7.8 GiB `tmpfs`: pass `TMPDIR=$HOME/.cache/tmp` for Cargo/worktrees/Chromium and use `scripts/disk-tmp.ts` in Node scripts. Wait while `.t3/setup-running` names a live PID before running `pnpm install`.

## Hit Every Surface

Before calling cross-cutting work done, walk the relevant chain and note which surfaces applied:
- **Canvas:** Rust core (`crates/`) -> bindings (`scripts/gen-canvas-bindings.ts`) -> `apps/canvas-web` -> `apps/canvas-ipad` -> `apps/canvas-server` / `apps/canvas-share-worker` -> `copy/catalog.toml`.
- **Threads & Agents:** `apps/sidebar` (main, preload, 3-layer renderer) -> `packages/agents` -> `hub` -> `packages/context` -> `packages/ui` -> `copy/catalog.toml` -> keymaps (`apps/sidebar/src/shared/keybind-audit.test.ts`).

## Taste & UI Guardrails

Compact, text-first interfaces; proportional type (not monospace); vim-navigable everywhere; plain words over jargon. Never the centered dot `"·"` or em dash `"—"` in UI text (separate with layout, chips, or commas). Use `<Icon>` from `@context/ui` (never Lucide or Unicode symbols; see [packages/ui/CLAUDE.md](packages/ui/CLAUDE.md) and `scripts/add-icon.ts`).

Canvas & shared UI: pure achromatic OKLCH grayscale (`C = 0`) for neutral chrome/grid, Concentric Geometry Law (uniform container padding + derived outer radii + continuous squircles via CSS `corner-shape: squircle` and SwiftUI `style: .continuous`), and UI Copy Provenance in `copy/catalog.toml` (AI-authored copy stays `status = "draft"` until the user explicitly approves wording; never self-approve or run `apply-copy` unless asked).

## Commands

- `pnpm check` (in pnpm 12, use `--loglevel=silent`, not `-s` which means `--sequential`): changed-scoped cached `types`, `lint`, `format`, `knip`, `knip:prod`, `design`, `invariants`, `tests` (`--all` runs the full workspace suites, `--no-cache` bypasses the passing-run cache). Use `pnpm check --since main` to include branch changes alongside local edits. Add `--plan` to preview scope and separate verification without running checks. On a fresh clone, follow [setup](README.md#install--verify) first.
- `just check-rust` / `just build-wasm` / `just check-pr` / `just verify-render-parity`: Rust fmt + clippy + tests, WASM build, Canvas PR gate, and pixel parity.
- `pnpm test:behavior` (~15s; `--update`, `--against <ref>`); `pnpm worktree:prune` (dry-run merged worktree/branch cleanup); `pnpm bump:t3` & `pnpm smoke:t3`.
- Surface runbooks (iPad headless `simctl`, `canvas-dev-use`, `redeploy-sidebar.sh`, `context-debug` MCP): see `.agents/skills/`.

## Issues

Shared across all worktrees (`packages/issues`, `<git-common-dir>/issues/ops.jsonl`; `pnpm issue --help` for verbs):

- **Orient & claim:** `pnpm issue ready [--app X]`, `show <id>`, `claim <id>` before starting so parallel worktrees don't collide. If `show`/`ready` flags `WARN: upstream reopened`, inspect that blocker first.
- **File side bugs:** `pnpm issue add "<title>" [--app X] [--later] [--blocked-by ID] [--from ID]` and `block <id> <blocker-id>`.
- **Finish into `verify`:** one clean commit per issue, then `pnpm issue verify <id> --commit HEAD --note - [--attach <after.png> --caption "after" | --proof "<evidence>"] <<'EOF'` (1-sentence outcome + 2–4 scannable bullets). Requires `--note` and round-scoped proof; only `close` when explicitly asked. Capture `before`/`after` screenshots for visible UI changes (`pnpm shot canvas|agents ...` or `scripts/shot-ipad.sh`), and run `bash scripts/redeploy-sidebar.sh` for desktop fixes.
