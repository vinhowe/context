# Agents (`@context/agents`)

A small, vim-first agent sessions client (backed by upstream T3 Code's client packages) designed to
fold into Context Sidebar (`apps/sidebar`) and run standalone for fast web iteration. Read
`README.md` here first. What follows are the ideas a change must not break.

- **Upstream is read-only.** `vendor/t3code` is upstream T3 Code as a submodule, pinned to a
  release tag. Never edit it; a change T3 needs goes upstream (or to a fork the submodule then
  points at). Bump it on purpose, in its own commit, to the release that matches the `t3` server
  people run, then fix what broke here.
- **The breakage lands in `lib/`.** Components reach client-runtime only through `lib/t3.ts` and
  `lib/machines.ts` (the protocol's types from `@t3tools/contracts` are fine anywhere), so an
  upstream rename breaks a few files, not the UI.
- **One `effect`.** T3's packages bring their own copy; `vite.config.ts` (`resolve.dedupe`) and
  `tsconfig.json` (`paths`) make everything run and type-check against note-agent's. Keep both, and
  move note-agent's `effect` forward before bumping to a T3 that needs a newer one.
- **Every word Agents says comes from the copy catalog.** UI copy lives in `copy/catalog.toml` under
  `agents.*` and reaches the screen through `copy()`/`variant()` (`lib/copy.ts`) and `<Text>`. A
  plain string on screen is data: a title, a path, a model name, an error from the server. New copy
  enters as `draft` and only the user approves it, words borrowed from T3 included.
- **One key table.** `keys/keymap.ts` drives the key handling, the `?` help (one catalog entry per
  action, `agents.keys.<action>`) and the tests. The keyboard rules in the README hold by
  construction; a change that needs an exception to one is a change to raise first.
- **Agent text is untrusted.** Markdown from an agent renders through `lib/markdown.ts` only: raw
  HTML stays text, links other than web, mail and relative ones stay text, then DOMPurify.
