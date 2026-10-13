# Working on the plan: what's left, and what's running

_Proposed 2026-10-11 and agreed the same day, but for how the pedals fit in (the one open
question, at the end). It changes the shared vocabulary and the rules both apps lay the day out by
(`day-order-cases.md`), so it lands on both together._

## Why

The plan assumes a row's whole length is still ahead until it's ticked. Blog, 4h, started at
10:00: at noon the plan still has 4h of Blog ahead, ending at 16:00, and pushes everything after
it later; the amber "past the end of the day by 1h" grows by the minute.

Three things were asked for:

- **Not a schedule, a budget.** What's planned against what's left of the day, with nothing
  sliding later as the clock moves (agreed with the desktop session).
- **Saying when you start and stop.** Stopping, to switch to something else, is when what's left
  is worth updating. Tracking is often faulty, so it can never be required, and it can never have
  the last word.
- **Several things at once.** You often work on more than one thing, switching between them. Start
  several, and their time stretches: two 2h things done side by side take 4h each.

## The rules

- **W1. What's left is said, never only measured.** A row's work left is its length, less what
  it was credited while it ran (W3), until you say otherwise; then it's what you said, less what
  it's credited after. Measured time from elsewhere (focus, the pedals) is only a hint beside it.
- **W2. Nothing is required.** A row never started is its estimate until it's ticked or you say
  what's left. Start and stop are there when you want them.
- **W3. Rows running share the clock evenly.** While n rows run, each is credited 1/n of the time
  that passes. It's a guess, and every guess is corrected in one place: stopping suggests what's
  left ("Blog: 1h left", with Change), and whatever you change it to is what's left.
- **W4. The day is a budget.** Planned is the work left in every row not done (a row with a time
  still ahead: its length); the day left is from now to the day's end. The Plan's heading says
  both, "6h planned, 4h of the day left", in amber when planned is more. Running in parallel
  doesn't change it: two 2h rows side by side still take 4h of the day.
- **W5. Only a time is on the clock.** A row with a time keeps it, and its own amber (into
  another time, past the day's end). A flexible row has its order and its length (or what's left
  of it), and no time; nothing about it grows as the clock moves, so it has no amber of its own.
  Too much is said by totals instead: the day's (W4), and, when it's over, a small one before each
  time still ahead, for everything above it in the order: "before Lunch: 3h planned, 1h until
  12:00", in amber. A part of the day ("afternoon") still makes a row wait for it, but its end is
  no longer a check.
- **W6. Where the timeline draws them.** The phone's timeline has to draw every block somewhere:
  what ran is drawn where it ran (side by side where several ran at once); what's running, from
  now to where it would end (W7); what's left after that, in order, as the rules already flow it
  (T1). It's a picture of one way the day could go, not a promise.
- **W7. When running rows would end.** With the running rows' work left sorted, l1 to ln: the
  k-th ends l1 + ... + l(k-1) + (n - k + 1) x lk from now. Nothing changes those ends until you
  start, stop, tick or say what's left; so the Live Activity can show them without the app.
- **W8. The day's end stops what's still running.** Anything running when the day ends (4am) is
  taken as stopped at the end of its evening, and the day's review shows it, to correct ("I
  stopped at 6"): the correction is a `stop` with its `at`, and what's left follows.
