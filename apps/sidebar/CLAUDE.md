# The threads sidebar

Read `DESIGN.md` here first. What follows are the ideas a change must not break.

- **Few concepts, many facts.** Everything is an entry; threads emerge from use. New behaviour
  usually means a new event type (present tense, a fact, never an interpretation) and a
  projection, not a new concept. Never reuse an event type for a new meaning.
- **No hidden state.** If something changes behaviour, it can be read somewhere: in the log, a
  thread's history, the header, the mode line.
- **Every device sees the same thing.** Events apply in one agreed order, the hub's (the order
  it received them; a device's own not yet confirmed after them: docs/livestore.md). `at` says
  when a fact happened, for everything that reads time. Focus is the person's, not the device's.
- **Undo appends.** Nothing is rewritten; undo is the inverse facts. Navigation isn't undone.
- **The screen is the user's.** The sidebar is part of it, not a window to manage; the keyboard
  goes back where it came from. Vim keys everywhere, and the README's key list stays true.
- **One contract between processes** (`src/shared/ipc.ts`). Nothing reactive crosses it: send
  plain values (`$state.snapshot`), never a Svelte proxy.
- **Two machines.** Built on neutron, run on photon (macOS, case-insensitive file names: never
  two files that differ only by case). Test against `SIDEBAR_DATA=/tmp/sidebar-test` (in photon's
  `~/.note-sidebar.env`) and put the real data back afterwards.
- **After changing the renderer,** run `pnpm test:behavior`; if the change is intended, record it
  with `--update` in the same commit.
