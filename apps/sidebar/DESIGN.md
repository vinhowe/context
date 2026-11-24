# Threads sidebar: design and motivation

Start here if you're new to this part of the repo. This document covers the threads system:
- the docked macOS sidebar in `apps/sidebar`;
- the sync hub in `hub/`;
- the phone app, Context (`~/dev/day-proto` on photon, SwiftUI), being built: the day, and capture (§3a).

[README.md](README.md) covers the mechanics: keys, files, the dev loop. This document covers why
the system is shaped the way it is.

It is a separate system from the older overlay (`apps/overlay` + `server/`). The overlay is
described in the top-level `DESIGN.md` and `docs/threads.md`. Despite the shared word "threads",
those documents describe a different model. The two systems run side by side and share nothing
at runtime.

---

## 1. What it's for

The user wanted something that is "almost but not" a journal, notes app, to-do list, calendar or
time tracker, built from very few primitives. Its job is to **provide emotional context when it's
needed**: when you come back to something, you recover both *what* you were doing and *why* you
cared.

The original brief asked for:

- **Threads.** A thread is a continuity of a desire or a regret. Threads are cheap to start and
  easy to step into and out of.
- **Stance.** The brief starts from the hot–cold empathy gap: the self that's fired up about
  something (5) and the self that's skeptical or exhausted (1) can't feel each other's view. The
  system should carry messages between them, so you spend most of your time around 3–4, able to
  see both.
- **A universal inbox.** It takes anything: thoughts, recipes, shopping lists, writing. The
  structure must never become something you fight.
- **Dependencies and planning.** "I'm uneasy about job apps because I need the framing the blog
  outline would give me, so do a bounded outline first." Pick threads in the morning, review in
  the evening.
- **Tiered capture.** Fleeting thoughts get caught (a scribble, a photo) and firmed up soon after.
  There has to be a habit of processing them, or trust in the system collapses.
- **Misalignment.** Revenge scrolling is an example. The antidote is probably moving toward
  alignment rather than blocking vices.

### First principles (agreed in design)

1. **The cost of an interruption is getting back in.** The core job is cheap re-entry: what you
   were doing, and why.
2. **You're several people over time.** The 5 knows why something matters; the 1 knows what it
   costs. The system is a channel between them.
3. **Unease comes from loops with no plan, not from unfinished work** (Masicampo & Baumeister).
   "Not now, revisit Friday" counts as a plan.
4. **Structure has to pay for itself by bringing things back.** The aim is "accessible", not
   "organized". Organizing that never resurfaces anything is a tax you'll stop paying.
5. **It has to survive a week of neglect.** Queues need caps, old captures fade gracefully, and
   getting back in is easy.

## 2. The model

### Three layers, kept to very different sizes

| Layer | Size | Why |
|---|---|---|
| Concepts you have to understand | tiny: entry, thread, stance, open, focus | Overlapping concepts force a choice at every capture. Task vs. note vs. project vs. tag is the failure this avoids. |
| Event vocabulary (facts in the log) | allowed to grow | A new fact type is cheap, as long as it really is a fact. |
| Projections (views, stacks, visits) | unlimited | Derived, disposable, rebuilt by replaying the log. |

### Everything is an entry

- **A thread is an entry** that has entries filed into it, or that was opened as a pursuit, or
  that was focused. Nobody declares a type; it emerges from use.
- **Name and text** (docs/outliner.md, 2026-11-23): an entry's name is optional and apart from its
  text (`title`; a day's, week's or month's thread has its period's). Its text is its document; a
  name that is its first line (as the phone shows names) stays out of it. With no name, its first
  line labels it wherever a short label is needed. A thread made by its name (`:new`, `N`, `S`, the
  finder, a task) is named so; `:names` names older ones by their first lines.
- **Promotion and collapse are free.** A capture you keep adding to becomes a thread. A resolved
  thread collapses to a line.

### `in` is loose, many-to-many, and cheap

- **Many-to-many:** an entry, or a thread, can be in any number of threads.
- **Not a tree:** there's no primary parent and no "child wins" rule. Filing into many threads is
  encouraged, and associating things should feel low-cost.
