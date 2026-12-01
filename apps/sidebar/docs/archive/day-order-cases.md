# The day's order and times: expected behavior

_Proposed 2026-10-05, revised 2026-10-07 (what's left flows from now, so nothing without a time can
be missed, T1 to T5; a row that can't start before a pin goes after it rather than losing its time,
O4; today stops at midnight, T6), and agreed; amended 2026-10-11 by `working-on-the-plan.md` (W1
to W9: rows started and stopped, several at once, what's left of each, and the day as a budget, in
place of a flexible row's amber), whose cases are recorded here too. The phone lays its day out by these rules (day-proto:
`Day.times`, `Day.layout`), and so does the sidebar's Plan (`src/shared/daytime.ts`, its rows from
the log in `src/shared/dayrows.ts`). The cases are recorded from the phone's rules into
`src/shared/daytime.cases.json` (day-proto: `DayTimeCases`), and both are held to them: change a
rule in one and a test fails until the other agrees._

Cases marked **Call** are judgment calls: the expected result is my pick, and the alternative is
written next to it.

## The rules the cases follow

**Order**

- **O1.** The day is one list. A row with a time is _pinned_: it sits at that time. Every other
  row starts when the row above it ends, or now, if that's later (T1). After a pin, that's when the
  pin ends, or when what ran into it does, if that's later.
- **O2.** A window ("afternoon", "after 14:00") never moves a row; the row just won't start before
  the window opens. A window's end is no longer a check (W5).
- **O3.** Nothing on screen is ever timed before a row above it: what's done shows in the order you
  did it, then what's left. Pinned rows always appear in time order, whatever the list says.
- **O4.** A row that can't start before the next pin below it (the rows above it run too long, or
  its window opens too late) goes after that pin, still in its order among the rest. One that starts
  before the pin and runs into it stays put, in amber (M3); one that takes no time fits at the pin's
  own start. Nothing is ever without a time.

**Time**

- **T1.** Behind now is what you did; ahead of now is what's left. The clock never moves what's
  done or a pinned time, but what's left flows from now: it moves on as the clock does, in
  five-minute steps, and never while you're dragging something. What's been started is where you
  are (W6): it runs from when it was started to when it would end (W7), and what's left flows after
  it; each row as long as what's left of it (W1).
- **T2.** Ticking the row under way puts it behind now: it ran until you ticked it, for its length
  before that, or from when it came up (when what was done before it ended), if that's later; a
  pinned row from its time. Ticking a row ahead of its time says it's done, not when: it took none
  of the day's time, and is a mark at the moment you ticked it. A pin ticked after its time passed
  keeps its own time. What's left flows from then.
