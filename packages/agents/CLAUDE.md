# Agents (`@context/agents`)

Read [README.md](README.md) first for architecture and keyboard rules. Non-negotiable invariants for changes here:

- **Upstream `vendor/t3code` is read-only.** Never edit it; bump the submodule tag in its own commit to match the `t3` server release, then reconcile `lib/t3.ts` and `lib/machines.ts`.
- **One `effect`:** Keep `resolve.dedupe` (`vite.config.ts`) and `paths` (`tsconfig.json`) aligned to note-agent's `effect` version before bumping T3.
- **Copy catalog:** UI copy lives under `agents.*` in `copy/catalog.toml` via `copy()`/`variant()` and `<Text>` (plain strings on screen are data, not UI copy).
- **One key table & no focus-trapping controls:** `keys/keymap.ts` drives key handling, `?` help, and tests; UI primitives come from `@context/ui` (`packages/ui/src`) and stay restricted to non-focus-trapping controls (`Badge`, `Button`, `Kbd`).
- **Agent markdown is untrusted:** Render only through `lib/markdown.ts` (raw HTML and unsafe schemes stripped, then DOMPurify).