- **A thread reads as written until you put it in your order** (`src/shared/threadorder.ts`; the
  user, 2026-11-08: reorderable, "like all threads"). `J` `K` move an entry among its rows, and
  `order {thread, order}` says the whole order, the latest standing; entries it doesn't name
  (written or filed in since) follow it as written, so what's new is still at the end. No thread
  is a timeline (an outline, docs/outliner.md): no day or sitting dividers, nor time spent, among
  its rows (the day's log says when), and a "your order" chip in the header says it's arranged. `:bytime` (an empty order) puts it back as
  written. Each thread has its own order, so an entry in two threads has a place in each; a
  filter and Today's log stay as written, being about when.
- **No bidirectional "with" relation.** Mirroring two threads into each other amounts to a
  reversible merge, which can be explored separately if it's ever needed.
- **Root view:** the zoomed-out view, "Today", is collapsed glance (the user, 2026-11-18: "I want
  the default view on the panel to be collapsed glance"; Days, below): the day's own thread among
  the month's, the week's and the next two days', each a fold. **The day's log** (`gL`), everything
  written that day from every thread and none, in the order it was written, with chips for its
  threads, is a view over it (`today.ts`). Any day reads the same way (`[` `]`).
- **The threads view** (`gt`, `:threads`, or "N in no thread"), over the day you were on (`c`
  there plans for it; `q` or `gt` comes back), has the threads in two ways that keep `in`'s
  many-to-many shape without a tree:
  - **Recent**, by attention: what had your attention today (been in, written or edited in,
    planned, pinned), then the threads still *held*, 5 to 15 of them. Making a thread costs
    nothing and nothing ever needs closing: each holds its place by how often you've come back
    to it, a day you made it, wrote or edited in it, filed a thread in it, planned it or pinned
    there (being in it, a focus in the log, put it in view that day only). One come back to on one day is held a day past the last time; on n
    days, 2n - 1 days, three weeks at most (`held.ts`). The longest held come first; a one-off
    fades the next day, and a pursuit holds through a quiet spell. Each names the *areas* it sits in (an
    area is a thread filed in no other; a loop nothing else holds counts as one): the biggest
    first, two at most, then "+N". Two names on a row is a bridge between areas, visible at a
    glance. Where a thread has one parent and that parent is in Recent too, it shows under it
    (and so on up), the parent once, where the newest of them shows: hierarchy where it plainly
    describes things, and none where it doesn't (several parents stay at the top).
  - **By area**, by structure: every area as a fold (whatever shows above it too), opening onto
    their sub-threads; a thread in several areas appears under each, as a *mirror* ("also in
    X"). Areas untouched for 60 days fold into one "N quiet threads" line. All of it is derived
    from filings, visits, edits, plans and pins (`recency.ts`, `areas.ts`); nothing new is
    recorded.
  Entries filed nowhere follow, as "No thread": the inbox.

### Time tracking: gone (2026-11-23)

**The sidebar tracks no time** (the user, 2026-11-23: "wholesale disable the bottom-of-screen time
tracking facility and really any time tracking", then "get rid of the time tracking code so we can
move fast"). Gone with it: the pedals (F13, F16, right ⌥ once) and their boxes, the tasks' bubbles
along the bottom of the screen and the room kept for them, the day's tasks in Today's log, the
window history of what was in front (and the holds that paused it), focus tracking (`T`, `t`,
the header's timer and its "still in" line), visits recorded by the sidebar and time spent shown
in a thread's log, the away rule, and the "a new thread for this task" chip in the entry box. Going
somewhere only changes the view.

**What stays, because the log and the other devices hold to it:** every event type
(`task`, `back`, `leave`, `name`, `drop`, `focus`, `unfocus`, `track`, `wait`, `look`) still
loads, and nothing written means anything new. The model still adds up tasks (`tasks.ts`) and
visits (`visits.ts`), since the phone's day counts them (`counted.ts`, W11 to W14, held to
`daytime.cases.json`) and Recent reads visits' days (`recency.ts`); an entry that named a task
before names were threads stays out of No thread. A message to Claude in a thread is still a
switch to that thread's task (the gateway's, `gateway/go.ts`, `shared/taskthreads.ts`), and `F`
still offers first the threads its tasks began in (`parents.ts`). The sidebar starts in the
thread the log last focused. `track` and `wait` are read by nothing now (`wait` was shown only by
the bubbles); looks still count as seen on the phone. The history of how tasks worked is in
`docs/the-model.md` and `docs/working-on-the-plan.md`.

### Stance (1–5)

- **It belongs to the entry:** how it stands with you, wherever it's filed, or in no thread
  (`feel {entry, stance}`, `shared/feel.ts`). It used to live on the filing (the entry as filed
  in a thread, so one entry could be a 5 toward one thread and a 2 toward another); that never
  came up, and it made Today and loose entries awkward. Earlier logs' per-thread facts
  (`restance`, and `file` with a stance) still count, toward the entry: no history was
  rewritten, only how it adds up.
- **The first stance is kept as felt.** Later changes are recorded as readings. Nothing is
  overwritten.
- **It decides what to show you; it isn't a mood log.** At 1–2 you should see your 5-self's
  reasons; at 4–5, your 1-self's costs.
  - **The preview:** writing with a stance shows, above the entry box, what the other side
    said in that thread (1–2 see 4–5, 4–5 see 1–2, 3 sees both ends). It lives exactly as long
    as the stance chip, and never changes the view by itself; ⇥ makes it the thread's filter.
  - **The filter:** `/` narrows by stance, pins and words (`#2`, `#<3`, `#>=4`, `#1-2`, `#pin`,
    `framing`; words match fuzzily, `=word` exactly) over a thread and everything inside it
    (containment visited once, loops and all), or at Today over everything; `g/` covers only
    the thread's own entries. Results are one log in time order, one row per filing, each
    with the entry's stance (filters by stance usually look within a thread because you're
    usually in one, not because stance is the thread's). `'` is everything
    emotionally relevant (`#1-5 #pin`), `"` pins only; `g'` is the grouped pins overview.
    Each thread (and Today) keeps its own filter until you change it. It's typed in a bar at
    the top of the log and filters as it's typed; while it's on, the bar says what's filtered,
    where and how much, with × to clear it. Past filters are one history, walked like vim's. Filters are this device's view, not facts, so they stay out of the log.
- **At Today, as anywhere,** 1–5 set the entry's stance. An entry in no thread at 4 or 5 is
  hot: first in Unsorted.
- **Only you write stance.** Agents and extensions never do.

### Open and resolved

- **`open` turns a thread into a pursuit.** A pursuit resolves as `done` (`:finish`) or
  `let_go` ("let go, because…" matters for reviving it later).
- **Containers are never opened.** Groceries, recipes, people and filing-only threads therefore
  never nag you or show up as something to resume.

### Focus belongs to the person

- **`focus` and `unfocus` record which thread you're in.** A focus from any device moves *you*.
  The sidebar writes none now (its time tracking went, above): going to a thread only changes the
  view, and it starts in the thread the log last focused. ⌥Tab and `-` walk the threads looked at
  on this device (`viewed.svelte.ts`), then the log's focus stack.
- **Visits** (spans of time in a thread) are derived from focus events, for the phone's day and
  Recent; no thread's log shows them.

### Days: each its own thread (docs/day-threads.md)

- **Today is the day's own thread** (the user, 2026-11-10 to 14: "Today should be a full featured
  thread", "I don't really want separate weird specialized headers"): "Saturday, November 21, 2026",
  a buffer thread (`src/shared/buffers.ts`: `buffer {thread, span: "day", of}`, made with the
  first thing written in it), opened like any thread, with the header any thread has.
- **Collapsed glance is the top** (`lib/glance.ts`; the user, 2026-11-18: "a typical vim-foldable
  situ with summaries when collapsed … so we can easily show week and day"): the month's thread,
  the week's, the day's and the next two days', each a section of the outline that folds (`h` `l`
  `za`, a click). It's a view, drawn as an outline (docs/outliner.md), named "Glance" with a
  view's mark (`ViewName.svelte`: a filter icon, in the interface's font, as the threads view,
  the pins view and the log are named: a view gathers entries and isn't a thread); each
  heading is a row like any other (`GlanceHeading.svelte`), its bullet ringed when it's folded with
  something in it, the thread's name (the days by their nearness: "Today, Wed Nov 18") in the
  interface's font, fixed (not an entry: it can't be edited or moved), and its lines a level in
  under it, real entries. Arriving (`q`) opens the week
  and the day and folds the rest (`sections.svelte.ts`, not kept: the user chose "week and
  today"). A row is its entry as filed in its section's thread, so the keys on it act there (`x`
  done that day, `dd` off it, `J` `K`, `ww` `wm` `wd`); writing (`o`, `b`) goes into the thread
  of the section you're in (`glancekeys.ts`), made first if it isn't yet. ↵ on a heading opens
  that thread on its own, as any thread (not made yet: `view.glance` false, `view.span` and
  `view.date` saying which, its name and nothing in it); `q` comes back. `[` `]` move glance by a
  day. There's nothing else at Today: no From yesterday, no budget.
- **A line is on a day by being filed in its thread** (`src/shared/daythreads.ts`, held to
  `daythreads.cases.json`, which the phone holds to too; from `DAY_THREADS_FROM`, 2026-11-17, when
  both devices switched): written there (`o`, the entry box), put there as itself (`c` on today,
  `wd`, `:today <name>`, `#today`), in the thread's order (`J` `K`). Two threads made for one day
  at once, on two devices, are both the day's. A line an older build committed to such a day is
  filed into its thread once, by whichever device sees it (`lib/filecommits.ts`).
- **Crossing off is the entry's; what happened on a day is the day's.** In a day's thread `x`
  marks the line done that day (`mark {entry, day, outcome}`, standing without a commit), and done
  lines gather under "N closed" as crossed ones do in any thread (`outline.ts` `closed`); anywhere
  else `x` crosses off, everywhere. So a thread put on Tuesday and done marks Tuesday and goes on;
  a past day shows what it held and how it went. Done needs the line still on that day. `dd` in a
  day's thread takes it off (`unfile`, and an older build's commit to that day goes too).
- **The week and the month** are threads of their own ("Week of November 15, 2026", "November
  2026"), made the same way; `wd` `ww` `wm` move the selected row (or a run chosen by `V`) between
  the three: off the one it's shown in, on where it goes, one undo (`spans.ts`, `lib/spankeys.ts`);
  from any other thread, only put on. A buffer is in no list of threads: it's reached from Today
  and glance, by its day. `b` on one not made yet makes it first (`lib/buffernotes.ts`).
- **Challenges on days:** asked about the evening of the earliest day from today on whose thread
  holds it, not done there; putting on, taking off and answering move the reminder (`daythreads.ts`).
- **The day's log** (`gL`, over wherever you are, like `gt`): everything written that day from
  every thread, but what's in a week's or month's thread, in the order it was written.
- **What went** (the facts stay in the log): the Plan and its sections, From yesterday
  (`yesterday.ts`), Done, the Plan in time and its budget, limits filling with focus, aims,
  `:commit`, `:with`, `:left`, `:done`, `r` and `R`, `C` and to-dos; Suggested, Time to start, Also
  and Pins due (2026-11-10). From the switch, a day's `commit` (not a habit's), `uncommit`,
  `arrange` and `todo` are read by nothing; habits keep theirs.
- **Panes, as vim's windows** (`lib/panes.svelte.ts`; the user, 2026-11-10: "thread splits should
  be possible … the multi pane navigation situation should be very fast and vim like"), stacked
  in the strip, each a thread or a day's, week's or month's thread (or glance), and each fully live: a pane is its own view, outline and rendered rows
  (`lib/Pane.svelte` gives them to its components), so each keeps its selection, folds and
  scroll. The keys act on the one with the keyboard: `view` and `outline` are that pane's
  (`lib/forward.ts`), so every key works there as ever, and a click in another pane gives it the
  keyboard first. With several, the panes without the keyboard have their names dimmed. `⌃w s` (`⌃w v`)
  splits, `⌃w j` `⌃w k` (`⌃j` `⌃k`; wide, `⌃w h` `⌃w l`), `⌃w w`, `⌃w p` (back), `⌃w t` `⌃w b`
  move, `⌃w c` closes, `⌃w o` keeps one, each also with ⌃ held, as vim takes them (the user:
  "shift w is a pain after ctrl w"). A private thread in any pane makes the whole page private.
  **Glance wide** (`gl`; the user, 2026-11-18: "gl should still be wide fullscreen") is hardcoded,
  not a spec yet: the month, the week, today, tomorrow and the day after as panes side by side,
  the window opened out at once over the screen beside the strip, each pane the strip's width,
  while the strip windows are kept out of stays as it was (`main/wm.ts` `widened`; the user:
  "widen but don't change the footprint … it stays on top temporarily"). `gl` again puts back the panes you had before
  (collapsed glance, usually), each as you left it.
- **No "for planning" flag** (removed 2026-11-23, the user: "gut and retroactively clear out").
  A thread is open or finished; `open {entry, on: false}` in earlier logs reads as open.
- **Nothing is buried:** in a view of sections (the threads view, the pins view, the log), a summary
  line under the title names each section and how much is in it (a click goes there). Each heading
  is a line j/k stop on (`headings.ts`); `}` and `{` go from heading to heading; on a heading `h`,
  `za` or ↵ fold the section to its heading and count and `l` opens it (`zf` from anywhere in it,
  `zR` opens them all), kept per device (`sections.svelte.ts`, `sectionkeys.ts`).
- **Every live concern gets a credible plan, not a deadline** (principle 3): `>` puts something
  off until a day, with the reason written into it as an entry (and off today's thread).
- **One "done":** `x` is done for the day (in a day's thread) or crossed off; `:finish` resolves a
  thread for good.

### Habits: what's kept rather than done

Built in the phone app (`~/dev/day-proto`: `HabitLog.swift`, read from and said as the log's facts in
`Log/HabitFacts.swift`); here the facts are understood (`src/shared/habits.ts`), not shown yet.

- **Kept, not done.** Some things have no time and no place in the day's order: "No coffee",
  "Floss", "Call family". They're kept, and settled at the end of the day (or week). A miss is a
  slip in the record, never carried over: whatever leaves something owed is a task, and comes
  back as one (carried over).
- **A habit is an entry, taken on for a day** with the same `commit` as any plan, saying `habit`:
  never a row in the day's order, never carried over. Taken on, it's *ongoing*: on one line at the
  top of the day, however many there are, checked off whenever. One taken on for a day only is
  just that, and counts only once checked off.
- **A habit can repeat** (`habit {entry, from, per: day | week}`; `per: null` stops it), every day
  or every week (a week runs Sunday to Saturday, and a weekly habit's day in the log is its
  Sunday). Each morning (each Sunday) it waits in the drawer to be taken on, or not (`decline`: a
  rest day). Left alone, the day doesn't count either way. A habit is a thread: its words go in it.
- **Taken on for longer, it stands** (`stand {entry, from, until}`; `withdraw {entry, from}`, day
  by day again). For two weeks, four, or for good, it holds every day without being taken out of
  the drawer (the standing commitment), stays off the line, and is kept unless you say. When it
  ends or is withdrawn, it's back in the drawer each morning, so an assumption can only go stale
  for one term. In the list, what's standing sits at the very bottom, muted.
- **The day in review.** At the day's end (or, not done then, at the end of the next morning's
  planning) the day's habits are gone over: `mark` says kept (`done`), `slipped` or `skipped`. A
  repeating habit was kept unless you say; anything else counts only once checked off: this is
  its last chance, and the day's tasks' too. Closing the day is itself a fact (`close {day}`; `on:
  false`, not after all), so "kept, you said so" and "kept, assumed" stay apart. A day runs from
  4am, so a slip at 1am belongs to the day before.
- **Words about a habit are entries in its thread** (why it slipped, why you started), filed with
  the `day` they're about; a mark carries only its outcome. A habit's thread can sit beside what
  it serves: a reading habit filed next to the reading list, not in it, keeps the list's pins a
  shelf.
- **What holds from a day on** (how often, standing) holds until a later word: an earlier day
  keeps its own, as with where the parts of the day start.
- **The record is derived:** each day's (or week's) outcome for each habit, its strip of the
  last weeks, and what's in the drawer, standing or ongoing. Nothing derived is stored.

### Challenges: do this, and how it went against what you predicted

- **What the cards were for** (docs/intentions.md). The phone dealt coherence entries as
  holographic cards (`cohere {entry, day, off?}`, 2026-10-28 to 11-05, kept in the log as the
  record and read by nothing now); as cards they weren't useful. What was: "try this and you'll
  feel that", and then, crucially, saying how it went against the prediction, because past you's
  answers are the evidence (the user, 2026-10-30 and 11-04).
- **A challenge is an entry with a prediction** (`src/shared/challenge.ts`): `predict {entry,
  words}`, per entry the latest standing, empty: none; nothing else marks it. `:predict calmer,
  more present` on a row says one (`lib/challengekeys.ts`). It's put on a day like any line (`c`,
  `p`, the phone's picker), and that batch asks about it tonight (`remind`: 8pm, or in an hour if
  that's nearer; one standing stays); off the day, the reminder goes with it.
- **Answering** (`report {entry, day, words, matched?}` in `src/shared/report.ts`): `X` on a
  challenge opens its answer line under its row (`AnswerLine.svelte`): how it went, ↵, then `y`
  `p` `n`, whether as predicted (↵: just the words). One batch: the answer, the line on the day
  and done (it was tried; one not on that day is put on it first), the reminder answered. Each answer
  keeps the prediction that stood when it was written, so saying it differently later never
  changes what an old answer answered.
- **On its row:** what you predicted (a bell, in amber, once it's asking), the tally ("yes 3,
  no 1"), today's answer, and on the selected row the answers before, each with its day and the
  prediction it answered if that was different.
- **Asked** (`main/remind.ts`): when a reminder this Mac said comes, a notification, its line and
  "You predicted: …". A reply there is the day's answer (the same batch, words only, as the
  phone's ping); a click opens the sidebar at it, its answer line open. The device that said the
  reminder is the one that asks, so it's never asked twice; one due while the sidebar wasn't
  running isn't sent late: its row's bell shows it.

### Pins: what a thread means to you now, kept up

- **A pin holds up an entry, as filed in a thread,** as part of what that thread means to you
  right now. It's still an ordinary entry; the thread points at it. A thread can have several.
  With no thread (`P` or `#pin` at Today), it's pinned **overall**: a loose entry or a whole
  thread, held up above any one pursuit (`pin {thread: null}`).
- **Pins ask for upkeep instead of lasting by default.** Each has a term (a week unless you say
  otherwise; `always` is allowed, never the default). When it ends, the pin is *due*: still
  pinned, asking in the pins view's *Due* to be renewed, rewritten and renewed (rewriting is how a
  pin consolidates; the entry keeps its versions), or unpinned. Nothing drops out by itself, and
  a finished thread's pins stop asking.
- **The pins view** (`'`) shows every pin from every thread, grouped by stance, so it reads as a
  state of mind: what you're fired up about, torn on, dreading. Due ones come first, then the
  overall ones.
- **Pins stay in view.** A thread's pins (at Today, the overall ones) sit in a strip under the
  header, due ones first, however far the log scrolls; a line, or `gp`, jumps to the entry.
- **Pins come first** in the stance preview, so a strong moment beats recent noise.
- **"This moves me"** (a mark for evidence that accumulates and feeds action at choice points)
  is a different move, agreed on in principle and not built: pins are for understanding and
  must stay few; marks are for action and may pile up.
- Facts: `pin {entry, thread, until}`, `unpin {entry, thread}` (`thread` null: overall), latest
  wins (`src/shared/pins.ts`).

### Private threads

- **`:private` puts a thread out of sight from everywhere but itself** (`private {thread, on}`,
  `shared/privacy.ts`): it, everything filed in it, and the threads inside it, and theirs. They
  leave Today (the day and its log), the threads view, filters, the ⌥Tab stack and other
  threads' logs; the finder shows it only to its whole name typed, with nothing hinting it's
  there. An entry also filed somewhere public is private all the same: private wins.
- **In it, everything shows**, with "private" in the header (no hidden state), and while you're
  there its window is out of any screenshot or screen share (content protection, each window as its own page says; otherwise it can be
  captured, so the user can send screenshots; the writing window stays out of them always). The
  page marks itself
  (`<html data-private>`), and the tools that look at it refuse: `scripts/cdp.ts` takes no
  screenshot and evaluates nothing (so the deploy's screenshot is skipped too).
- **A change, not navigation:** undo puts it back; `:private` again ends it.

### No hidden state

The user's principle, applied repeatedly:
- **Anything that changes behavior should be readable somewhere.** That's why a focus is an event
  rather than a local setting, and why sync status sits in the mode line.
- **When something is derived, the facts behind it are still recorded.**

### Event log rules

- **One append-only log is the source of truth.** Everything else is rebuilt from it. On the
  Mac the renderer's store holds it (LiveStore, in the page's storage: docs/livestore.md); main
  keeps a JSONL copy of the hub's, for what it reads.
- **Envelope:** every event is `{ id, type, v, at, actor, device, data }`. Ids are ULID-shaped,
  and ids made within one millisecond count up.
- **Naming:** event names are present tense (`create`, `file`, `focus`).
- **Readers are tolerant.** They skip unknown types and dangling references, so old clients
  survive new logs.
- **Log facts, derive interpretations.**
  - A focus is a fact; a "session" is an interpretation, so sessions are never stored.
  - Nothing derived goes into an event.
  - Events never carry free text other than the text of the entry they create or edit.
- **Never reuse a type for a new meaning.** Add a new type instead. Under-recording is the one
  mistake no migration can fix.
- **Undo appends the inverse facts.** `inverseOf(batch, model)` in `src/shared/undo.ts` computes
  them, and history is a linear stack, not vim's undo tree. Navigation (`focus`, `unfocus`,
  `track`) isn't undoable.