- **W9. Kept, not done; and breaks.** A habit is never started (it's kept, not worked on). Time
  for a limited app keeps working as it does: the app opens when its block comes up on the clock,
  so a break is never started or stopped either.

### Examples

- Blog 2h and Email 2h, both started at 10:00: both end at 14:00.
- Blog 2h left and Email 1h, both started at 10:00: Email ends at 12:00 (it had half the clock
  for 2h); Blog has 1h left then, runs alone, and ends at 13:00.
- Email ticked at 11:00 instead: it ran 10:00 to 11:00, credited 30m. Blog was credited 30m too,
  has 1h30 left, runs alone, and ends at 12:30.
- Blog, 4h, started at 10:00, stopped at 12:10 to start Email: "Blog: 1h50 left". You were at
  lunch for 40m and forgot to stop it; Change, 2h30. Blog now says "2h30 left (of 4h)".
- Nothing ever started: every row is its length, the heading adds them up, and nothing slides.

## Facts

All per entry and day, on a row of that day's plan. Undo appends the facts that put things back.

- **`start {entry, day, at?}`**: running from `at` (said after the fact: "I started at 10"), or
  from when it was said. Start switches: the same batch says `stop` for whatever else is running.
  Started alongside (on the phone, press and hold), it says only `start`.
- **`stop {entry, day, at?}`**: not running any more. Ticking a running row (`mark done`) says
  `stop` with it, in the same batch.
- **`estimate {entry, day, left, at?}`**: what's left of it, in minutes, as of `at`. Said when you
  change what stopping suggested, or whenever you like (the desktop's `c 1h` on a row that's been
  worked on, per the brief). What's left is never written for you: the suggestion is derived.
- **Derived, never stored:** what each row was credited, its work left, when running rows would
  end, the stretches it ran (the day's record of what happened), and the heading's budget.

## The phone

- **Start, stop.** A row's actions get Start (a tap: switching to it), and Start alongside (press
  and hold: it runs with what's running); a running row gets Stop. A tick stops it too. Running rows show it on the timeline, the list and the day's
  header.
- **The Live Activity** (Lock Screen and Dynamic Island): what's running, each with the time it
  would end ("Blog until 13:00") and a bar filling toward it, both kept moving by iOS itself (W7);
  past its estimate, "over by" counting up. Stop and Done are buttons on it (App Intents), so
  switching doesn't need the app. The app updates it whenever what's running changes.
- **The timeline** draws what ran, side by side where things overlapped (new: it's one column
  today), and what's running from now to its end (W6).
- **The header** says the budget under the day's name, beside how much is done.
- **Later, as it is now,** becomes the same thing: the rest of a row to the end of the day is a
  stop with what's left suggested, and the row's part so far stays where it ran.

## The desktop

- **The Plan's heading** says the budget (W4); flexible rows lose their times and the amber that
  came from them, and a total over before a time is a line above that row, in amber (W5); a row worked on says "1h left (of 4h)", and a running one says so. A row's
  details keep their medium weight (67f29eb).
- **Keys** are the desktop session's call: `c 1h` on a row worked on as the estimate (the brief),
  and something for start, start alongside and stop.
- **Measured time as a hint:** focus or the pedals' time in that thread today, beside the row ("1h20
  in it today"), never changing what's left or the order.

## The shared rules

`day-order-cases.md` gains W1 to W7, and cases for them: running rows' ends (the examples above),
a stop and a re-estimate, a tick while several run, and what's left flowing after what's running.
They're recorded from the phone's rules into `daytime.cases.json`, and the desktop is held to
them, as now.

## Planned alongside

_Asked for 2026-10-12, drawn as lanes (the first of three mockups), and built on both the same
day: the phone's More, With…; the desktop's `:with`._

Running together (W3, W7) only happens once things are started. Planned, rows can say it ahead:

- **W10. A row can be planned alongside another.** Its commit says `with`, naming that row, and
  others can say the same: several, together (one with a row that's with another is with that
  one). They're laid out as if started together where that row would start (its time, else where
  the order flows it), each ending by W7 over their lengths, wherever they are in the order. Blog
  2h with Read 1h, from 10:00: Read ends at 12:00, Blog at 13:00: two hours of both, then one of
  Blog alone. No second block is needed for the hour alone; that's what the lengths say.
- **Drawn as lanes,** side by side, as rows running together are, each to its own end; nothing
  moves when they're started. The list says it in words: "Read, with Blog".
- **Starting one starts them all,** a tap stopping what else is running, alongside keeping it
  going. From then on they're what's running, and W3 and W7 hold as they do now; `with` stays as
  it was said.
- **Only the first has a time or a part of the day;** the ones with it go where it goes, and move
  with it. Moved apart from it (a drag, J or K), or given a time or a part of the day of its own, a
  row is no longer with it, as a time it couldn't keep goes.
- **The budget doesn't change** (W4): shared evenly, the time they take is the work they are.
- **Making one:** on the phone, With… on a selected block (the rows on today to pick from), or a
  row dropped on a block's right half; Not together undoes it. On the desktop, `:with <row>`.

Facts: `commit` gains `with: <id>`. Shared rules: `together.ts` (the phone's `Together.swift`),
held to cases recorded from the phone (`daytime.cases.json`: W10).

## Open question

**The pedals' tasks.** A pedal task is one at a time; running rows can be several. Are they
separate (attention, on the desktop; work, on the plan), or should a pedal task start a row (and
learn to run several)? Not decided; nothing above depends on it.
