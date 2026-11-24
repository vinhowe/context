# Intentions: one thing at every scale

_Agreed with the user on 2026-11-04, and reviewed by the phone the same day (its refinements are
in). Replaces `plans.md` (2026-10-16, never built) and the cards of Cohering. Nothing shared is
built or removed until the shared rules below are written into `src/shared/` with the phone._

## Why

The planning doesn't work. In the log, the day plan was used for six days (Oct 11 to 16: 50
commitments, 39 with a length, 13 marked done), then only app breaks on the phone until Oct 24, and
nothing since. What's used every day is switching tasks (about 700 times since) and, until now,
the cards. Without a plan the user kept it in their head, and regretted where time went: drifting,
and sometimes the wrong things.

What made it inflexible:

- **One name through every scale.** A thread was the pursuit, the day's plan and the task. But
  what you'd do today doesn't have the name of what you'd call it abstractly: the week says "the
  blog", the day says "email Sam about the framing".
- **Heavy units.** A whole thread, for a day, with a length.
- **A morning ritual,** with carry-over to settle: miss one morning and it never came back.

The cards, as cards, weren't useful. What was: a card as a challenge, "do this, and I predict
you'll feel this", and then, crucially, saying how it went against the prediction, because past
you's testimonials are what persuade.

And the worry: building a lot of tiny systems instead of finding the one principle.

## The principle

The first one, from the brief: **you're several people over time, and the system is a channel
between them.** An intention is a message from you now to a later you. The system carries it to
the right moment and brings back the answer.

So these are one thing, an **intention**: words, a span it's for (a day, a week, or none), what
it's for (optional), a prediction (optional), and answers.

|                      | What it says                        | When it comes back | The answer                            |
| -------------------- | ----------------------------------- | ------------------ | ------------------------------------- |
| A day line           | do this                             | that day           | done, or how it went                  |
| A week aim           | this matters, about 8h              | all week           | how the week went                     |
| A challenge          | do this; I predict you'll feel this | the day you try it | what you felt, against the prediction |
| A thread's next step | when I'm back here, do this         | when you're back   | done                                  |

**The test against tiny systems:** a new feature is a new view of intentions, or a new optional
part of one, never a new kind of thing. Something that can't be said that way is a reason to stop
and rethink, not to add a system.

## The shape

- **Day lines are free text.** Typed and ↵: "rough out the blog intro". No thread, no length, no
  time unless you say one. Crossed off, dropped, moved to another day. A line is what that day is
  about, so it ends with its day: one not done isn't on the next by itself, nothing piles over
  (the user, 2026-11-05: "we can borrow yesterday's aims etc but they shouldn't pile over").
  Yesterday's open lines are offered, folded under _From yesterday_, to borrow, finish or let go;
  ignored, they aren't offered the day after.
- **Week aims, in your abstract words**: "blog", "cs452 project", "phone off after 10": what's in
  the week's buffer. Set whenever it occurs to you. An aim doesn't carry into the next week by
  itself: on Sunday evening the phone asks, and last week's aims are kept or passed.
- **What a line is for is where it's filed.** A line filed under an aim (or under a thread) serves
  it. Written while you're in a thread, or pulled from one, it's filed there already; otherwise
  it can be filed with a key, or not at all.
- **Threads keep their own planning.** A thread's notes are its long-form plan; an entry in it
  can be put on today as a line. How a project's next steps reach the day is put off (the user,
  2026-11-05): notes aren't entries, so a step written there can't go on a day yet.
- **A challenge is an intention with a prediction,** kept apart from the "do this" so the two sit
  side by side. Put on a day, it asks that evening how it went (the reminder Cohering sets now),
  and the answer is kept with the day: words, and optionally whether it matched (yes, partly,
  no). Put on a day again, its earlier answers come with it, newest first, each against the
  prediction that stood when it was written: "you predicted: calmer, more present"; "yes 3, no 1".
- **The phone picks, the laptop writes.** Writing lines on the phone is a pain, so its morning is
  choosing among lines that exist and aren't on the day yet: the week's aims, challenges, threads'
  next steps. A compact list by where they come from, a tap keeps one; passing writes nothing (it's
  offered again tomorrow). It opens from the Day, never as a morning prompt. Yesterday's open lines
  head the list ("not done yesterday"); a tap borrows one. An aim can go on the day as a placeholder
  ("blog") that becomes lines at the laptop. Tomorrow's lines can be written the evening before.
  Dictation: a mic on the add line, and a capture can say "on today". Sunday is the same list at
  the week's scale.
