# Context

Two systems share this repo (`note-agent`, workspace scope `@context/*`):
- **Threads & Agents:** `apps/sidebar/`, `hub/`, `packages/agents/`, `packages/context/`, `packages/editor/` (read-only upstream T3 submodule in `vendor/t3code`).
- **Infinite Canvas:** `crates/*`, `apps/canvas-{web,ipad,server,share-worker}`, `packages/dev-review/`, `packages/ui-theme/`, `copy/catalog.toml`.

## Design Docs (read before changing an area)

- Sidebar / Threads / Hub: [apps/sidebar/DESIGN.md](apps/sidebar/DESIGN.md) & [apps/sidebar/CLAUDE.md](apps/sidebar/CLAUDE.md)
- Agents client / T3 adapter: [packages/agents/README.md](packages/agents/README.md) & [packages/agents/CLAUDE.md](packages/agents/CLAUDE.md)
- Infinite Canvas (Rust core, WebGPU, iPad Metal, Sync, Widgets): [docs/canvas-architecture.md](docs/canvas-architecture.md)

## How we work

- **Leave it better than you found it, in small honest steps.** One topic per commit. Commit a baseline before a big refactor so the refactor's diff reads on its own. Committing local work is the default (expected per issue/task); **never push unless asked**.
- **Build with the grain (Conceptual Integrity & Orthogonal Primitives).**
  - *Express features as general capabilities, never special cases:* strengthen the underlying primitive so the behavior falls out cleanly (e.g., z-ordered `opacity` draw batches rather than an `isEraserDimmed` renderer branch).
  - *Keep internal abstractions exercised today:* generalize internal code only as far as current callers actually use; invest deeper upfront only where changing course later requires migrating stored state (persisted schemas, sync wire contracts, coordinate/color spaces).
  - *Surface grain conflicts early:* if a request fights the architecture or forces contortions across layers, raise the tradeoff and propose the cleaner primitive before coding.
- **Cohesion over line caps.** No numeric file-length, function-length, parameter-count, or complexity limits. Fight for the smallest conceptual model and keep cohesive modules together — never slice into getter/setter callback bags, single-caller micro-helpers, or `-b`/`-c` overflow files, and never skip a hook (`--no-verify`).
- **Types tell the truth.** External data starts as `unknown` and is validated. No `any`, no `!` outside tests. Non-test Rust denies panics, indexing/slicing, `unsafe_code`, and core I/O (`crates/canvas-*/clippy.toml`).
- **Delete rather than keep "just in case".** `pnpm knip` stays clean; event logs keep the facts, anything derived can return later.
- **Behaviour changes are deliberate.** Changing what the sidebar shows or does means updating its behavior record in the same commit (`pnpm test:behavior --update`), and saying so.
- **Done means seen working where it runs.** Verify on `photon` (Mac) or physical iPad before calling it done, without driving the user's screen while they're using it.
- **Fast feedback stays fast.** Formatting is Prettier's (on commit) and `cargo fmt`'s. Edit hooks stay under a second; `pre-commit` and agent `Stop` hooks run changed-scoped, cached `pnpm check` (~4–6s warm, instant when cached) and pre-commit adds `just check-rust` for staged Rust changes. Anything slower (`pnpm test:behavior`, `pnpm check --all`) stays opt-in.
- **`/tmp` on `neutron` is RAM+swap `tmpfs` (7.8 GiB).** Never put Cargo builds, git worktrees, Chromium profiles, or large caches in `/tmp` — pass `TMPDIR=$HOME/.cache/tmp` (and use `scripts/disk-tmp.ts` in Node scripts).

## Taste & UI Guardrails

Compact, text-first interfaces; proportional type (not monospace); vim-navigable everywhere; plain words over jargon. Never the centered dot `"·"` or em dash `"—"` in UI text (separate with layout, chips, or commas). Use `<Icon>` from `@context/ui` (never Lucide or Unicode symbols; see [packages/ui/CLAUDE.md](packages/ui/CLAUDE.md) and `scripts/add-icon.ts`).

Canvas & shared UI: pure achromatic OKLCH grayscale (`C = 0`) for neutral chrome/grid, Concentric Geometry Law (uniform container padding + derived outer radii + continuous squircles via CSS `corner-shape: squircle` and SwiftUI `style: .continuous`), and UI Copy Provenance in `copy/catalog.toml` (AI-authored copy stays `status = "draft"` — DM Sans with dotted amber underline — until the user explicitly approves wording; never self-approve or run `apply-copy` unless asked).

## Commands

- `pnpm check` (note: in pnpm 12, use `--loglevel=silent`, not `-s` which means `--sequential`): changed-scoped and cached `types`, `lint`, `format`, `knip`, `knip:prod`, `design`, `invariants`, and `tests` (`--all` runs the full workspace suites, `--no-cache` bypasses the passing-run cache). Add `--plan` to preview scope and separate verification without running checks. Use `pnpm check --since main` to cover committed changes alongside local edits. On a fresh clone, follow [setup](README.md#install--verify) first.
- `just check-rust` / `just build-wasm` / `just check-pr` / `just verify-render-parity`: Rust fmt + panic-free/Sans-IO clippy + tests, WASM build, full Canvas PR gate, and Tier 2 render parity.
- `scripts/build-ipad.sh [sim|device]`, `scripts/shot-ipad.sh --help`, `scripts/test-ipad.sh --help`: build, headless screenshot, and test the iPad app on `photon` via strictly headless `xcrun simctl` (**never `open -a Simulator`**; scripts disable audio/media LaunchDaemons and live sync automatically). Run interactive remote-Mac (`photon`/`muon`) debug loops flat (top-level or 1-hop) rather than behind nested subagents.
- `pnpm test:behavior` (~600-step sidebar record, ~15s; `--update`, `--against <ref>`); `pnpm -C apps/sidebar test:perf` (~2 min); `pnpm usage` (opt-in read-only feature usage from photon).
- `scripts/redeploy-sidebar.sh`: stages a desktop update into `out.next` on `photon` (non-disruptive **Restart to update** pill; pass `--now` only when explicitly asked).
- `T3_SERVER_URL=<server> pnpm -C packages/agents dev`; on `photon`, `node scripts/cdp.ts <port> …` drives a renderer.

## Issues

Shared across all worktrees (`packages/issues`, `<git-common-dir>/issues/ops.jsonl`; `pnpm issue --help` for verbs):

- **Orient & claim:** `pnpm issue ready [--app X]`, `show <id>`, `claim <id>` before starting so parallel worktrees don't collide. If `show`/`ready` flags `WARN: upstream reopened`, inspect that blocker first.
- **File side bugs:** `pnpm issue add "<title>" [--app X] [--later] [--blocked-by ID] [--from ID]` and `block <id> <blocker-id>`.
- **Finish into `verify`:** one clean commit per issue, then `pnpm issue verify <id> --commit HEAD --note - [--attach <after.png> --caption "after" | --proof "<evidence>"] <<'EOF'` (1-sentence outcome + 2–4 scannable bullets). `verify` requires both `--note` and round-scoped proof (a new non-`before` attachment or `--proof`); only `close` when explicitly asked.
  - **Before/after screenshots are required for visible UI changes:** capture `before` before editing (unless the issue already has one) and tightly cropped `after` before verifying (`pnpm shot canvas|agents ...` for Web; `scripts/shot-ipad.sh ...` for iPad).
  - For desktop `sidebar`/`agents`/`dev-review` fixes, run `bash scripts/redeploy-sidebar.sh` (without `--now`).
