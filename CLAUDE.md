# Context

Two systems share this repo (directory `note-agent`, workspace scope `@context/*`): the threads &
agents system (`apps/sidebar/`, `hub/`, `packages/agents/`, `packages/context/`, upstream T3
read-only in `vendor/t3code`, see `apps/sidebar/DESIGN.md` and `packages/agents/README.md`), and
the infinite canvas (`crates/*`, `apps/canvas-{web,ipad,server}`, `packages/dev-review`,
`packages/ui-theme`, `copy/catalog.toml`, see `docs/canvas-architecture.md`). Read the design doc
for whatever you touch before changing it.

## How we work

- **Leave it better than you found it, in small honest steps.** One topic per commit. Commit a
  baseline before a big refactor, so the refactor's diff can be read on its own. Committing local
  work is always allowed (and expected per issue/task); never push unless asked.
- **Build with the grain (Conceptual Integrity & Orthogonal Primitives).**
  - *Express features as general capabilities, never special cases:* strip the feature name off the
    requirement and strengthen the underlying primitive so the behavior falls out cleanly (e.g.,
    z-ordered `opacity` draw batches rather than an `isEraserDimmed` renderer branch).
  - *Keep internal abstractions exercised today:* generalize internal code only as far as current
    callers actually use. Invest deeper upfront only where changing course later requires migrating
    stored state (persisted schemas, sync wire contracts, coordinate/color spaces).
  - *Surface grain conflicts early:* if a request fights the architecture or would force contortions
    across layers, raise the tradeoff and propose the cleaner primitive before writing code.
- **Limits are a ratchet, not a target.** Complexity 10, 60 lines per function, 4 params, 450 lines
  per file (500 for tests). When something won't fit, extract a cohesive domain module, `.svelte.ts`
  state controller, or Rust core primitive — never slice into getter/setter callback bags or
  `-b`/`-c` overflow files, and never skip a hook. The hooks only refuse what's new or worse, so old
  code never blocks a fix.
- **Types tell the truth.** Data from outside (files, sockets, IPC, JSON) starts as `unknown`
  and is checked. No `any`, no `!` outside tests, no casting away a real question. Non-test Rust
  denies `unwrap_used`, `expect_used`, `panic`, `indexing_slicing`, `string_slice`, and `unsafe_code`.
- **Delete rather than keep "just in case".** `pnpm knip` stays clean. The event logs keep the
  facts; anything derived can come back later.
- **Behaviour changes are deliberate.** Changing what the sidebar shows or does means updating
  its behavior record in the same commit (`pnpm test:behavior --update`), and saying so.
- **Done means seen working where it runs.** Check on photon (the Mac) or physical iPad before
  calling it done, but never drive the user's screen while they're using it without asking.
- **Formatting is Prettier's** (applied when committing) and `cargo fmt`'s for Rust, not anyone's taste.
- **Fast feedback stays fast.** Edit hook ~0.1s, commit hook under a second, `pnpm check` ~8s
  (pre-push). Anything slower is opt-in, never a hook.
- **`/tmp` on `neutron` is RAM+swap-backed `tmpfs` (7.8 GiB).** Never put Cargo builds, git
  worktrees, Chromium profiles, or large caches in `/tmp` — pass `TMPDIR=$HOME/.cache/tmp` (and
  use `scripts/disk-tmp.ts` in Node scripts) so only tiny artifacts (e.g. PNG screenshots) touch
  `/tmp`.

## The user's taste

Compact, text-first interfaces; proportional type, not monospace; vim-navigable everywhere.
Never the centered dot "·" in UI text: separate with layout, chips or commas. Lucide icons, never
unicode symbols. Plain words over jargon.

For the canvas UI: pure achromatic OKLCH grayscale (`C = 0`) for neutral chrome/grid, Concentric
Geometry Law (uniform container padding + derived outer radii), and UI Copy Provenance via
`copy/catalog.toml` (AI-authored copy must stay `status = "draft"` until the user explicitly
approves the wording — never self-approve, but when the user tells you copy is approved in chat or
an issue, flip it to `status = "approved"` via the confirmation hook).

## Commands

- `pnpm check`: types, lint, format, knip, size and tests, in parallel (Vitest packages use `--since-last-run` so unchanged suites finish in ~0.2s and previously failed tests always re-run; pass `pnpm check --all` or `pnpm test:all` to force a full test run, or `-- --no-since-last-run <file>` when targeting an unchanged test file).
- `just check-rust` / `just build-wasm` / `just check-pr` / `just verify-render-parity`: Rust fmt + panic-free clippy + tests,
  WASM build, full Canvas PR gate, and Tier 2 WebGPU-vs-Rust pixel parity check.
