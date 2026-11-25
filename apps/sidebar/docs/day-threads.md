# Day threads, and panes that are all live

_Agreed with the user 2026-11-10 to 11-14; reviewed by the phone (its points A to D are in). Builds
on `intentions.md` (the buffers) and replaces Today's special view._

## What the user asked

- Panes "fully live": each its own header, cursor, scroll, folds and editing, drawn the same way;
  moving between them moves only the keyboard's frame.
- The week, the month and the day are each **their buffer thread**, opened like any thread: "I
  don't really want separate weird specialized headers … whatever this suggests about the design".
- A day's lines are **filed in the day's thread**, as the week's and month's are in theirs.
- Yesterday's open lines aren't offered: yesterday is the thread before.
- A day's rows are **plain rows**, as in any thread: no times, lengths, clashes or predictions.

## Done: the thing, and the day (the system the user chose, 2026-11-14)

Crossing off and a day's record are two different facts, and neither stands in for the other:

- **Crossing is the entry's own** (`cross {entry, on}`, as now): closed, everywhere it shows. It
  says something about the thing.
- **What happened on a day is the day's** (`mark {entry, day, outcome}`, as now): did it, that day.
  It says something about the day, so a past day shows what it held and how it went, not the
  thing's state since. One-off or ongoing never has to be decided: putting the blog thread on
  Tuesday and doing it marks Tuesday, and the blog goes on; a one-off done on Tuesday is done for
  due's purposes (done on any day), as now.

So in a day's thread, `x` marks the line done that day (done lines gather under "N done" at the
top, as crossed ones do in any thread); everywhere else `x` crosses, as now.

## The shape

- **The day is its own thread**, "Tuesday, November 10" (`buffer {span: "day"}`, made with the first
  thing written in it). The thread header is the only header (its title, its notes, `your order`).
- **Today is collapsed glance** (2026-11-18): the month's, the week's, the day's and the next two
  days' threads as folds, each heading saying how much is in it; the week and the day open on
  arriving (`q`). ↵ on a heading opens that thread on its own; `[` `]` move glance by a day.
- **A line is on a day by being filed in that day's thread.** Written there (`o` `O` `p`, the entry
  box), it's an entry filed in it. Anything else put on a day (`wd`: a thread's entry, a thread, a
  challenge, an aim) is filed there as itself, and stays where it was too. Off the day (`dd`):
  unfiled.
- **Its order is the thread's order** (`order`, `J` `K`).
- **The week and the month** are their threads, as built; `ww` `wm` `wd` move a row between the
  three (unfile, file).
- **The day's log** (`gL`) stays a view of its own.
- **Glance wide** (`gl`): the month's thread, the week's, today's, tomorrow's and the day after's, as
  live panes side by side, the window wide. A buffer thread not made yet shows its name and nothing
  in it; the first thing written makes it.

## Panes, all live

A pane is its own view, outline and rendered rows (with its own folds and selection), given to
its components by Svelte context; `view` and `outline` are the pane with the keyboard's, so keys
act there. The others are drawn the same way and stay as they were. Splits stack in the strip;
only glance wide (`gl`) widens the window. Built 2026-11-18.

## Facts (shared, for the phone)

- **New:** nothing. A day's line is `file {entry, thread}` into the day's buffer thread (made first
  with `create` and `buffer {thread, span: "day", of}`); done that day is `mark {entry, day,
outcome: "done"}` (the thread's day); its place is the thread's `order`; off the day, `unfile`.
- **The switch is a day both devices agree on** (`DAY_THREADS_FROM` in `src/shared/daythreads.ts`:
  phone, point D). From it, a day's lines are its thread's members; before it, a day's thread shows
  nothing of the old plan (its facts stay in the log). Lines committed to that day or later before
  the switch are filed once, by whichever device sees them first (`file` is idempotent).
- **Read by nothing on day lines from the switch on:** `commit` (without `habit`), `uncommit`,
  `arrange` and `todo`. **Habits are untouched** (phone, point A): `commit {habit: true}`,
  `uncommit`, `decline` and `mark` on a habit stand as they are, with a case saying so.
- **`decline` stays** for due's "not today" (asking skips a decline that day) and habits; what goes
  is only its use as letting go of yesterday's line.
- **`mark` stays** for a day's lines (done that day) and habits.
- **A challenge on a day:** filed in the day's thread; its reminder is the evening of the earliest
  day from today on whose thread holds it and hasn't marked it done (putting on moves it earlier,
  taking off and answering move it to the next such day, or null with none). Its answer is `report {entry, day}`, the day being the latest day
  thread on or before today that holds it and hasn't marked it done (yesterday's, when last night's
  ask is answered this morning); answered, it's marked done that day.
- **Due** (`due.ts`): planned is filed in a day thread for today or later and not marked done there;
  past due is filed in a later day's thread than it's due, or put off past it; done is marked done
  on any day, finished, or crossed.
- **The week's aims** count the lines filed under them that are in the week's day threads; done is
  marked done in that day.
- **`yesterday.ts` goes**, with its cases (and the phone's YesterdayCases).

## What goes, on the Mac

Today's special view: `view.part` and the parts, its headings and marks (`todaymarks.ts`, the notes
and empty marks, the add-line placement among sections), the Header's day title, progress and
budget, `dayParts`/`topSections`/`rowPlansOf`, the Plan in time (`dayplan.ts`, clashes, limits
filling with focus, `:with`, `happened.ts`), `:commit`'s lengths and aims, `C` and to-dos,
From yesterday, the SETTLE rules, and the pane sketches (`PanePreview.svelte`, `panepreview.ts`).
`:today` stays as "put this on today" by name, without lengths or times.

## Open

- **Letting a line go** ("didn't, and that's fine") as a record of the day, beside done: `dd` only
  takes it off now. A `mark` with `skipped` could say it, if the user wants it said.
- **To-dos anywhere** (the user: "we can make any entry anywhere todoable if we like"): a circle on
  any entry, later, if wanted. Not needed by anything here.

## On the phone

Its Day reads the day's thread (members, in its order, marked done that day or not) and writes
`file`, `order`, `unfile` and `mark`. Picking (aims, challenges, due) files into today's thread;
capture with #today files too. Its "Taken off" shelf derives from today's `unfile`. Habits and their
closing are untouched.

## Built (2026-11-14)

The shared rules (796e5e8) and the Mac's Today on them: the day's, week's and month's threads
opened as threads, `x` and `dd` in a day's thread, `c` and `:today` and `#today` filing there, an
older build's commits filed (`lib/filecommits.ts`, gone 2026-11-24 once every device had), the threads view's attention counting a
thread put in a day's thread (`held.ts`, threads.cases.json), and the challenge reminder on the
earliest open day (the phone's follow-up). Panes all live followed, then collapsed glance as the
top and glance wide (2026-11-18).

## Build order

1. Shared rules in `src/shared/daythreads.ts` (and `due.ts`, `weeks.ts`), with
   `daythreads.cases.json`, drafted by the Mac, reviewed by the phone before they're committed.
2. The Mac's Today as the day's thread, and the phone's Day on it, both before `DAY_THREADS_FROM`.
3. The Mac's panes all live.