**Built:** `create edit file unfile restance open resolve focus unfocus delete restore track`,
`pin unpin`, `predict report remind` (and `cohere`, the cards' record, read by nothing),
and for plans `commit decline uncommit mark schedule arrange divide` (`commit` with an optional
`aim` entry, `part`, `app`, `into` and `habit`; `schedule` with `opens` only, so far), and for
habits `habit stand withdraw close` (see *Habits*; `mark` with `slipped`, `file` with a `day`).

**Designed, not built yet:**
- `settle`: leave the raw queue without filing.
- More of `schedule`: `due` (deadlines with lead time, suggested as they near) and `rule`
  (recurrence, RRULE). A `when` then produces *occurrences*, windows with optional opens and due
  times, computed, keyed by `(entry, original start)`, and never stored.
- `gate`: an "after X" precondition.
- Excerpts: an entry that quotes a span of another entry.
- `file(…, at: occurrence)`: notes addressed to one day's instance (`file`'s `day` is the first of it).

### Sync (per device, through a hub)

- **Every device keeps its full log** and syncs it through `hub/` on neutron
  (`ws://neutron:9330/sync`).
- **The hub stores without interpreting.** It holds events in arrival order and hands out
  everything after a sequence number. It never interprets events, so the vocabulary can grow
  without touching it.
