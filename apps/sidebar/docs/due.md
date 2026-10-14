# Due: when something is due, and when to start it

Agreed with the user and the phone on 2026-10-13. Built in `src/shared/due.ts` (the fact, the
start day, what's asking, what no longer fits), held to `due.cases.json` (recorded by
`due.test.ts`, read by the phone's DueCases so the two can't drift). Canvas (canvas.md) is one
source of due dates; this makes due a thing anything can be, yours or Canvas's.

## The idea

A due date says when something has to be done; a lead time says how long before that you want to be
working on it. Together they give a **start day**: the due date less the lead time. Before its start
day something due stays quiet; from it, it asks to be planned, until it is, or it's done.

- **Yours:** anything (an entry, a thread) can be due, said by you: `:due fri`, or `:due fri 5d`
  with a lead time. Without one, three days.
- **Canvas's:** an item is due because Canvas says so (`canvas {…, due}`), but Canvas says nothing
  about when to start, so **setting a start is an action item**: it asks for one as soon as Canvas
  lists it, which is two weeks ahead (`LEAD_DAYS`), room enough for a lead time longer than three
  days. Left alone, it starts three days before it's due anyway.
- Your word over Canvas's: a due date you set on a Canvas item stands; a moved Canvas date moves
  nothing you said.

## The facts

- **`due {entry, day?, lead?}`**: yours: it's due that day, and (`lead`, in days) you want to start
  that long before. No day: when Canvas says, with that lead (`:lead 5d`, `L`: so a moved Canvas
  date moves the start). `day: null`: not due any more. The latest said stands whole.
- **`schedule {entry, opens}`** (`>`, as now): put off until a day, which for something due is its
  start day, whatever its lead time said. So `>` on a Canvas item is how you set its start ("I'll
  start Mon"), and `:due` with a lead time is the other way.
- Nothing else: the start day, whether it asks, and whether a plan still fits are worked out from
  these and stored nowhere.

## How it shows

- **Before its start day:** in C's finder, a *Due soon* group, soonest first, each with its due day
  ("due Thu") and where it is in your days; and a count on Today's choosing line ("1 due Thu").
- **A Canvas item with no start set:** from when Canvas lists it, in C's finder as *Needs a start*,
  and in the choosing line's count ("2 need a start"). `>` sets its start; `:due … 5d` its lead.
- **From its start day, until it's planned, done or set aside:** one line in today's Plan, "Assignment
  08, CS 452: due Thu, time to start". `c` plans it (taking a Canvas item up first, as now), `x` is
  done, `dd` is not today (it asks again tomorrow), `>` a later start.
- **Planned, but no longer fitting:** planned for a day after it's due, or put off past it, its due
  day shows in amber wherever it shows (Canvas's `pastDue`, for anything due).
- It leaves when it's done (here, or submitted on Canvas), finished, or not due any more.
- **The rule is one list,** `asking(m, today)`: each entry due and asking, with its due day, its
  start day and whether the date is Canvas's, a decline for today quieting it. The phone shows the
  same list in its drawer's Up today shelf ("Due Thu, time to start"; Today plans it, not today
  declines), not as plan rows: its plan holds only what you meant. `pastDue(m, entry, today)` is
  the amber, for either to tint a due day with.
- **Canvas items not taken up yet** aren't entries: the sidebar shows them (C's *Needs a start*,
  Coming up); the phone, which reads no Canvas facts yet, asks only of entries.

## Left for later

- A lead time learned from how early you've started things like it.
- How long something takes (`:left`), so the start day could follow from the work as well as the
  date.
