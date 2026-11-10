# Due: when something is due, and when to start it

Agreed with the user and the phone on 2026-10-13. Built in `src/shared/due.ts` (the fact, the
start day, what's asking, what no longer fits), held to `due.cases.json` (recorded by
`due.test.ts`, read by the phone's DueCases so the two can't drift). Canvas was a second source of
due dates until 2026-11-10, when the integration went (the user: "drop the canvas integration
entirely"); its facts stay in the log, read by nothing.

## The idea

A due date says when something has to be done; a lead time says how long before that you want to be
working on it. Together they give a **start day**: the due date less the lead time. Before its start
day something due stays quiet; from it, it asks to be planned, until it is, or it's done.

- Anything (an entry, a thread) can be due, said by you: `:due fri`, or `:due fri 5d` with a lead
  time. Without one, three days.

## The facts

- **`due {entry, day?, lead?}`**: it's due that day, and (`lead`, in days) you want to start that
  long before. `day: null`: not due any more. (No day, only a lead, was said of Canvas items: not
  due now.) The latest said stands whole.
- **`schedule {entry, opens}`** (`>`, as now): put off until a day, which for something due is its
  start day, whatever its lead time said.
- Nothing else: the start day, whether it asks, and whether a plan still fits are worked out from
  these and stored nowhere.

## How it shows

- **Before its start day:** what's due soon is what a name written onto the day reaches first
  (`plannable.ts`).
- **From its start day:** Today is the day's own thread (2026-11-10), so nothing asks there; the
  phone shows `asking` in its drawer's Up today shelf ("Due Thu, time to start").
- **Planned, but no longer fitting:** planned for a day after it's due, or put off past it
  (`pastDue`).
- It leaves when it's done, finished, or not due any more.
- **The rule is one list,** `asking(m, today)`: each entry due and asking, with its due day and its
  start day, a decline for today quieting it. `pastDue(m, entry, today)` is the amber, for either
  device to tint a due day with.

## Left for later

- A lead time learned from how early you've started things like it.
- How long something takes (`:left`), so the start day could follow from the work as well as the
  date.