- **Devices push their own events until the hub acknowledges them.** The sidebar's store
  (LiveStore, `src/shared/livestore/hubsync.ts`) says where each push follows, and the hub takes it
  whole or says it's `behind`; then the store pulls what came between and pushes again. What's
  waiting is in the store and survives restarts; the mode line counts it while the hub's out of
  reach.
- **Offline is normal.** Writes wait, and reconnecting retries with backoff, immediately on wake.
- **One order everywhere: the hub's** (docs/livestore.md, 2026-11-24). Events apply in the order
  the hub received them; a device's own, not yet confirmed, follow what it has heard, and move
  after whatever comes between (a rebase). A fact made offline applies when it reaches the hub,
  not at its time; its `at` still says when it happened, for everything that reads time. Later
  facts win: the latest focus, the latest edit. (Before, events applied by `at`, then `device`,
  and a late one replayed the projection: `src/shared/timeline.ts`, which main still uses for its
  copy.)
- **Screenshots travel with their entries**, stored by sha256 on the hub.
- **Test data stays local.** With `SIDEBAR_DATA` set, sync is off unless `SIDEBAR_HUB` is set
  too.
- **Dev and prod: two hubs, two worlds.** Neutron runs the real hub (prod, 9330) and a sandbox
  (dev, 9331, `scripts/dev-hub.sh`), so the phone and the sidebar can be tried against each other,
  by hand or by an agent, without touching the real log. Every device keeps a copy of each
  hub's log of its own, and switching (`:dev`, `:prod`; the phone's day menu) changes which world
  you're in: nothing moves between them. Never hidden: the mode line says "dev", the phone shows
  a Dev chip. The choice is each device's, not a fact (it decides which log facts go in).