- **The day, the week and the month, as buffers** (the user, 2026-11-08: "I need, basically,
  buffers … a week buffer and a month buffer and a day buffer. These shouldn't have anything by
  default. It should be super easy to move things between them … basically free text. I don't
  want to impose any constraint on these really. We can figure out how to build on this as I
  analyze my usage patterns"; then "both … a free text part and a queue"). Three parts of a
  day, _This month_, _This week_ and the Plan, one at a time at Today (the user, 2026-11-10: the
  three stacked there were "limp"; Today is the day's own thread). Each is a thread for its period, made the first
  time anything's written in it: its notes are the free text, what's filed in it the queue, in
  your order. The day's queue is the Plan. A line is free text: the words as written, nothing read
  out of it. A row moves between them with one key (`wd` `ww` `wm`): off where it was, on where it
  goes. How they're used decides what's built on them next.
- **Nothing to fight drift.** Sufficient intention is the tool (the user): lines quick to write,
  each showing what it's for, the week's aims in view without nagging.

## Facts

- A day line: an entry, and `commit {entry, day}` as now (no limit needed). Done is `mark`; dropped
  is `uncommit`. Plain until made a to-do (2026-11-08): **new** `todo {entry, on}`; only a to-do
  is ticked and counted (`shared/todos.ts`).
- A week aim: an entry filed in the week's buffer (below). Until 2026-11-08 it was `intend {entry,
week, minutes?, off?}`, which is in the log and read by nothing now (phone build 190 and the Mac
  both file aims in the buffer; lengths went with it).
- A buffer (2026-11-08): **new** `buffer {thread, span, of}`, that thread is the day's
  ("2026-11-08"), the week's (its Sunday) or the month's ("2026-11") buffer, written with its
  thread's `create` the first time anything's written in it; the latest per span and `of` stands,
  null: none. Its notes are the thread's; its queue what's `file`d in it, in its `order`; the
  day's queue is its `commit`s (`shared/buffers.ts`). Named the same on every device: "Sunday,
  November 8, 2026", "Week of November 8, 2026", "November 2026". In no list of threads.
- Moving a line between the day, the week and the month: one batch, off where it was (`uncommit`,
  or `unfile` from the buffer; on a line offered from
  yesterday, `decline`) and on where it goes (`commit`, or `file` into the buffer, made if need be)
  (`shared/spans.ts`). A thread's entry is only put on, and stays in its thread.
- What it's for: filing, as now (no new fact).
- A prediction: **new** `predict {entry, words}`, the latest standing; empty: none.
- An answer: `report {entry, day, words, matched?: "yes" | "partly" | "no"}` (`matched` is new and
  optional), and when to be asked, `remind {entry, at}`, both as built for the cards
  (`shared/report.ts`), which work on any entry. An answer is read against the `predict` that stood
  when it was written (log order).
- A challenge on a day: one batch, `commit` and a `remind` for tonight (8pm, or in an hour if
  that's nearer) unless one still to come stands (one gone by lapsed with its day, so yesterday's
  challenge, put on today, asks tonight); off the day, `uncommit` and `remind` null (the rule cohering
  has now, moved onto commit).

## Shared rules (written with the phone before either side builds)

- **Nothing carries over; yesterday is offered** (`shared/yesterday.ts`, held to
  `yesterday.cases.json`; it replaced a 7-day carry-over on 2026-11-05). A line is on day X only if
  it's committed to X. Day X offers what's committed to X−1 and still open: no outcome on X−1,
  nothing chosen for it on X (a commit borrows it, a decline lets it go), not put off past X−1,
  not crossed off, resolved or deleted, and never time for an app or a habit. Borrowing is a
  `commit` to X; finishing it there is that and `mark` done on X; letting it go is `decline` on X.
  Ignored, it's offered on X only. Derived, never written.
- **The week asks, with no fact:** from 6pm Sunday (for the week that began that morning: the
  user) until the first aim is filed in that week's buffer from any device, or 4am Monday, whichever is
  first (passing writes nothing, so it can't ask forever). Only the phone pings, as it's where you
  pick: a local notification each Sunday at 6pm, cancelled when an aim for the week syncs in; it
  opens the week's keep or pass, and its text action writes a new aim (an entry filed in the
  week's buffer, made first if need be). The
  Mac shows the bell in its band and never pings. Another time, or none, is a setting for later.
- **A challenge on a day,** as above. The phone owns the day rules and writes these into
  `src/shared/` with the desktop.
- `cohere` stays in the log as a record and is no longer written.

## What goes

Once what replaces it works, the interface and code for (the old ritual saw no use at all: the
user, 2026-11-05):

- the cards: the band, the table window (`:deal`), and the phone's deal;
- the morning ritual as it is: choosing threads for the day (the phone's, and the choosing line and
  finder here);
- settling what carried over (the old _From yesterday_: it's back, as an offer with nothing to
  settle), and the phone's end-of-day review (its bar, its
  notification and its screen: the user, 2026-11-04);
- lengths by default (a line can still say one).

The phone's time blocking went too (the user, 2026-11-05; phone build 187): its Day is a plain
list, ticked, reordered, swiped off or borrowed into, with no timing, Live Activity or breaks. An
app is unlocked from a sheet that writes nothing to the log. The phone commits a line only when it
isn't chosen for the day already, and never writes times, lengths, parts or tasks, so what the Mac
said about a line stands. Tasks, switching and habits are untouched.

## Open

- **Is a prediction expressive enough?** The user will note the things it can't say.

## Decided against

- **Time against aims** ("blog: 1h of 8h this week" from task time): no time tracking here; it's
  intention alignment, not accounting (the user, 2026-11-05).

## Build order

1. Day lines on Today: the add line, filing, unfinished lines staying on without settling.
2. Challenges: `predict`, the coherence thread's entries split into a challenge and its
   prediction (with the user), answers beside them; the cards removed here and on the phone.
3. Week aims: a week view, lines filed under aims, the Sunday reminder (aims in `intend` at
   first, in the week's buffer from 2026-11-08).
4. The phone's picking.
5. Removing the old ritual: the choosing line, _From yesterday_'s settling, lengths by default.

Since 2026-11-14 a day is its own thread, and its lines are filed in it (docs/day-threads.md),
which replaces the day facts below for days from 2026-11-17.

Built: 1 to 3 (2026-11-05), and of 5 the choosing line, C's finder and the settling. The month,
free-text add lines and moving between the three (2026-11-08), then the three as buffers, with
notes and an orderable queue (the same day).
