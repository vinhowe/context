# The thread as an outline

Agreed with the user on 2026-10-14, as the direction; a read-only spike comes first, then editing.
To be agreed with the phone before anything shared is built.

## Why

A thread is a log: good for capture, bad for the shape of a plan, whose next step, open question and
decision are scattered through history. Notes (a thread's own text) held state, but as one weak blob
beside the log. Pins are attention, not organization. The user wants intention encoded and found very
easily, from "concepts of a plan" to concrete ones, with the power org mode had, and vim's speed.

Rejected: a blob of text with its own syntax as the source (org mode's way). Everything here points
at entries by id (crossing off, due, plans, comparisons, tasks, pins), several devices write, and an
entry can be in several threads; lines in a blob have none of that.

## The idea

**A thread's page is an editable outline whose blocks are entries.** One vim buffer; each block an
entry with its id (kept by the editor through every edit, as decorations are); saving turns what
changed into facts. You edit text; the log gets facts.

- **Enter** starts a new entry; **⇧Enter** a new line in the same one. Boundaries are the editor's
  structure, not syntax, so an entry's text stays plain markdown (a list inside one is just a list).
- **A long entry** folds to its first line ("+4 lines"); `za` or `l` opens it in place; `gw` still
  opens it in a writing window.
- **Indenting** (`>>`) files an entry under the one above, making that one a thread; outdenting
  (`<<`) unfiles it. Sub-things are threads inside threads, as they are now.
- **Order** is yours: a block stays where you put it.
- **Two parts: what's placed, and what's captured.** The placed blocks are the thread's stable
  notes, its shape: in your order, nested as you indented them. Entries filed into the thread but
  not placed (written there, or `#`-filed from elsewhere) are its capture: below a quiet line, in
  the order they came in, until you place one (move it above the line, or write it there), keep it
  as history, or cross it off. Capture becomes plan by placing a block, never by rewriting it.
  (Entries in no thread are Unsorted, the global inbox.)
- **Notes become the outline's first blocks**: one place for words, not two. The title stays the
  header.
- **History** isn't lost: Today's log is everything by time, and a toggle can show the thread so.

## Thin markers (plain markdown, drawn as chips when the cursor's off them)

- `[ ]` an item; `[x]` (or `x` in normal mode) crossed off: the `cross` fact. Crossed-off blocks fold
  under a quiet "N closed" at the bottom.
- `@oct20` due (`due`); `~2w` the lead; together, Time to start asks from the start day.
- `#name` files it into a thread, as now.
- `[[name]]` refers to a thread or entry without filing it in: followed with `gd` or ↵; a thread can
  show quietly what refers to it. (New.)

A line with none of these is a concept: words, until you give it a marker or a date.

## Facts

Everything existing: `create`, `edit`, `file`/`unfile` (indenting), `cross`, `due`, `delete`. New:

- **`order {thread, entries}`**: a thread's placed blocks, in order, as `arrange` is a day's plan.
  Written once per save that moves something, not per keystroke. Entries it doesn't name are the
  capture below the line, in time order (so new capture needs no fact).

## Views (computed, as now)

Time to start, C and the choosing line read due dates and plans as they do; later, Today zoomed out
to a week or a month over the same facts, with `[`/`]` stepping by the zoom.

## Hard parts

- Keeping each block's id through vim edits: `dd`/`p` moves, `J` joins (two ids: confirm), pastes,
  undo. Tested by replaying real editing sessions.
- Two devices editing the same block at once (rarer than with a blob, but possible).

## Build order

1. Read-only: a thread drawn as the outline (blocks, nesting, folds, markers as chips), on the user's
   PhD applications thread.
2. Editing: the block-tracking editor, saving as facts, with the replayed-session tests.
3. The markers writing due, lead and items; `[[name]]`.
4. Retiring what it replaces: notes as a separate field, editing one row in place.

## After

The global namespace (names `#` and `[[ ]]` resolve against): the user finds it a struggle.