- **Claude Code, from any machine** (`src/gateway/`): a hook (`client/hook.ts`, a
  UserPromptSubmit hook in `~/.claude/settings.json`) holds back a session's messages until it's
  in a thread, and then says each one is time there: a `focus` from device `claude-<machine>`,
  only when you weren't already in it. A message starting `#name` goes to a thread (found as the
  finder finds one but stricter, each word's start, `#"two words"` for a whole title; a name that
  finds nothing makes one, opened), `#parent/name` inside another, `#/name` inside the session's
  own; on its own, nothing else is sent. Scripts (`claude -p`, the SDK) and what the app sends by
  itself (a background task's news) are left alone; `CLAUDE_THREAD=off` turns it off. It talks to
  the **threads gateway** on neutron (127.0.0.1:9432, `ops/threads-gateway.service`), the one part
  of the system on the open internet (Tailscale Funnel, on 10000), so it does only that: with a machine's
  token (`pnpm gateway token <machine>`, kept only as a hash; `revoke` takes it back) it finds or
  makes a thread and focuses it, and answers with titles and ids, never anything written. A leaked
  token shows thread names and can add focuses and threads; the hub itself stays on the tailnet,
  and the hook's machines never hold the log. Offline, a focus is kept with its time and sent
  later. Installed with `curl -fsSL <gateway>/install.sh | sh` (Node 22.6+); `set-url.sh` the
  same way points an installed hook at a new address, and `install.sh` again updates one, keeping
  its token. A thread is the conversation's, not the session's: resumed (reopened, or carried on
  from the phone) it has a new session id, and keeps its thread by the ids its transcript had
  before, or by the last `#name` that went through there (found, never made). With none, it takes
  the thread last used in its folder (or the nearest around it, short of home); otherwise it's
  held back with Recent's threads numbered, and a number sent alone chooses one.
- **A hub names its log** (`hub.json`), on every batch it sends. The name changes only when the
  log is started again, as the sandbox is on purpose (empty, or as a copy of prod). The sidebar's
  store, hearing a new name, stops syncing (it's offline, as far as it shows) and never throws
  its copy away by itself; main's copy of dev's is thrown away and taken again.

## 3. The desktop surface

### The sidebar is part of the screen, not a window you manage

- **Docked:** it owns a strip at one screen edge (`:dock`, `:float`, ⌥P; "pin" means something
  else, see Pins). A native Accessibility module (`native/wm.m`)
  keeps every other app's windows out of the strip:
  - shrink a window if what's left is a sensible size, otherwise slide it out;
  - wait until the mouse is released, so it never fights a drag;
  - put windows back when it floats (and when the app quits, but not when it's only restarting:
    the next process takes the space again at once).
  - **Never on main's thread.** Every call into another app (reading, resizing and watching its
    windows, Notification Center's banners) runs on a thread of its own with its own run loop
    (`native/axloop.m`); the Dock and front-window checks run on workers and answer with a
    Promise (`native/js.m`). A slow app (resizing a Chrome window over Accessibility is slow) can't
    hold the sidebar's keys up, and anything there over 100ms is logged with what it was
    (`[wm] slow enforce Google Chrome #1541 412ms`).
- **It's a panel:** non-activating, on every Space, out of Mission Control and out of window
  cycling.
- **Fullscreen:** when the sidebar's display shows another app's fullscreen Space, the sidebar
  gets out of the way and comes back when that Space is gone. Right ⌘ twice still brings it up
  over the fullscreen app, while it's there.
- **Notification banners:** macOS draws them over the top of the sidebar. What's in it starts below
  any banner over it, the strip staying its own color above, and goes back when they go
  (Notification Center's banners are read through Accessibility, `native/banners.m`), while you're
  using it too: a banner never covers what you're working in (the user's call, 2026-10-21). The open Notification Center panel isn't a
  banner: it covers the sidebar like anything else.
- **`H` hides it entirely** and stops window management. Right ⌘ twice brings it back.
- **Keyboard:** right ⌘, tapped twice on its own, is the one global trigger: the sidebar takes the
  keyboard, on the outline (or an edit left open); `n` writes in the entry box (Siri's by default: give Siri another; without Accessibility, it's ⌥Space). ⇧Esc
  hands the keyboard back to the app you came from, without the sidebar blinking.

### Vim-first, and text-first without being monospace

- **The outline is always in normal mode.** j/k move, folds work like vim, and you edit in place
  (`i`/`a`/`e`).
- **Every editing surface is CodeMirror 6 with vim**, in the rows' own type. Entries and notes
  are edited in live preview, as in Obsidian: styled as the row shows them, with the markup
  (`#`, `**`, backticks, a link's `[](url)`, `>`, code fences) hidden except on the lines the
  cursor or selection is on, so the cursor is never inside anything hidden and vim acts there on
  what's on screen. A bullet stays drawn on the line being edited too, unless the caret is at it.
  In a list, ↵ carries it on and ⇥ / ⇧⇥ move an item in and out (`listindent.ts`; off a list, the
  entry box's ⇥ is the stance preview's). `:plain` switches every editor to the text as typed, on this device (a way of
  seeing, so localStorage, not the log; the mode line says "plain").
- **Nothing typed is lost.** The entry box's text and its choices (threads, stance, pin), and an
  edit in place, are kept on this device as they're typed (`drafts.ts`): after a restart or a
  crash, the box has them back, and an edit left mid-way is saved as written. Each thread (and
  no thread) has a draft of its own: going to another thread puts the box's draft aside and
  shows that thread's, and coming back brings it back, so moving around never carries words, a
  stance or a pin into the wrong place.
- **Writing at length has a window of its own, with tabs down its side** (`main/writing.ts`,
  `lib/writing/`; one window with side tabs, as the user asked on 2026-10-21, in place of a window
  per entry, which piled up and got lost): `gw` on an entry, or ⌘⇧↵ in the entry box (what's
  there becomes an entry first), opens it in a tab, or brings its tab up. Each tab says what it's
  called, the threads it's in, and a dot while it has typing not saved yet. ⌃⇥ and ⌃⇧⇥ (or vim's
  `gt`, `gT`) step through them, ⌘1–⌘8 go to one and ⌘9 to the last, ⌘W or a tab's × closes one
  (saving first), ⌘⇧T opens the last closed again. The same editor, in larger type, with the
  entry's threads and stance above it; every tab keeps its own cursor and undo, and saves as you
  pause, when the window loses the keyboard and as it closes, so closing loses nothing. While an
  entry's open in a tab its row says "writing" and isn't edited in place, so two editors never
  fight. A save from elsewhere comes in when nothing's unsaved there, and otherwise it asks (take
  that, or keep mine). Never in a screenshot, as the sidebar isn't. An ordinary window, as
  Obsidian's is: our own frame (the window's buttons over the tabs), in the Dock while it's up;
  closing it puts it away with its tabs, and they're there when it comes back, after a restart
  too, where it was, with anything typed and not yet saved.
- **Moving between threads works like switching apps:**
  - ⌥Tab: a stack in the order you looked at threads on this device (nothing is recorded), then
    the log's focus order;
  - Space: a fuzzy finder;
  - ⌃6: the previous thread;
  - `-`: back;
  - `_`: up to a thread this one is in;
  - `F`: change which threads this one is in;
  - `N`: a new thread inside this one.
- **Filing:** `f` files an entry into another thread too, `m` moves it, `dd` removes it from this
  thread, and `D` deletes it.
