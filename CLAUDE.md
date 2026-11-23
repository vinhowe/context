# note-agent

Two systems share this repo: the note agent (`server/`, `apps/overlay/`, see `DESIGN.md`) and
the threads system (`apps/sidebar/`, `hub/`, see `apps/sidebar/DESIGN.md`). Read the design doc
for whatever you touch before changing it.

## How we work

- **Leave it better than you found it, in small honest steps.** One topic per commit. Commit a
  baseline before a big refactor, so the refactor's diff can be read on its own. Commit only
  when asked.
- **Limits are a ratchet, not a target.** Complexity 10, 60 lines per function, 300 per file.
  When something won't fit, split it by responsibility; never raise a limit, never skip a hook.
  The hooks only refuse what's new or worse, so old code never blocks a fix.
- **Types tell the truth.** Data from outside (files, sockets, IPC, JSON) starts as `unknown`
  and is checked. No `any`, no `!` outside tests, no casting away a real question.
- **Delete rather than keep "just in case".** `pnpm knip` stays clean. The event logs keep the
  facts; anything derived can come back later.
- **Behaviour changes are deliberate.** Changing what the sidebar shows or does means updating
  its behavior record in the same commit (`pnpm test:behavior --update`), and saying so.
- **Done means seen working where it runs.** Check on photon (the Mac) before calling it done,
  but never drive the user's screen while they're using it without asking.
- **Formatting is Prettier's** (applied when committing), not anyone's taste.
- **Fast feedback stays fast.** Edit hook ~0.1s, commit hook under a second, `pnpm check` ~8s
  (pre-push). Anything slower is opt-in, never a hook.

## The user's taste

Compact, text-first interfaces; proportional type, not monospace; vim-navigable everywhere.
Never the centered dot "·" in UI text: separate with layout, chips or commas. Lucide icons, never
unicode symbols. Plain words over jargon.

## Commands

- `pnpm check`: types, lint, format, knip, size and tests, in parallel.
- `pnpm test:behavior`: the sidebar's ~600-step behavior record (~15s, ~19s when the renderer
  changed; `--against <ref>` for a
  live side-by-side).
- `pnpm -C apps/sidebar test:perf`: the sidebar's speed with a year (and more) of history, keydown
  to frame for every common key (~2 min; on photon set `CHROME` to the Chrome app's binary).
- `pnpm usage`: which sidebar features get used and which never do (reads photon over ssh, read
  only; run on purpose, never a hook).
- `pnpm format`; `scripts/redeploy-sidebar.sh` and `scripts/redeploy.sh` deploy to photon.
- On photon, `node --experimental-strip-types scripts/cdp.ts <port> …` drives a renderer.
