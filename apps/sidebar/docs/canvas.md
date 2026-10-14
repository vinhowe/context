# Canvas: someone else's word

Agreed with the user on 2026-10-13. Built in `src/shared/canvas.ts` (the facts and what's worked out
from them), `src/canvas/` (the sync), `src/renderer/src/lib/canvasview.ts` and `canvaskeys.ts`
(Coming up at Today), and one rule in the hub (`hub/src/protocol.ts`).

## The idea

The day is a record of your attention: seen by the computer where it can see, vouched for by you
where it can't, and your word over both (the-model.md). A due date on Canvas is none of these. It's
**someone else's claim about you**, so it informs your plan and never writes it:

- Nothing goes on a day's plan, is put off, or is said to be done because of Canvas.
- What Canvas says is recorded as Canvas's, in its own words. When to start, and whether a plan
  still fits, are worked out from those words and your own facts, and stored nowhere.
- It's general: any course, any item with a due date. Points, item types and how a course groups
  its work don't drive anything.

## The facts

- **`canvas {item, course, courseName, title, due, url, submitted, gone?}`**: what Canvas says of
  one of your items now. `item` is Canvas's kind and id (`assignment-1472697`); `due` is your own
  due time there (an extension shows); `submitted` is submitted, excused or ticked off in Canvas's
  planner; `gone` is that it's no longer there. Written only by the Canvas sync (actor `canvas`).
  A changed item is said again in full, so the log keeps its history ("was the 21st, now the 23rd").
- **`take {item, entry}`**: that entry is yours for that Canvas item (or `course-<id>`: that
  course's thread). Written by you, the first time you act on an item. The latest take stands; if
  its entry is deleted (undo, `D`), the item is untaken again.
- **`mute {course, on}`**: a course's items out of sight, or back. Yours, and undoable.

## What the sync can do

It runs beside the hub on neutron (`ops/canvas-sync.service`, `pnpm canvas`), once an hour.

- **On Canvas:** GET requests to your planner (`/api/v1/planner/items`), page by page, each next
  page checked to be the same address. Nothing else is ever sent. The token (in the repo's `.env`,
  gitignored) can do anything you can do on Canvas, students' tokens can't be limited, so the
  limit is in the code. It's never logged or written anywhere.
- **In the log:** only `canvas` facts, for what's new or changed (and what's gone from the days it
  read). It reads back only its own facts, to know what's new. It never creates entries or
  threads, plans or puts off anything, starts or ends a task, or notifies you.
- **Enforced by the hub:** `canvas` facts are refused from anyone but actor `canvas`, and anything
  else is refused from actor `canvas`. So a mistake in the sync can't touch anything of yours.
- Each fact's id is fixed by the item and how many times it's been said, so two syncs at once
  write each fact once (the hub keeps the first of an id). Stopping the sync leaves its facts as
  a record of what Canvas said; nothing depends on it running.

## Coming up

At Today, under Suggested: what's due in the next two weeks (`LEAD_DAYS`, the same for every
course), one line per course: its code, how many, and the next day something's due (and how many
then). `l` opens it onto its items, soonest first, each with `due Thu`.

- An item you haven't acted on has no entry: a row stands in for it, never stored. It's Canvas's,
  so editing it, a stance or a pin say what does work instead.
- `c`, `>`, `r`, `x`, and filing (`F` `f` `m`) take it up first, one undo: an entry of yours (its
  title, and a link to it on Canvas) in a thread for its course (made the first time), and the
  `take`. Then what you pressed acts on that entry as on any row. So the workflow is: glance at the
  line, `c` what's for today, `>` the bigger things to the day you'll start them (they come back in
  Suggested that day, like anything put off).
- `↵` on an item opens it on Canvas. `dd` on a course's line mutes the course.
- A taken item shows where it is in your days (`planned today`, `from Mon`). Your rows from Canvas
  say when they're due wherever they show, in amber once the plan no longer fits: planned for a
  day after it's due, or put off past it. Nothing of yours is changed when a due date moves.
- An item leaves when it's submitted, gone, or done here (`x` on any day, or finished).

## Left for later

- How long things take: you'd say (`:left`), and your record of similar items could suggest it.
- The phone shows no Coming up yet; it ignores these facts until it does.