- **Writing is in the outline** (`newrow.ts`, docs/outliner.md step 4): `o` / `O` open a new row
  in place, the selected row's sibling, filed in the thread it's shown in at that place in its
  order (one `order` fact when it isn't last anyway); on glance's heading, that thread's first;
  on "Linked from", the thread's last. `↵` is a new line in the row, `⇧↵` keeps it and starts the
  next (the user's choice, against the outliner habit: entries are often paragraphs). `#` in it
  says what the box's `#` does (other threads, a stance, `#pin`, `#today`), kept on the row being
  written (`rowchoices.ts`), chips under it, and applied as it's kept, with the box's own facts
  (`actions.ts` `newEntryFacts`). The entry box is `n`, for writing with `#` into other threads too, or from the pins, threads and log
  views.
- **A level in or out** (`nesting.ts`): `⇥` / `>>` put the row under the row above it at its
  level, as its last; `⇧⇥` / `<<` take it out, right after the row it was under. Only the parent
  it's shown under changes (a row can have several). The order it lands in is written whole.
  Writing or editing, `⇥` / `⇧⇥` do the same and writing goes on; a row being written just moves
  (nothing's kept until it is). `>` was put off; it's `:defer` now (used once in 49 days).
- **Two levels, as Logseq's vim mode** (the user chose it over one buffer, to keep the single-key
  row commands): moving between rows, and editing one. Editing, `j` / `k` past a row's edge carry
  on into the next row that way, any row, over headings, a new row kept first (`edit.ts`
  `editableFrom`), so it's one buffer while you're in it; `Esc` goes back to rows.
- **While writing:** `#` in the entry box picks extra threads or a stance.
- **No word is reserved.** What `#` offers is a menu, and what's picked decides what it means,
  so actions like `#pin` and `#3` never take a name away from a thread:
  - an action is offered only on its whole word, and first, whatever threads exist, so `#pin ↵`
    always means the same thing;
  - threads that match are listed under it, never hidden, and an exact title comes first;
  - `#"…"` (spaces allowed) is always a thread, with no action offered;
  - actions carry an icon, threads never do, and nothing is applied without being shown.
  - Capture without a picker (the phone, a share sheet, an agent) is to read text the same way:
    `#pin` is the action, `#"Get back in shape"` the thread. Not built: nothing captures that way
    yet.
- **Full key list:** see the README.

### Visual conventions (user preferences; keep them)

- **Components:** shadcn-svelte "mira" preset, neutral palette, following the system light/dark
  theme.
- **Type:** compact (`text-xs/relaxed`), in a proportional font (Inter).
- **Icons:** Lucide only, never Unicode symbols.
- **Keys:** shown as Kbd chips.
- **Never use the centered dot "·"** anywhere in the UI. Separate items with chips, pills,
  spacing or commas.
- **Counts** sit in a small rounded pill.
- **One size of text.** The focused entry's name and text are the size its children are: in an
  outline, indentation says where a line sits. A thread's name wraps, never cut to one line.
- **Every row has a bullet,** in one column, so text lines up whether or not a row holds
  anything (as outliners do); a folded thread with something in it has its dot ringed, and a
  click on a thread's dot opens or folds it. A child's bullet sits under its parent's text. The
  selected row is shown by its bullet (larger, the accent while the sidebar has the keyboard) and
  a muted background, not a bar in a margin of its own.
- **A thread's row is drawn as any row:** its text (capped as a long entry is; its more lines are
  inside it, `↵`), no name apart, no count or age; the name is for chips, pickers and the header.
- **Long entries** are capped with a fade and expand in place.
- **Fonts, bundled (offline):** serif for prose, sans for names (the user, 2026-11-23). Prose,
  what the user wrote to be read as text (entries, a thread's notes, the editor), is in Source
  Serif Pro, its x-height matched to Inter's. A name, a title said (a named thread's; a day's,
  week's or month's), is in Inter wherever it's shown: its row (the name, then its notes in
  serif), the header, chips, `[[` references, the finder and the pickers (`namefont.ts`). An entry
  with no name is labelled by its first line, which is prose, so serif even in a picker: named
  and unnamed tell apart at a glance. For now, the interface's own copy, which the user didn't write and may change, placeholders
  included, is in Comic Relief (back to Inter once the copy is the user's: `--font-sans`). Key
  chips, and what's typed into a finder, a search, `:` or `/`, are Inter (`--font-plain`). So is what's
  generated whole, with no wording to choose: dates, times, counts. It isn't copy, so copy review
  doesn't offer it.
- **Copy review** (the user, 2026-11-23): ⌥-click on a line of the interface's copy opens a note
  (`copyreview.ts`, `CopyNote.svelte`) with its words, to change in place: ↵ keeps it (unchanged)
  or says the new words. Either way it's drawn in sans at once (a changed one in its new words),
  and main keeps what was said in `copy.json` in the app's settings folder (`main/copy.ts`), the
  latest per line, for Claude to read and put into the code by hand. It matches a line by its
  words exactly, so a line with a number in it is said for that number. An empty box's placeholder
  is copy too (⌥-click the box). Only the words under the pointer count, never the nearest text
  elsewhere. Once a kept line is in the code it says so there, `data-copy="kept"`, and stays sans.
- **Times** appear only where a sitting starts: a new day (in the day heading), or 30+ minutes
  after the last entry or visit. Within a sitting, order says enough. No time on a row, not even
  the selected one (it once floated over the text; the user disliked it), and no time column.

## 3a. The phone

- **One system with the sidebar.** The phone is another device with its own copy of the log, in
  the same vocabulary; its day is the same plan the sidebar shows, in the same order, without
  times (a time or a length the sidebar says for a line stands in the log, unread here).
  It reads the log as the sidebar does (`Log/Threads.swift`: entries, filings, private threads,
  stance, task names), and keeps every fact whole, the ones it doesn't know too.
- **Sync:** the hub's protocol over Tailscale's HTTPS (`Log/Sync.swift`), prod or dev from the
  day's menu, with "Dev" beside the day's name (and the threads') while it's dev.
- **Two places, the day and the threads,** as tabs in iOS's glass tab bar, where the thumb is, with
  the + (capture) set apart at its end, where iOS sets search apart; undo is a glass button at the
  top of each (held, redo). The day is today's lines, a plain list, over the drawer of what's for
  today; its name, how many of its to-dos are done ("2 of 5 done") and its menu sit at the top.
  The threads
  are this sidebar's inbox and threads view for a thumb
  (`Sorting/ThreadsScreen.swift`): what's waiting on you first (`wait`: a watched page changed;
  the tab's badge counts them), then Unsorted (the same list as Today's
  Unsorted here, less what's on the day), then the threads most recently active; + makes a
  thread.
- **Capture, finished when it's sent.** The + captures a thought: words, photos and sketches (white
  on black, five colours) together in one entry, sent as it is by one big button (or Return, or
  the sketch pad's own). It goes into Unsorted, on the phone and here, until it's sorted, or
  straight into a thread chosen above it ("Into": a recent one, or one found by its name; opened
  in a thread, that one). What's typed is kept if it's left (the + swiped away, a thread's write
  box gone back from: `Drafts.swift`). Images are kept by their bytes' hash and go up before the
  fact that brings them; one that doesn't get there is sent again when the hub's back. Putting
  something on today is the day's: the add line at its end (`AddLine.swift`) makes a new entry in
  the words typed, as the sidebar's add lines do, and offers what there is to pick, yesterday's
  lines not done first, then the week's aims, the challenges and what's due (`Log/Offers.swift`).
- **Sorting a capture** (`Sorting/SortSheet.swift`): a tap on it in Unsorted shows it whole, to
  put on today, pin overall (a week), write out, drop, or give a stance (1 to 5); and the threads
  to file it in, as many as it belongs in (most recently active first, found by its words; a new
  name makes one; private threads aren't offered), filed with one big button. Swiped right it's
  to be filed, the search already open; swiped left, dropped. Each is one step for undo, the
  capture itself too: the phone's undo takes back facts said outside the day (with the facts
  that put them back, never by removing any) as well as changes to the day.
- **From outside the app:** a Control Center and Lock Screen control, and a shortcut (Siri, and
  Back Tap), all one intent that opens the capture sheet ("Capture a thought") (`Intents/CaptureIntent.swift`).
- **The day is the log's** (`Log/DayFromLog.swift`, `Log/DayFacts.swift`): today's plan in its
  order and the drawer (taken off today, habits asking, what's put off until today or due, days
  to go over) all come from the facts. Whatever changes the day (a tick, a move, the drawer, undo)
  is set against the log and said as facts, then the day is rebuilt from it; what came off is set
  against the day before the change, so something planned elsewhere meanwhile is never taken off.
  A line is committed only when it isn't on the day yet, and the phone writes no `at`, `limit`,
  `part`, `into`, `with`, `divide` or `estimate`, so what the sidebar said of a line stands.
  Nothing carries over: yesterday's open lines are offered, not put on today
  (`Log/Yesterday.swift`, held to `yesterday.cases.json`). Facts from other devices show as they
  arrive. The sample is facts too: dev's "Reset to the sample" (never prod), and the tests' log.
- **Habits are the log's too** (*Habits*): taken on, ticked, not today, for longer, reviewed and
  closed on the phone, all as facts; "Reset to the sample" on dev puts today's back as the sample
  has them.
- **Lines, not blocks** (2026-11-05, `DayList.swift`): the timeline went, as it "doesn't work as
  implemented", and with it times, lengths, parts of the day, stacks, splitting and Later, and
  timing (start and stop, what's left, the Live Activity, the record of what happened). A line is
  plain until it's made a to-do (`todo`, `Log/Todos.swift`, as `todos.ts`): only a to-do, or a
  line already marked that day, has a circle that ticks it done where it is (again, not done) and
  counts in the header's done. Held and dragged, a line moves; swiped, it's taken off into the
  drawer; its More has the rest (predict, or how it went for a challenge; done, saying what
  happened; make it a to-do, or plain; open its thread; take off today). Typing on the add line, it
  goes to the top, so what's offered under it clears the keyboard. The phone writes no task facts (start,
  stop, back, leave) and reads them only for names.
- **Buffers** (`Log/Buffers.swift`, as `buffers.ts` and `threadorder.ts`): the day's, the week's
  and the month's buffer threads are in no list of threads on the phone (Recent, By area, the
  pickers, search, where a thing's filed), as here. The week's aims are the week buffer's queue, in
  its order (`Log/WeekFacts.swift`): set in the week's sheet (from the day's menu, or the line
  under the day) or from the Sunday ping, each a new entry in its own words, the buffer made with
  the first; kept from last week, or taken off. The day's notes and the month aren't on the phone
  yet.
- **A thread, opened** (`Sorting/ThreadScreen.swift`), from Recent, a thread it's in or inside it,
  or a line's More on the day (Open): where it's filed;
  its notes (what it says after its name); what's waiting in it; how it stands today ("On today",
  "Done today", "Due Thursday", "Put off until Friday", "Finished") and what to do with it
  (Today, or Done and Off today while it's on today; Name, Notes, Due, File in another thread, a
  new thread in it, for planning or not, Pin overall, Later: tomorrow, the weekend, next week;
  Finish, Let go or Open again); its pins; the threads in it;
  what's crossed off, folded ("N closed"); then what was written in it, day by day, oldest
  first, the latest by a box at the bottom for words, photos and sketches, an entry filed there.
  Swipe something written right to cross it off; touch and hold to pin it there, write it out,
  take it out of the thread or drop it everywhere; a photo opens full screen. Private wins: a
  private thread, or an entry also filed in one, shows only inside it. Each is one step to
  undo, as facts the sidebar reads.
