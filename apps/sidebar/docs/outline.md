# A thread's notes as its plan

Agreed with the user on 2026-10-14. Replaces the first version of this doc (an outline whose every
line was an entry): the user worried, rightly, that editing structure as free text would delete
state it couldn't see, make new entries in place of old ones, and muddle an entry filed in several
threads. To be agreed with the phone before anything shared is built.

## Why

A thread is a log: good for capture, bad for the shape of a plan, whose next step, open question and
decision are scattered through history. The user wants intention encoded and found very easily, from
"concepts of a plan" to concrete ones, with org mode's power at vim's speed, and nothing lost by
accident.

## The idea: free text where nothing can be lost, entries where state lives

- **The notes are the thread's plan**: a real document at the top of the thread, foregrounded, with
  the full editor (live markdown, vim) and the pop-out (`gw`). Plain text: prose, lists, `- [ ]`,
  headings, dates, questions. Text holds no hidden state, so it can be edited as freely as you like.
- **Entries stay entries**, changed by explicit keys, as now (`x`, `f`, `m`, `dd` with undo). That's
  where state lives (ids, other threads, plans, due, pins, comparisons), so it's never touched by
  accident.
- **They meet in links.** A link in the notes points at an entry by its id and shows its name and
  state, live: `[sketch the sim](entry:01M4…)` in the text (plain markdown with a private address,
  readable anywhere), drawn as the entry's current title with its state ("planned Thu", due, crossed
  off). Renaming the entry renames every link; two entries of the same name stay two.

## Placed and captured

**An entry filed in a thread is placed when the thread's notes link it, and captured otherwise.**

- The page: the notes (the plan, with its placed entries where the links are), then a quiet line,
  then what's captured: filed in, not linked, in the order it came. Each entry shows once.
- The notes decide order and structure: where a link sits in the prose is where it is in the plan.
  No order fact.
- Deleting a link's line takes the entry out of the plan, back into capture: still filed, never
  lost; `u` puts the line back.
- An entry filed in two threads can be placed in either's notes, or both: each thread's plan is its
  own.
- A link to an entry not filed here is a reference, not a placement: it shows its thread, and stays
  where it lives. Filing is still an explicit act (`f`, `#`).

## Getting entries into the plan

- **`[[`** in the notes: a picker, found by name (with the parent thread and date where names
  repeat), inserting the link by id.
- **A key on a captured entry**: links it at the end of the notes (or at the notes' cursor, if just
  there); then it moves as text.
- **Lazy promotion**: a line stays text until it's asked to do what only an entry can: planned (`c`),
  given a date (`:due`), started (`r`), pinned (`P`), filed (`f`, `#`), opened as a thread (↵). The
  first time, it becomes an entry filed in this thread, and the line becomes a link to it, where it
  was. Nothing is ever asked while writing; using a line as an entry is what makes it one.

What a line has that an entry doesn't: its place in the prose and the reasoning around it, and no
cost. What an entry has that a line doesn't: an id others point at, more than one thread, a day's
plan, a due date, running and time, being a thread, showing up elsewhere (Today, C, the phone,
search), its own history and sync, stance, pins, pictures, ranking.

## Names find; ids identify

Names are for finding, never identity. Stored references are ids already; three places still take a
typed name straight to an entry (the pedal box naming a task, `:today` with an exact name, Claude's
`#name`): where a name matches more than one, they should offer the choices rather than take one.
(With the global namespace, after.)

## Facts

None new for the notes: a thread's notes are its text (`edit`), links included. Promotion writes the
usual `create` and `file` (and what was asked: `commit`, `due`, …) and an `edit` of the notes.

## Build order

1. The notes foregrounded at the top of a thread: the full editor, the pop-out; captured entries
   below a quiet line (the `:outline` spike becomes this).
2. Links by id: `[[` picker, the live link widget, placed vs captured.
3. Lazy promotion from a line: in the notes' editor, where vim has the letter keys, the commands about
   an entry (`:commit`, `:due`, `:pin`, …) on the cursor's line. Built 2026-10-14.
4. Names that match more than one offering the choices.