- `scripts/build-ipad.sh [sim|device]`: build and deploy the Swift/Metal iPad canvas app.
- `scripts/shot-ipad.sh [--scene default|empty|peers|selection|palette|review|editing|slug-math|media-lock|media-pdf] [--query <text>] [--appearance light|dark] [--dock bottom|top|left|right] [--skip-build] [--device <udid>] <out.png>`:
  capture deterministic before/after iPad screenshots on `photon` via strictly headless
  `xcrun simctl` (never `open -a Simulator`; boots with `--disabledJob` for the four
  audio/telephony/media LaunchDaemons so Mac system audio/AirPods on `photon` are never disrupted;
  always auto-shuts down on `EXIT` trap; disables live sync so shots never mutate the live board on
  `neutron`). Build once with `scripts/build-ipad.sh sim`, then pass `--skip-build` for fast
  multi-scene captures.
- `scripts/test-ipad.sh [--unit-only] [--ui-only] [--only <Target/Class/method>] [--skip-build] [--force-build] [--keep-sim] [--fresh-sim] [--device <udid>]`:
  sync and run `CanvasIPadTests` (FFI/Metal unit tests) and `CanvasIPadUITests` (XCUITest) on
  `photon` via strictly headless `xcrun simctl` (auto-skips unchanged Rust/`xcodegen` steps,
  supports repeatable `--only` test filters and `--keep-sim` warm-simulator reuse under
  `photon-ipad-lock.sh`, prints inline `.xcresult` failure diagnostics on non-zero exit, uses the
  same four `--disabledJob` audio/media flags, `-shot-offline`, and shuts down on `EXIT` unless
  `--keep-sim` passes). Run interactive remote-Mac (`photon`/`muon`) debug loops flat (top-level or
  1-hop) rather than behind deeply nested subagents that cannot prompt for `BypassSandbox`.
- `pnpm test:behavior`: the sidebar's ~600-step behavior record (~15s, ~19s when the renderer
  changed; `--against <ref>` for a live side-by-side).
- `pnpm -C apps/sidebar test:perf`: the sidebar's speed with a year (and more) of history, keydown
  to frame for every common key (~2 min; on photon set `CHROME` to the Chrome app's binary).
- `pnpm usage`: which sidebar features get used and which never do (reads photon over ssh, read
  only; run on purpose, never a hook).
- `pnpm format`; `scripts/redeploy-sidebar.sh` stages a desktop update into `out.next` on photon (non-disruptive — shows a **Restart to update** pill; only pass `--now` to force-restart when explicitly asked).
- `T3_SERVER_URL=<server> pnpm -C packages/agents dev`: Agents client dev server against a T3 server.
- On photon, `node scripts/cdp.ts <port> …` drives a renderer.

## Issues

Shared across all worktrees (`packages/issues`, `.git/issues/ops.jsonl`; `pnpm issue --help` for all verbs):

- **Orient & claim:** `pnpm issue ready [--app X]`, `show <id>` (includes local screenshot paths), and `claim <id>` before starting so parallel worktrees don't collide.
- **File discoveries & blockers:** log side bugs or follow-ups without derailing the current task via `pnpm issue add "<title>" [--app X] [--later] [--blocked-by ID] [--from ID]`, and wire prerequisites with `block <id> <blocker-id>`.
- **Finish into `verify` with visual proof:** make one clean commit per issue (never push unless asked), then run `pnpm issue verify <id> --commit HEAD --note - [--attach /tmp/before.png --caption "before" --attach /tmp/after.png --caption "after"] <<'EOF'` (multiple `--attach` and `--caption` flags pair in order; `--commit HEAD` records the commit SHA per verification round).
  - **Before/after screenshots are required for visual/UI issues** (`canvas`, `canvas-ipad`, `sidebar`, `agents`, `dev-review`, or any visible UI change): capture **`before` before editing** (unless the issue already has a user screenshot showing the before state) and **`after` before verifying**, cropped tightly enough that the fix is obvious at a glance (`pnpm shot canvas|agents [--coarse] [--dpr 2] [--selector ...] [--keys ...] [--click x,y] --out ...` for Web; `scripts/shot-ipad.sh [--scene ... | --batch scene:out.png]` for iPad).
  - For desktop `sidebar`/`agents`/`dev-review` fixes, run `bash scripts/redeploy-sidebar.sh` — never `--now` unless asked — to stage the update so the user's **Restart to update** pill appears; only `close` when the user explicitly asks.
- **Write scannable Markdown notes (never a one-line wall of text):** issue bodies and notes render as Markdown (`--note -`, `--body -`, and `note <id> -` read stdin; `--note-file` / `--body-file` read a file). Pipe multi-line verification notes via heredoc (`<<'EOF'`) with a 1-sentence outcome followed by 2–4 short bullets (what changed, how to verify, any caveats) — skip long file lists or raw test output dumps unless something failed.
- **Respect upstream warnings & copy guardrails:** if `show`/`ready` flags `WARN: upstream reopened`, inspect that blocker before building further on it; never record `copy` approvals or run `apply-copy` unless asked.