- **Recent and By area, as the threads view has them** (`Log/Attention.swift`): when each thread
  last had your attention (its activity, visits, edits, plans and pins), Recent (a thread with one
  parent there under it, each naming its areas), and By area (each area a fold; a thread in two,
  under each, "also in" the other; the quiet ones folded into one line). The phone is held to
  cases recorded here (`renderer/src/lib/threadsview.cases.test.ts`, `threads.cases.json`:
  `UPDATE_CASES=1` records them afresh when these rules change, and the phone must then agree).
  Above it all, a search: threads by name, forgiving slips, and anything written by its words, as
  the finder and the filter match (`Sorting/Fuzzy.swift`, from `src/shared/fuzzy.ts`).
- **Threads onto today:** from a thread's top (Today) or its row, swiped right; and the day's add
  line, by what it offers. (The drawer's Lately and the + sheet's "A thread" went with the old
  ritual: a line is written, or picked.)
- **Markdown** as it's rendered here (`Markdown.swift`): what's written, block by block, and
  titles with their bold, italics and links.
- **The drawer as chips** (`Drawer.swift`, `DrawerChips.swift`): each shelf one line, its name and
  then its things, each a chip (its name and a word: weekly, how many to go over) with ↑ onto today;
  amber-edged while it asks to be settled. A tap on a name shows under its shelf, in words, what
  else can be done with it (Did it, Skip, Not today, For longer, Open); a day to review goes over
  on a tap, ✓ closes it.
- **An app, opened** (`UseSheet.swift`, `ScreenTimeLock.swift`): an app Screen Time keeps locked
  opens from a sheet (the day's menu, +, or the lock's Open it): the app and for how long, a
  quarter of an hour to an hour; it opens now, and the monitor locks it again when that's up. The
  sheet says what's open until when, with Lock now. Nothing goes on the day or in the log. Breaks
  are history (2026-11-05): neither side writes or reads `break` or `unbreak` now.
- **Next:** Pins due; then voice (hold the +; Whisper on neutron).

## 4. Architecture map

```
apps/sidebar/
  native/                 the Accessibility window manager (N-API, Objective-C)
    wm.m / wm.h           its life cycle (pin, unpin and give windows back)
    wm_observe.m          which apps and windows to watch, and reacting to them
    wm_enforce.m          keeping windows out of the strip (shrink, or slide out)
    axloop.m              the Accessibility thread: its run loop, queued and timed blocks
    js.m                  values to JavaScript; work on a worker that answers with a Promise
    ax.m, spaces.m        Accessibility helpers; "is a fullscreen Space showing?"
    addon.m               the Node API (typed as NativeWM in src/main/wm.ts)
  src/shared/             runs in main and the renderer (and the tests)
    events.ts             the event vocabulary (the facts the log records)
    model.ts, visits.ts   the projection: one small applier per event type; focus as visits
    tasks.ts, counted.ts  tasks (the gateway's and the phone's), and where a day's attention was
                          counted, for the phone's day; taskthreads.ts, a task's thread
    timeline.ts           main's copy's order (by time), replay when an event arrives late
    livestore/            the log as LiveStore holds it (docs/livestore.md): facts.ts (each
                          fact's data, checked), schema.ts (events, the facts table), feed.ts
                          (the table into the Model), hubsync.ts (sync over the hub's websocket)
    plan.ts               4am days; what's waiting (put off); a day's facts before day threads
    daythreads.ts, buffers.ts   a day's lines in its thread, done that day, challenges asked;
                          the day's, week's and month's threads (daythreads.cases.json)
    weeks.ts              a day's week and month, the lines under an aim, when the week asks
    aim.ts, record.ts     a commitment's aim (which entry the words become); what a day held:
                          focus minutes, Also, what was written, where things moved to
    when.ts               reading what's typed after c and > (60m 15:00 afternoon, fri, oct 20)
    daytime.ts, dayrows.ts  the day in time, by the phone's rules (docs/day-order-cases.md, held to
                          daytime.cases.json); its rows from the log as the phone has them
    undo.ts               inverseOf (one inverter per event type) / isUndoable
    ipc.ts                the IPC contract: every channel and what crosses it
    features.ts, usage.ts every feature by a name that keeps its meaning; usage counts, checked
    ids.ts, fuzzy.ts, format.ts (dates in words, one Intl formatter each)
  src/main/               Electron main
    index.ts              startup wiring only
    window.ts             the window: placement, pinning, hiding, fullscreen, summon/yield
    prefs.ts, cycle.ts    per-machine prefs; ⌥Tab
    ipc.ts                main's side of the contract
    store.ts              EventLog: main's copy of the hub's log (JSONL + timeline), for reminders
                          and where a capture goes; what main makes goes to the renderer to commit
    sync.ts, sync-assets.ts  SyncClient: push/ack, pull by seq, backoff, status; screenshots
    server.ts             dev or prod: where this Mac's log is, which hub, :dev/:prod
    capture.ts, diag.ts, crash-report.ts, files.ts (atomic writes), wm.ts
    usage.ts              this device's usage counts: monthly files, a line per start
  src/preload/index.ts    the window.sidebar API, typed by $shared/ipc
  src/renderer/src/       Svelte 5 (runes)
    App.svelte            layout, overlays, wiring to main
    lib/store.svelte.ts   the store: LiveStore, the facts read into the Model; `rev` is the one
                          reactive signal (lib/livestore.ts opens it; livestore.worker.ts syncs)
    lib/view.svelte.ts    what's on screen vs. the thread you're in; derived lists; moving around
    lib/outline.ts, selection.svelte.ts   rows, day/section headings; folds, selection
    lib/inview.svelte.ts, span.ts   a long log renders only the rows in and near view
    lib/today.ts          the threads view's sections and a day's log
    lib/Outline, Header, Composer, MentionPicker, ModeLine, CommandLine .svelte
    lib/compose.svelte.ts, mention.svelte.ts   the entry box and the # picker's state
    lib/bindings.ts       normal-mode keys;  lib/commands.ts  the `:` commands, as a table
    lib/pickers.ts        one config per finder purpose (Switcher.svelte just shows a picker)
    lib/actions.ts        every write goes through here (undoable ones via history.perform)
    lib/daykeys.ts, spankeys.ts   c x dd > X and :defer; wd ww wm
    lib/panes.svelte.ts, Pane.svelte   panes as vim's windows, each its own view and outline; gl
    lib/glance.ts, glancekeys.ts   collapsed glance, the top: its sections, headings, where keys act
    lib/forward.ts        `view` and `outline`: the pane with the keyboard's
    lib/filter.ts         the / filter (stance and words), the preview's other side, history
    pins.ts (shared), lib/pinning.ts   what's pinned where and until when, what's due; P's writes
    lib/pinkeys.ts, pinview.ts   P, :pin, :unpin, ↵ on a pin; the pins view's groups and words
    lib/changes.ts, edit.ts   dd/D/move/stance/yank/undo/capture; editing in place
    lib/signals.ts        what main tells the window (summon, ⌥Tab, yield, captures, status)
    lib/ui.svelte.ts      overlay, flash, focus helpers
    lib/usage.ts, tally.ts   counting a feature where it's used; the view and row, use:tally clicks
    lib/Entry, AnswerLine, Editor, Help, Keys, Rich .svelte; editor.ts (CodeMirror+vim); keys.ts
    lib/md.ts, resize.ts   markdown (kept by text); one ResizeObserver for every row
    lib/mdmode.svelte.ts, mdlive.ts, mdstyle.ts   editing in live preview or plain (:plain);
                          what's hidden where; how it looks (as the rows do)
  src/report/             `pnpm usage` on neutron: the usage report (Node runs it from the source)
  tests/perf/             `pnpm test:perf`: generated year-long logs, timed in Node and headless Chrome
  src/gateway/            the threads gateway (find.ts, go.ts: names to threads, as facts; log.ts:
                          its copy of the hub's log; server.ts, tokens.ts) and client/, the
                          Claude Code hook it serves (standalone files Node runs as TypeScript)
hub/src/                  the sync hub: protocol.ts (shared with the sidebar as
                          @note-agent/hub/protocol), store.ts, http.ts, hub.ts (WebSocket relay)
ops/note-hub.service      systemd user units on neutron (note-hub-dev.service: the sandbox)
scripts/                  redeploy-sidebar.sh, sidebar-diag.sh, cdp.ts (drive a renderer over CDP),
                          check-size.ts (complexity and size limits), dev-hub.sh (the sandbox)
```