- **T3.** Nothing starts before the day does (when morning starts; move it with morning's knob) or
  before now. A row dropped above now lands at the front of what's left.
- **T4.** Only a time can be missed. A pinned row whose time passes without a tick is muted, not
  done, at its time, and shows no clashes. Anything else that's left just keeps flowing: running
  behind shows in the budget (W4, W5: more planned than the day has left, or than there's time for
  before a time), never as something missed.
- **T5.** A pin under way is where you are: what's left waits for it to end, even what's above it
  in the list.
- **T6.** The day's end (where evening ends; move it with its own knob) is only a check: past it is
  amber (M3). Midnight is where today stops. A row that can't start before midnight has no time
  today: it shows under midnight, "doesn't fit today", in amber, still in its order, until something
  makes room for it. One that starts before midnight keeps its time, even running past it. (Since
  W5, "doesn't fit today" is the budget's to say, not the row's.)

**Changes**

- **M1.** What you just did wins. A move that breaks the moved row's own time or window clears
  it, and the message says so ("No longer afternoon, u to undo"). One undo puts it all back.
- **M2.** A move moves only what you moved.
- **M3.** Everything else a change causes is shown in amber, never fixed: a row with a time running
  into another, or past the day's end; and for flexible rows, the budget's totals (W5), never the
  row's own.

Where the cases below say a flexible row runs into something, in amber, since W5 the budget says
so instead: the total before that time, or the day's.

## The base day

Nothing ticked unless a case says so. The day starts at 7:00 (morning's start). Cases happen at
8:30 unless they say otherwise.

| Row      | Shape                          | Planned        |
| -------- | ------------------------------ | -------------- |
| Shower   | 15m                            | 8:30 to 8:45   |
| Gym      | at 9:00, 1h                    | 9:00 to 10:00  |
| Email    | no length                      | 10:00          |
| Blog     | 2h                             | 10:00 to 12:00 |
| Lunch    | at 12:00, 45m                  | 12:00 to 12:45 |
| Job apps | afternoon (12:00 to 17:00), 1h | 12:45 to 13:45 |

## A. Reading the day

- **A1. The base day reads as the table.** Shower is the first of what's left, so it starts now,
  8:30 to 8:45 (T1). Gym waits for 9:00, leaving 8:45 to 9:00 free. Email takes no time, so Blog
  starts at 10:00 too.
- **A2. A window waits but doesn't move.** Job apps follows Lunch, at 12:45. If Blog were 1h and
  there were no Lunch, Job apps would wait for 12:00, leaving 11:00 to 12:00 free.
- **A3. Running behind is amber, not missed.** At 8:50, nothing ticked: Shower is 8:50 to 9:05,
  into Gym by 5m, in amber (T4). Nothing is muted.

## B. Adding

- **B1. No time:** Call mom goes to the end of the list and starts at 13:45.
- **B2. A pinned time inside a flowing row.** Add Call Sam at 11:00, 30m. It goes right after the
  last row that starts before 11:00, which is Blog. Blog (10:00 to 12:00) runs into Call Sam by 1h,
  in amber; Lunch and Job apps don't change. **Call:** put it before Blog instead; Blog would then
  run 11:30 to 13:30, into Lunch by 1h30.
- **B3. A window that fits at the end.** Accept Groceries, suggested "after 17:00": it goes to the
  end and waits for 17:00.
- **B4. A window that doesn't fit at the end.** Accept Read, suggested "morning, 30m": it goes to
  the end, would start at 13:45, and shows amber, past the morning; you drag it where it goes.
  **Call:** it goes into the first free gap in its window that fits it, by itself (none here: the
  morning's only gap, 8:45 to 9:00, is too short).

## C. Moving

- **C1.** Move Email above Gym: Email at 8:45, after Shower. Blog still starts at 10:00, after
  Gym.
- **C2. An afternoon item into the morning.** Move Job apps above Gym: no longer afternoon (the
  message says so). It runs 8:45 to 9:45, into Gym by 45m, in amber. Gym stays at 9:00.
- **C3. A move that keeps its window.** Move Job apps between Blog and Lunch: Blog ends at 12:00,
  just as Lunch starts, so Job apps can't start before Lunch and comes after it (O4): 12:45 to
  13:45, still afternoon. Nothing is cleared, and nothing is amber.
- **C4. A pinned row moved in the list.** Move Lunch above Gym: no longer at 12:00. It runs 8:45
  to 9:30, into Gym by 30m, in amber. Job apps now follows Blog: 12:00 to 13:00.
- **C5. A pinned row given a new time.** On the phone, drag Lunch to 13:00: pinned at 13:00. It
  moves alone, so Job apps now follows Blog, 12:00 to 13:00, and Lunch is 13:00 to 13:45.
- **C6. Moving a pin doesn't bring the rows below it.** Change Gym to 17:00: Gym goes alone.
  Email starts at 8:45, Blog 8:45 to 10:45, Lunch and Job apps as before, Gym 17:00 to 18:00.
  **Call:** the rows below Gym come with it (Email and Blog would go to 18:00).
- **C7. The same rule, where it hurts.** The list is Gym at 9:00, then Shower 15m. Change Gym to
  17:00: Shower stays, at 8:30, before the gym. To move both, select both and move them together.
  **Call:** Shower comes along, at 18:00.
- **C8. A move past a deadline.** Job apps is "by 15:00" (not afternoon), above Dentist at 16:00.
  Move Job apps below Dentist: no longer by 15:00, and the message says so. **Call:** keep the
  deadline and show amber instead, since "by" is often a real one (picking up the kids).
- **C9. Undo.** After C2, one undo puts Job apps back after Lunch, afternoon again.

## D. Lengths, removing, and the day's end

- **D1.** Make Blog 3h: it runs into Lunch by 1h, in amber. Lunch stays at 12:00; Job apps waits
  for Blog to end (O1): 13:00 to 14:00.
- **D2.** Take Gym off the plan: Email starts at 8:45, Blog 8:45 to 10:45. Lunch stays at 12:00.
- **D3.** Clear Gym's time: Gym stays in its place and flows, 8:45 to 9:45. Email 9:45, Blog 9:45
  to 11:45.
- **D4.** With the day ending at 18:00, change Gym to 17:30: it runs past 18:00 by 30m, in amber.
- **D5. Past midnight.** At 22:00, nothing ticked: Gym and Lunch are muted (T4). Shower 22:00 to
  22:15, Email 22:15, Blog 22:15 to 0:15, past the day's end by 2h15, in amber. Job apps can't start
  before midnight, so it has no time today: under midnight, doesn't fit today (T6). Drag it above
  Blog and it fits again, 22:15 to 23:15 (no longer afternoon: M1); Blog runs 23:15 to 1:15.

## E. Time passing, and ticking

- **E1.** At 9:30, nothing ticked: Gym is current, and Shower waits for it (T5): 10:00 to 10:15.
  Email 10:15, Blog 10:15 to 12:15, into Lunch by 15m, in amber. Nothing is muted.
- **E2.** Tick Shower at 8:05: done, 7:50 to 8:05 (T2). Gym is pinned, so nothing else changes.
- **E3. Running late.** Shower was ticked at 8:05. Tick Gym at 10:20: done, 9:00 to 10:00 (its time
  passed: T2). Email starts at 10:20, Blog 10:20 to 12:20, into Lunch by 20m, in amber.
- **E4. Running early.** Shower was ticked at 8:05. Tick Gym at 9:50: Email at 9:50, Blog 9:50 to
  11:50.
- **E5.** Shower, Gym and Email were ticked on time. At 12:30, Blog never was. It isn't missed:
  it's still left, and Lunch is under way, so it waits for it (T5): 12:45 to 14:45. Job apps 14:45
  to 15:45, still afternoon.
- **E6. A missed time.** Nothing ticked. At 10:15, Gym's time has passed: Gym is muted, not done,
  at 9:00 to 10:00 (T4). What's left flows from now: Shower 10:15 to 10:30, Email 10:30, Blog
  10:30 to 12:30, into Lunch by 30m, in amber.
- **E7.** Everything else ticked on time. At 15:30, Job apps "by 15:00" isn't done: it's still
  left, 15:30 to 16:30, past 15:00 by 1h30, in amber. Late, not missed.
- **E8. Out of order.** At 8:40, tick Email before Shower: Email is done, at 8:40, behind now.
  Shower is still next: 8:40 to 8:55.
- **E9. Nothing creeps.** From 8:30 to 8:34 nothing on screen moves; at 8:35 what's left moves on
  together, Shower now 8:35 to 8:50. Never while something is being dragged.
- **E10. Behind before a pin.** Nothing ticked; at 11:45, Gym's time has passed. Shower fits
  before Lunch: 11:45 to 12:00, and Email, taking no time, at 12:00. Blog can't start before Lunch,
  so it comes after it (O4): 12:45 to 14:45, then Job apps 14:45 to 15:45. Nothing loses its time.
- **E11. Ticked ahead.** At 8:30, tick Blog: it isn't under way (Shower is), so it took none of the
  day's time. Done, a mark at 8:30, not 6:30 to 8:30 (T2); 10:00 to 12:00 is free. Ticking several
  rows a minute apart, each is a mark at its own tick, never squeezed into the minutes between.

## F. Two devices

- **F1. Reorders don't merge.** The phone, offline, moves Email above Gym at 8:10; the Mac moves
  Email below Blog at 8:12. When the phone syncs, the Mac's order wins whole: Email below Blog.
  Both devices say "Your reorder at 8:10 was replaced by one from the Mac at 8:12."
- **F2. A time beats a list position.** The Mac moves Lunch to 13:00 at 8:10. The phone, offline
  and still showing Lunch at 12:00, moves Email above Gym at 8:20. Both edits survive: the phone's
  order wins, so Email is above Gym at 8:20, but Lunch's time is the Mac's. Lunch appears at 13:00
  whatever the phone's list says, with Job apps following it (13:45).
- **F3.** A row the phone added (Call mom, at 8:15), missing from the Mac's later order (8:20),
  goes at the end: 13:45 to 14:15.
- **F4. A clash nobody made on purpose.** Through another device's edit, Job apps ("after 14:00")
  ends up above Dentist at 13:00. It can't start before Dentist, so it comes after it, waiting for
  14:00 (O4).

## G. The next morning

- **G1.** Laundry (placed, not open) and Taxes (open) weren't done yesterday. _From yesterday_
  shows both. Taxes asks to be settled: `x` done yesterday, `c` today, `dd` skipped. Laundry offers
  to come along.
- **G2. Bring all:** both go to the end of today's list, in yesterday's order. Their windows come
  with them; yesterday's exact times don't. Taxes (afternoon, 2h) keeps its window; Laundry (1h,
  yesterday at 18:00) simply flows, 13:45 to 14:45. **Call:** keep the times.
- **G3.** Ignored, Laundry is gone from the plan the day after (the entry still exists). Taxes
  keeps asking for a week.

## H. Rules on the day

H's day is Coffee (10m) then Gym at 9:00; the day starts at 6:45.

- **H1.** At 6:50, accept Easy run (every Tue, 7:00, 30m): pinned at 7:00, placed where 7:00
  falls, after Coffee (6:50 to 7:00).
- **H2.** Coffee ticked; accept it at 8:00 instead: 7:00 has passed, and a time already passed
  would only be missed (T4), so it comes without its time, at the end of the list (10:00 to 10:30,
  after Gym), and the message says "7:00 has passed". **Call:** it lands at the front of what's
  left, 8:00 to 8:30.
- **H3.** On Thursday, Easy run moved from Tuesday and Thursday's own Easy run are two rows;
  ticking each counts each.
