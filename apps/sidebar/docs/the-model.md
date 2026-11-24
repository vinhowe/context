# The model: a record of your attention

_Proposed 2026-10-13, and agreed with the user the same day but for what's under Open; reviewed by
the desktop session. It sits over `working-on-the-plan.md`: where the two disagree, this is the
intent, and the W rules get rewritten to follow it._

_2026-11-23: the sidebar's time tracking went (DESIGN.md, Time tracking: gone): no pedals, box,
bubbles, visits or focus tracking there. What's below still says how the log's tasks and visits
add up where they're read (the phone's day, `counted.ts`), and a message to Claude is still a
switch; where it speaks of the sidebar's part, it's history._

## Why

The rules grew one case at a time: Done and the task you're in, going idle, compartmentalization
drawn as a 6h block, Stop wiping out the hour you worked, Later making a "Blog, more" that moves
off today on its own. Each was a fix where two ideas met that had never been told apart. One
sentence, and four things with a job each, and the cases follow.

## The rule

**The day is a record of your attention: seen by the computer where it can see, vouched for by
you where it can't, and your word over both.**

- **Seen:** the thread open in the sidebar. It counts while it's seen, and no longer.
- **Vouched for:** Start (`r`, `R`, the phone's Start), a pedal (F13, F16), the box, a message to
  Claude in a thread's session. It covers what the computer can't see (an editor, paper, the
  phone), so it lasts until you say otherwise.
- **Your word:** anything said after the fact ("I stopped at 4", "1h left") says over what was
  seen or vouched for (W1, W13).

## The four things

- **A thread is the subject.** It lasts across days and holds what's written in it. Anything your
  attention goes to can be one: an entry given time is used, so it's a thread, as one focused is
  now.
- **Time is what happened:** stretches of attention on a thread, as they were. Never a guess about
  the future, never ticked; recorded, and corrected.
- **A commitment is what you meant:** an amount of a thread for a day ("2h of Blog"), with a place
  in the day's order, and maybe a time, a part of the day, or another commitment it runs
  alongside.
- **The day is drawn from both:** before now, what happened; after now, what's left of what you
  meant.

## Attention

- **Seen beats vouched for, while it's seen.** In Blog (started), a visit to Mail is all of that
  time in Mail; Blog waits. Out of the sidebar, you're on Blog again, with nothing to restart.
- **A visit lasts while the sidebar has the keyboard.** Leaving it (⇧Esc, ⌘⌘ away, a click
  elsewhere), `q`, or going away ends it. To stay on a thread you've left the sidebar for, Start
  it there.
- **A message to Claude counts like a pedal** (the user's word): you're on that thread from the
  message until you switch (another Claude session, a pedal, Start) or go away. Whether its window
  is in front doesn't matter (the Claude app is one window for many sessions).
- **Something waiting on you counts nothing.** When a watched page changes, its thread waits on
  you (`wait`, shared/waits.ts): about it, not you, so no time is counted by it and no task moves.
  It ends when you go there (a visit, or a switch to it); the bubbles show it next to the current
  task until then. (Claude sessions waiting on you were dropped, 2026-10-21.)
- **No other window counts, for now** (under Open).
- **Started together, they share the clock** (alongside, W3), while nothing else is seen.
- **Going away ends it all.** Idle, asleep, locked: nothing is on from when you left, and nothing
  resumes by itself.
- **A start needn't have a name.** A pedal's task is attention on something not yet named; named
  later, its time is that thread's.
- **The screen shows one thing as where you are:** the sidebar and the glowing bubble show where
  your attention is counted now (a visit, else what's started); what's started and waiting shows
  as such. There's no border around the screen (the user's word: it goes).
- **Focus tracking off,** nothing is seen: only what's vouched for counts.

The log already keeps the two apart: visits (`focus`, `unfocus`) and starts (`task`, `back`,
`leave`). Leaving the sidebar is an `unfocus`, and coming back to a thread a `focus`: the log
holds every visit, so where your attention is counted is derived from it on every device, with no
new kinds of fact (only more of them).

## Commitments

- **Its progress is attention on its thread that day,** however it came: seen, started, alongside.
  With several commitments to one thread in a day, it fills them in order. What's left is the
  amount less that, until you say what's left (W1).
- **Done says you're satisfied with it today,** nothing about attention: it ends what you started
  for it, not a visit, and any time after is the thread's.
- **Later moves it later.** Nothing is ticked; what's been done of it stays done, drawn where it
  happened.
- **A thread worked in pieces in a day is one commitment** (an hour this morning, an hour tonight,
  a break between), credited as one. No made-up entry ("Blog, more") stands for the rest.

## The day

Before now, the timeline draws what happened: each stretch of attention where it was, in its
thread's color, side by side where several shared the clock, planned or not (time with no
commitment shows too). After now, it draws what's left of each commitment, in order, as the rules
already flow it. A commitment worked on shows in both: an hour of Blog at 10:00, and the hour
still to do after now. Stopping never wipes out the past, a long-ago start never stretches a
block over hours, and nothing has to be ticked to stay in sight.

## What it changes

- On the desktop, a focus no longer writes a task (2b2a7f4 undone): it's a visit, and the sidebar
  goes back to what's started when it's summoned.
- The screen's border goes, and its flash with it.
- The timeline's past is the record (shared layout, both apps' day views).
- Later's "more" entries go, and a commitment's pieces stay one.
- The C rule isn't a rule of its own: Done ends what you started for it, and a visit is a visit.
- `working-on-the-plan.md`'s W6, W11 and W12, and the plan's Done, are rewritten to follow this.

## Open

- **How what's started and waiting looks** in the bubbles and the phone's bar.
- **How short a glance goes undrawn** on the timeline (the record keeps it all).
- **Other windows as seen.** The user likes the window in front saying where you are, but a
  window doesn't always mean one thread (Preview open on anything). How one comes to be known as
  a thread's: you saying so ("this window is Blog's"), or one only ever in front with one thread.