- **Reactivity:** model objects are mutated in place, so Svelte views derive plain values that
  read `store.rev`. Always reach the model through `store.model`, never a cached reference: it's
  replaced wholesale on replay.
- **Speed with a long history.** Every view asks again on every new fact, so what's asked must
  be cheap: the model keeps its lists (threads, stack, members, no thread) until a fact that can
  change them, the plans are indexed by entry, and a day's visits are found by halving
  (`src/shared/indexes.test.ts` holds each to the long way). A log of more than 40 rows renders
  only what's in and near view. `pnpm test:perf` times every common key on a year of generated
  use and a heavier log, against a frame (16 ms) per key; `tests/perf/check.ts` compares what a
  long log shows with another commit's.
- **Diagnostics are ambient.**
  - Errors from main, the renderer and native crashes are appended to
    `~/Library/Logs/note-sidebar/errors.jsonl` on photon.
  - A Claude Code hook (`.claude/settings.local.json` → `scripts/sidebar-diag.sh`) puts anything
    new into the agent's context on every prompt.
  - It also reports when the hub service is down, or when the hub has logged errors.
- **Which features get used is counted, on each device, never synced.**
  - Every feature has a name in `src/shared/features.ts`, and every key, command, finder ending,
    shortcut and counted click names one (the type checker and a test keep them in step). Like an
    event type, a name never takes a new meaning: when `:done` came to mean "done for the day",
    finishing a thread kept its own name.
  - Counts are per minute: the feature, how it was reached (a key, an alias, a click), the view
    and the selected row's kind, and whether an agent was driving (`scripts/cdp.ts` marks it).
    Never text, ids, titles, arguments or queries: every field is checked against a closed set,
    or is one short word.
  - They go in `usage/<month>.jsonl` beside `errors.jsonl` (in `SIDEBAR_DATA` when testing), kept
    twelve months. Not in the event log: they're about the app on this device, not about you, and
    they can simply be deleted.
  - `pnpm usage` on neutron (`src/report/`) reads photon's counts with the hub's event log. A
    feature counts as never used only after a week of use since its build first started there,
    and features that need something to act on (dd on a row from yesterday) say whether Today ever had
    it. `pnpm test:behavior` also lists the features its run never uses.

## 5. Machines and dev loop

- **neutron:** Linux, where you develop. It runs the hub (`systemctl --user status note-hub`;
  data in `~/.local/share/note-hub/`) and the sandbox hub (`note-hub-dev`, port 9331, data in
  `~/.local/share/note-hub-dev/`; `scripts/dev-hub.sh reset [--prod]`). Tailscale's HTTPS puts
  both in front of the tailnet (`tailscale serve`: 9430 for prod, 9431 for dev), for the phone.
- **photon:** the user's macOS 26 laptop (arm64), where the app runs.
  - Data lives in `~/Library/Application Support/note-sidebar/`.
  - The launchd label is `com.vinhowe.note-sidebar`, and its log is `/tmp/sidebar.log`.
  - CDP listens on 9334.
- **Network:** both machines are on Tailscale, as `neutron` and `photon`.
- **Deploy:** `scripts/redeploy-sidebar.sh`. It runs rsync, a frozen pnpm install, the native
  build if needed, the bundle build, a launchd restart, then takes a screenshot.
- **Drive the UI:** `node --experimental-strip-types scripts/cdp.ts 9334 eval|keys|type|shot …`,
  run on photon from `~/dev/note-agent` (9333 is the overlay; `--target hud` picks its HUD).
- **photon's login shell is fish.** Send scripts with `ssh photon bash -s <<'R' … R`.
- **Test data:** put `export SIDEBAR_DATA=/tmp/sidebar-test` (plus `SIDEBAR_HUB` for a test hub)
  in photon's `~/.note-sidebar.env`. Remove it afterwards: the real data is the user's.
- **Tests:** `npx vitest run` in `apps/sidebar` (model, undo, timeline, two-device sync against a
  real in-process hub) and in `hub/`. Type check with `npm run typecheck` in `apps/sidebar` and
  `npx tsc -p .` in `hub/` (or `pnpm typecheck` at the root for everything).
- **Lint:** `pnpm lint` at the root: one strict ESLint config for the whole repo
  (`eslint.config.ts`: typescript-eslint's strict and stylistic type-checked sets, Svelte's
  recommended set). Everything is TypeScript; only tool config files are JS.
- **Size limits, as hooks:** `scripts/check-size.ts` (oxlint plus a line counter, ~0.1s per
  edit): complexity 10, 60 code lines per function, depth 4, 4 parameters, 300 code lines per
  file (400 for tests). It runs after every edit and at the end of each turn
  (`.claude/settings.json`) and before every commit (`.githooks/pre-commit`; `pnpm install` sets
  `core.hooksPath`). Only violations new or worse than HEAD fail (HEAD as Prettier would format
  it), so old files never block unrelated fixes: split things up rather than raising a limit.
- **Formatting:** Prettier, applied to staged files when committing (not after every edit).
- **Everything at once:** `pnpm check` (types, lint, format, knip, size, tests; ~8s warm) runs
  before every push (`.githooks/pre-push`).
- **Behavior:** `pnpm test:behavior` drives the built renderer through 419 steps in headless
  Chrome and compares with `tests/behavior/golden.json` (~40s, run on purpose: never a hook).
  `--update` records an intended change; `--against <ref>` compares with another commit live.
- **Properties:** `src/shared/properties.test.ts` (fast-check) holds the two promises that matter
  most over random histories: any arrival order converges, and undo/redo restore exactly
  (`FC_RUNS=20000` to search harder). Also: Today shows each entry in one place at most.
- **Working conventions with this user:**
  - Commit only when asked.
  - Don't take over photon's screen (fullscreen tests, keystrokes into other apps) while the user
    is on it, without asking.
  - Check real behavior on photon before calling something done.

## 6. Status

**Built:** capture into threads (with stance, extra threads, screen capture), the outline with
folds and in-place editing, thread switching, `in` association, undo, the docked strip, panel
behavior, fullscreen handling,
sync with the hub, diagnostics, and Today (day plans with aims, limits filled by focus,
deferral, carry-over, Also, and stepping through days).

**Next, as designed:**
- deadlines with lead time (`:due`), then recurrence and experiments (`:every tue thu`);
- calendar for context (macOS EventKit);
- a count of deferrals, to ask "let it go?" after the third: left out of v1 because a count that
  undo can't put back exactly would be state you can't trust;
- the raw queue with fading and settle;
- re-entry that leads with why (the stance preview and filter are the first part);
- the phone app: voice capture (§3a); habits shown here at Today (the facts are understood, not shown).

**Deliberately punted:**
- Activity tracking (website, app and phone usage measured against focus). It was discussed as
  evidence that would sit inside focus visits, never as entries. The user wants a workflow first.

**Known issues / open questions:**
- An "An object could not be cloned" error appeared once at startup. It hasn't recurred and
  hasn't been root-caused; it's likely a non-cloneable value crossing IPC.
- **Fullscreen return timing:**
  - Coming back from fullscreen still needs confirming with a real exit (green button, ⌃⌘F).
    When the attribute was set remotely, macOS took about 10 seconds to switch Spaces.
  - Apps that cover the screen without their own fullscreen Space aren't detected.
- **The hub has no authentication.** It listens on all interfaces, like the overlay's server on
  9310.
- **Clock skew:** ordering uses each device's clock, so a badly skewed clock can win or lose
  "latest".
