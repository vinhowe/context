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
- **Title and notes:** a thread's first line is its title, and the rest is its notes.
- **Promotion and collapse are free.** A capture you keep adding to becomes a thread. A resolved
  thread collapses to a line.

### `in` is loose, many-to-many, and cheap

- **Many-to-many:** an entry, or a thread, can be in any number of threads.
- **Not a tree:** there's no primary parent and no "child wins" rule. Filing into many threads is
  encouraged, and associating things should feel low-cost.
- **A thread reads as written until you put it in your order** (`src/shared/threadorder.ts`; the
  user, 2026-11-08: reorderable, "like all threads"). `J` `K` move an entry among its rows, and
  `order {thread, order}` says the whole order, the latest standing; entries it doesn't name
  (written or filed in since) follow it as written, so what's new is still at the end. An
  arranged thread isn't a timeline: no day or sitting dividers, nor time spent, among its rows,
  and a "your order" chip in the header says so. `:bytime` (an empty order) puts it back as
  written. Each thread has its own order, so an entry in two threads has a place in each; a
  filter and Today's log stay as written, being about when.
- **No bidirectional "with" relation.** Mirroring two threads into each other amounts to a
  reversible merge, which can be explored separately if it's ever needed.
- **Root view:** the zoomed-out view, "Today", is the day's own thread (the user, 2026-11-10:
  "Today should be a full featured thread"): its Plan, with yesterday's lines not done offered
  after it, and what's done. Nothing else is there: what's suggested, what's due and asking,
  pins due and what else got time went with it. **The day's log** (`gL`), everything written
  that day from every thread and none, in the order it was written, with chips for its threads,
  is a part of the day of its own, as the week and the month are (`today.ts`). Any day reads the
  same way (`[` `]`).
- **The threads view** (`gt`, `:threads`, or "N in no thread"), over the day you were on (`c`
  there plans for it; `q` or `gt` comes back), has the threads in two ways that keep `in`'s
  many-to-many shape without a tree:
  - **Recent**, by attention: what had your attention today (been in, written or edited in,
    planned, pinned), then the threads still *held*, 5 to 15 of them. Making a thread costs
    nothing and nothing ever needs closing: each holds its place by how often you've come back
    to it, a day you made it, wrote or edited in it, filed a thread in it, planned it or pinned
    there (being in it, and a task's time, put it in view that day only, so an app you spend
    time in doesn't climb). One come back to on one day is held a day past the last time; on n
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

### Tasks: the pedals

- **Two pedals, F13 and F16, as reflexes.** A task is a stretch of attention, named or not, in a
  thread or not; one is current, or none. F13 starts one. F16 opens a box to pick an earlier one
  to go back to, the last one first and chosen (↵), or, pressed again while it's open, leaves
  tasks altogether ("untasked"). Not a stack: a quick detour you never closed doesn't become
  where "back" goes; going back is choosing, and the last task is a keypress away. Without the
  pedals, right ⌥ tapped once on its own is F16 (the picker starts a new task by the name typed,
  so it covers F13 too; `main/keytaps.ts`).
- **F13 opens a box to name the task**, a panel at the bottom of the screen above the bubbles,
  in the sidebar's look (its finder's popover, Inter), the screen left in view (`main/box.ts`);
  pressed again while it's open, it closes and the task stays unnamed. It lists the earlier tasks
  too: going back to one instead drops the new one, and typing a name a task already has chooses
  that task. Both boxes forgive slips ("episem" finds "eipsem"), and ⌘⌫ drops a task that was a
  mistake. A task left unnamed that counted under ten seconds isn't listed anywhere.
  **A named task is a thread** (`lib/taskthreads.ts`): naming one finds the live thread called
  that (case aside) or makes one, so making a thread is as cheap as naming a task, and the hold
  (`held.ts`) keeps one you never write in from crowding the views. The boxes list each thread
  once, by its latest time (the 30 latest tasks), then every other thread, so typing reaches any
  of them (picked, back to its latest task, or a task begins in it); `i` on a task's line in the
  log names it, or names it again, in the same box with nothing to pick instead. A
  task named before names were threads becomes one as you go back to it. **The sidebar and
  the task move apart** (`lib/taskfollow.svelte.ts`, the user's call on 2026-10-15: following moved
  the sidebar under you while reading and writing): the sidebar moves only when you move it, and
  looking at a thread never changes the task. **Seen and vouched for** (`docs/the-model.md`): a
  visit is the thread open in the sidebar while it has the keyboard, and no longer (`lib/seen.ts`:
  giving the keyboard up is an `unfocus` said as a `yield`, and the sidebar stays where it is); a
  start, a pedal, the
  box and a message to Claude (the gateway writes it as a task switch) are vouched for and last
  until the next switch or going away. A visit has the clock alone while it lasts. What you write
  goes where you are (the task's thread isn't offered: the sidebar doesn't follow the task, so it
  would be under the box nearly everywhere). At Today an unnamed task's
  first entry names it by its first words and starts its thread (unless its chip's × sends it to
  no thread, the task left unnamed). **Parents, after the fact** (`lib/parents.ts`): `F` puts a thread in another
  from wherever it's shown (a thread row at Today or in the threads view, or several in a `V`
  run, in one undo), and lists first what it's in, then where its tasks began, the likeliest
  parents. No timing
  anywhere: whether a box is open (or on its way) is all a press needs.
- **Facts:** `task` (its color, and the thread you were in), `back` (to a task, or with none,
  out of tasks), `name` (the thread that names it; one named before that is an entry, not in No
  thread), `drop` (out
  of every view). Navigation, so undo leaves them alone (`tasks.ts`).
- **In view while the sidebar is docked** (`main/border.ts`; hidden or undocked, they're put
  away with it, and windows get the room back): along the bottom, the last four tasks in bubbles, then the current one ("No task" with
  none): dark glass pills with each task's color as a dot, the current one filled and glowing.
  Hovering a bubble shows its top windows in a card above it; clicking an
  earlier one goes back to it, and right-clicking one names it. When a task stops being current,
  its card rises from its bubble for 4s: how long it counted, its top windows, and (unnamed) how
  to name it. (No border around the screen any more: the user dropped it. No screenshots either:
  the user had the task screenshots and their replays removed on 2026-10-16, and what they'd kept
  deleted.) While the Dock is up, the bubbles step aside,
  keeping their room (`main/dock.ts`). A task is called by its name,
  else the window most in front while it was current ("Xcode, Context"), else when it was
  ("10:40, 7m") (`taskwords.ts`). Each task's color is apart from the last six tasks'.
- **Something waiting on you** (`src/shared/waits.ts`, the-model.md): `wait {from, thread, for:
  news | null, about?}`, the latest per `from` standing; going to its thread (a visit, or a switch
  to one of its tasks) ends it, and half a day lapses it. A watched page that changed says so
  (Context, `about` the entry saying what). Its thread's latest task (or the thread itself, never
  yet a task) moves next to the current one in the bubbles, a pill like the rest that bounces until
  you go, with how long it's waited, muted ("4m") (the user's word: the bounce is the emphasis,
  nothing more). While you're on it (its task current, no look at an app going on, no visit to
  another thread: waits.ts onIt) it doesn't call you. Clicking one goes to it, and the pedals'
  picker lists the waiting first (chosen, so F16 then Enter goes there): "waiting 4m", or what its
  entry says ("Example streams changed"). It counts no time and moves no task by itself. (Claude Code
  sessions said they waited on you too, from the thread hook's Stop and Notification, until the
  user dropped it on 2026-10-21; those facts were taken out of the log.)
- **Looks** (`src/shared/looks.ts`; Context, the Chrome extension, `packages/context`): time spent
  on X, YouTube, Instagram, LinkedIn and Hacker News, seen without asking: the tab in front
  (visible, Chrome the key window) with something happening, input or a video playing; 30s of
  nothing, or out of sight, ends it, and back within 30s it goes on. `look {id, app, from, to}`,
  said as it starts, every minute and as it ends, straight to the hub; apps named as the phone's
  breaks name them, never threads. A break is time planned for an app, a look time spent (the user's
  breaks are seconds long and never planned). Counted as seen, like a visit (counted.ts, the mobile
  session's). The gate's questions went: they'd become the same taps every time.
- **In Today's log** (`tasklog.ts`), each stretch a task was current that day sits where it began
  among what was written (under ten seconds left out; one task's stretches one after another are
  one line). Several together fold into one line, "12 tasks 14:12–16:21, desktop sidebar 36m,
  …", opened with a click or zR.
- **Taken from every app** by an event tap on a thread of its own (`native/pedals.m`), so main
  stalling never holds up the keyboard. The pedal taps its key (it can't say when it's let go),
  so only presses count.
- **What was in front, kept on this Mac only** (never synced: private, and a lot): the front app
  and window title every 2s, written when they change, a file a day, 90 days
  (`main/attention.ts`). Tasks are tied to it by time: each task keeps its stretches as the
  current one. The picker shows the chosen task's top windows on a line under the list.
- **Room for the bubbles:** while docked, other windows stop 40px short of the bottom of the
  work area (`native/wm_enforce.m` pulls their bottom edge up, or lifts them).
- **Next:** a summary when a task closes (its top windows, and a cue to name it); the day's
  tasks at Today.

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
- **Viewing and being in are different.** With focus tracking on, going to a thread while the
  sidebar has the keyboard records a focus (a visit), and giving the keyboard up ends it. With it
  off, browsing only changes the view, and `t` records a focus by hand. ⌥Tab and `-` walk the
  threads looked at on this device (`viewed.svelte.ts`), not the log's focus stack.
- **Tracking is itself an event** (`track`), so it's on or off on every device at once.
- **Visits** (spans of time in a thread) are derived from focus events and shown in that thread's
  log ("Focused for 38m, then Exercise"); a run of them with nothing written between, on one day,
  is one line ("Focused 5 times, 52m in all") that a click opens (`focusruns.svelte.ts`).
- **Away rule.** After 30+ minutes idle, asleep or locked, or with the app not running (detected
  by a heartbeat), you leave the thread and the task you were on (back to none), both stamped
  with when you actually went away; nothing restarts them, the next pedal, focus or start does.
  A machine sitting idle only ends a focus, or a task, that *that* machine began
  (`main/leaving.ts`): a task started on the phone runs on while the laptop is shut.

### Plans: the day is a view, not a container

- **The top view is Today.** Nothing moves into a day; a day is a set of choices about entries
  that live where they always do. Today shows one part of the day at a time (`view.part`): the
  day's own, its *Plan* (what's still to do; no heading, since the header says the day and its
  budget, and the day's notes are at the top), *From yesterday* (yesterday's lines not done,
  folded: an offer to borrow, finish or let go, gone the day after: nothing carries over,
  `yesterday.ts`) and *Done* (folded until it's opened); the week's or the month's buffer
  (below); or the day's log (`gL`; `gL` again or `q` back), a timeline of what was written, the
  stretches of attention among them, and what of the plan was done, where it happened
  (`happened.ts`). What's on the day is written onto it (a new line, `o` `O` `p`, or the entry
  box, which at Today writes onto the part on screen), not chosen from a list: the choosing line
  and C's finder went with the morning ritual, never used (the user, 2026-11-05), and Suggested,
  Time to start, Also and Pins due with the day becoming a thread (2026-11-10); a name written
  there is what's called that first (`plannable.ts`: what needs a start, what's due soon, what's
  up today, what's been planned lately, what's unsorted, then the threads).
- **Panes, as vim's windows** (`lib/panes.svelte.ts`; the user, 2026-11-10: "thread splits should
  be possible … the multi pane navigation situation should be very fast and vim like"). Side by
  side, each a thread or a part of a day, one with the keyboard: that one is the live view (the
  one `view` and outline, so every key works as ever), and the others show their name, notes and
  rows (`PanePreview.svelte`) until you move in, keeping the row you had selected. `⌃w v` splits,
  `⌃w h` `⌃w l` (`⌃h` `⌃l`), `⌃w w`, `⌃w p` (back), `⌃w t` `⌃w b` move, `⌃w c` closes, `⌃w o` keeps one,
  each also with ⌃ held, as vim takes them (the user: "shift w is a pain after ctrl w"). With more than
  one, the window opens out at once over the screen beside the strip, each pane the strip's width, the one
  you're in kept at the edge for as long as it can be (`panecolumns.ts`), and the strip stays as
  it was (`main/wm.ts` `widened`; the user: "widen but don't change the footprint … it stays on
  top temporarily"). **Glance** (`gl`) is hardcoded, not a spec yet (the user didn't want to
  commit to one): the month, the week, today, tomorrow and the day after; `gl` again leaves the
  one you're in.
- **Not everything is a pursuit.** Writing in a thread doesn't make it something to plan: the
  user writes in threads they don't pursue (a running note on X, a list). Threads are for planning
  unless you say; `+` keeps one out (`open {entry, on: false}`: a thread, not open, no outcome
  said); `+` again, or :open, puts it back. Shown as "not
  for planning", with a dashed circle (`openkeys.ts`, `ThreadTitle.svelte`).
- **Nothing is buried:** under Today's title, a summary line names each section and how much is
  in it (a click goes there). Each heading is a line j/k stop on (`headings.ts`); `}` and `{` go
  from heading to heading; on a heading `h`, `za` or ↵ fold the section to its heading and count
  and `l` opens it (`zf` from anywhere in it, `zR` opens them all), kept per device
  (`sections.svelte.ts`, `sectionkeys.ts`).
- **Facts, per entry and day, latest wins:** `commit {entry, day, limit?, at?, aim?, part?,
  app?, into?}`, `decline` ("not that day", for a suggestion), `uncommit {off?}`, `mark {outcome:
  done | skipped | null, at?, early?}`, and `schedule {entry, opens}` (put off until a day; null
  ends the wait). Working on a row: it runs while a task named by it is current (W11, tasks are
  the only tracking: `task`, `back {alongside?}` and `leave`, each with an `at`; `r` and `R` in
  `lib/starts.ts`), and `estimate {entry, day, left, at}` says what's left of it
  (`src/shared/work.ts`). A day is a local date stored as written, so changing time zones can't move a
  plan, and it starts at 4am.
- **In order and in time** (`arrange.ts`): `arrange {day, order}` is a day's plan in order, as the
  phone lays it out; the Plan here follows it, and what's planned since follows that. `divide
  {from, morning, afternoon, evening, end}` says where the parts of the day start, from that day
  on, so a change never moves an earlier day. A commit can say its `part` of the day. Time for an
  app (a break) is history: only the phone's unlock sheet opens an app now, and a break is never on
  a day (the user, 2026-11-05: "drop :break"). `break` and `unbreak`, and commits with an `app`
  (an entry of its own, in no thread's log), stay in the log and are read by nothing. Rows planned alongside (W10, `docs/working-on-the-plan.md`): a commit's `with` names
  the row it's with, and they're laid out together where it starts, sharing the clock
  (`src/shared/together.ts`); in the Plan each shows indented under it, "with Blog" in its
  details, no time of its own. `:with <row>` makes it (`lib/withkeys.ts`), `J`/`K` on the first
  move the group and on another take it out, and `r` on any starts them all (`lib/alongside.ts`).
  `mark`'s `at` is when it was done and `early` that it was ahead of its time; `uncommit`'s `off` is taken off to come back to (the phone's Taken
  off). `c` here keeps what its line can't say (part, app, into).
- **Limits are bounded bets, filled by focus.** A commitment's limit fills from the time spent
  focused in the thread that day; past it, the thread's chip and its row in the Plan turn amber, nothing
  blocked. This is where
  focus tracking first pays off without any new habit.
- **Every live concern gets a credible plan, not a deadline** (principle 3): `>` puts something
  off until a day, with the reason written into it as an entry.
- **The day, the week and the month, each a buffer** (`src/shared/buffers.ts`, `spans.ts`,
  docs/intentions.md; the user, 2026-11-08: "buffers … These shouldn't have anything by default.
  It should be super easy to move things between them … basically free text"). Three parts of
  any day, one on screen at a time at Today: *This month*, *This week* and the Plan. Each is a buffer: a thread
  for its period, made (`buffer {thread, span, of}`, with its thread's `create`) the first time
  anything's written in it, so none exists by default and each period keeps its own. Its notes are
  free text, shown under its heading and written there with `b` (`lib/buffernotes.ts`); what's
  filed in it is its queue, in your order (`J` `K`, as in a thread). The day's queue is the Plan
  itself (`commit`): only its notes are in its thread. A buffer is in no list of threads (not the
  threads view, the finders, nor a row's other threads): it's reached from Today, by its day. The
  phone reads and files a week's aims in its buffer too (`intend`, its aims until then, is in the
  log and read by nothing). A new line opens among a list's rows as vim opens one
  (`NewLine.svelte`, `lib/linekeys.ts`; the user, 2026-11-09, of the add lines that were there
  before: "the whole ui sucks"): `o` under the selected row, `O` above it, on the heading first,
  `p` at the list's end; it's one line of vim, ↵ in insert mode puts it there and opens the next under it (in normal
  mode ↵ is nothing), and
  where it was is where the new row goes (the day's `arrange`, or the buffer's `order`). It takes
  free text, the words as written, a new entry on that list: nothing read out of
  them (`lib/spanlines.ts`; `:today` still reads names and lengths). `wd` `ww` `wm` move the
  selected row, or a run chosen by `V`, to the day, the week or the month: off where it was, on
  where it goes, one undo (`lib/spankeys.ts`); on a line from yesterday, moving it lets it go
  there; on any other row (a thread's entry) it's only put on, and stays in its thread too. `dd`
  takes a row off its list; `x` on the week's or month's says it isn't something to tick. A
  week's row says how many of the lines filed under it that week are done. On Sunday evening, while the week has nothing on it, a line under its heading asks (`weekAsks`:
  the phone pings, never this).
- **A day's line is plain until it's made a to-do** (`src/shared/todos.ts`; the user, 2026-11-08:
  "make it so that today isn't by default x-able … some of them can be made tickable. But by
  default plain"). `C` toggles `todo {entry, on}` (per entry, the latest stands). Only a to-do
  shows a circle, is ticked by `x` at Today (on a plain line `x` says `C` makes it one), and
  counts in the header's "2 of 4 done". A habit is ticked as ever, a line already marked that day
  stays as marked, and a plain line on a day gone by isn't said to be "not done". In a thread, `x`
  crosses off as before.
- **Nothing carries over; yesterday is offered** (`src/shared/yesterday.ts`, docs/intentions.md;
  held to `yesterday.cases.json`, which the phone reads too). A line is what its day is about, so
  it ends with its day (the user, 2026-11-05: "they shouldn't pile over"). Yesterday's lines still
  open are offered under *From yesterday*, after the Plan and folded until it's opened; derived,
  never written, and ignored they're gone the day after. `c` on one borrows it (on today, keeping
  nothing from its own day); `x` puts it on today, done; `dd` lets it go (a `decline` today), as
  does `dd` on a line on today's plan that would otherwise be offered back. A challenge there is
  answered (`X`) for yesterday. In a thread, `p` is the entry box
  saying on today.
- **Each entry shows in one place at most** in Today (By area aside: it's the whole structure),
  and each suggestion says why it's there. Things waiting for later days leave Recent,
  with a line saying how many.
- **What was meant, and what happened.** A commitment can have an *aim*: the words after `c`'s
  details ("45m outline the first three sections") become an ordinary entry in the thread, and
  the commit points at it. Nothing about the entry is special; editing it edits the aim. What
  actually happened is derived, never declared: *wrote* is what you wrote in the thread that day.
  `X` (`:done <words>`) marks done and writes what happened into the thread in one step, so it
  becomes that day's *wrote*.
- **The Plan in time.** On today and later days the Plan is the day as the phone lays it out
  (`docs/day-order-cases.md`; `src/shared/daytime.ts`, `dayrows.ts`, held to the phone's own
  rules by the cases it records): in time order, each row with how long it is, and the time it's
  fixed at or the part of the day it waits for, if it has one ("4h"; "15:00", "1h"), not where a
  flexible row would start (only where it lands if you start now: it moves with the clock, and the
  order says what comes when), and a time that passed. Today, it's what's still to do: what's
  done folds under *Done* below it, folded until it's opened,
  where `r` keeps a row going (not done after all, and running again). No headings for the parts
  of the day, nor a line for now: the user found them clutter. It's a budget, not a schedule
  (`docs/working-on-the-plan.md`, `src/shared/working.ts`): beside the Plan's heading, "6h
  planned, 4h of the day left", amber when that's more; above a time with more planned before it
  than there's time for, "Before Lunch: 3h planned, 1h until 12:00", in amber; only a time runs
  into anything ("runs into Gym by 15m"). A row started on the phone says "running", and one
  worked on what's left of it, "1h left (of 4h)" (or "20m over"): what's left is said, never just
  measured. Here too: `r` runs the selected row (switching), `R` runs it alongside, `r` on what's
  running stops it, and `c` on a row worked on opens `:left` (`lib/runkeys.ts`); what's running
  shows in a strip under the header wherever you are, until when each would end and a bar
  filling toward it (`RunningStrip.svelte`), as the phone's Live Activity shows it. A list, not a drawn calendar: the strip is text,
  as the phone's Day is a plain list. `J` and `K` move a row (`arrange`), clearing a time it
  had or a part of the day it couldn't keep (M1); `c` says a part of the day too. A day gone by
  stays a record.
- **Any day.** `[` and `]` step Today through days. A past day is a record (plan with outcomes,
  aims, what you wrote, where unsettled things moved to); a future day is for planning ahead. The keys act on the day you're looking at.
- **One "done":** `x` is done for the day; `:finish` resolves a thread for good.
- The rules live in `src/shared/plan.ts` (pure queries over the model, given the day), what a
  day actually held in `record.ts` (time per thread, what was written, where things moved), aims
  in `aim.ts`; the keys append small batches (`lib/planning.ts`), each one undo.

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
  there nothing of the screen is kept: no window history, time that doesn't
  count, as with the pedal box open (`main/holds.ts`). The sidebar itself is never in any
  screenshot or screen share (content protection), private or not. The page marks itself
  (`<html data-private>`), and the tools that look at it refuse: `scripts/cdp.ts` takes no
  screenshot and evaluates nothing (so the deploy's screenshot is skipped too).
- **A change, not navigation:** undo puts it back; `:private` again ends it.

### No hidden state

The user's principle, applied repeatedly:
- **Anything that changes behavior should be readable somewhere.** That's why focus visits
  appear in the log, why tracking is an event rather than a local setting, and why sync status
  sits in the mode line.
- **When something is derived, the facts behind it are still recorded.**

### Event log rules

- **One append-only JSONL log per device is the source of truth.** Everything else is rebuilt
  from it.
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
- **Devices push their own events until the hub acknowledges them.** What's still waiting is in
  `sync.json` and survives restarts.
- **Offline is normal.** Writes wait, and reconnecting retries with backoff, immediately on wake.
- **One order everywhere.** Every device applies events by `at`, then `device`, then the order
  that device made them in (`src/shared/timeline.ts`). An event that arrives late triggers a
  replay of the projection, so every device converges. Later facts win: the latest focus, the
  latest edit.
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
  log is started again, as the sandbox is on purpose (empty, or as a copy of prod): a device on
  dev that hears a new name throws its dev copy away and takes the new log. Prod's copy is never
  thrown away: a new name there stops sync and says so.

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
  over the fullscreen app.
- **Notification banners:** macOS draws them over the top of the sidebar. What's in it starts below
  any banner over it, the strip staying its own color above, and goes back when they go
  (Notification Center's banners are read through Accessibility, `native/banners.m`), while you're
  using it too: a banner never covers what you're working in (the user's call, 2026-10-21). The open Notification Center panel isn't a
  banner: it covers the sidebar like anything else.
- **`H` hides it entirely** and stops window management. Right ⌘ twice brings it back.
- **Keyboard:** right ⌘, tapped twice on its own, is the one global trigger: the sidebar takes the
  keyboard, on the outline (or an edit left open); `o` writes (Siri's by default: give Siri another; without Accessibility, it's ⌥Space). ⇧Esc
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
  - ⌥Tab: a stack in focus order (with focus tracking off, in the order you looked at threads on
    this device, since nothing is recorded);
  - Space: a fuzzy finder;
  - ⌃6: the previous thread;
  - `-`: back;
  - `_`: up to a thread this one is in;
  - `F`: change which threads this one is in;
  - `N`: a new thread inside this one.
- **Filing:** `f` files an entry into another thread too, `m` moves it, `dd` removes it from this
  thread, and `D` deletes it.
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
- **Long entries** are capped with a fade and expand in place.
- **Times** appear only where a sitting starts: a new day (in the day heading), or 30+ minutes
  after the last entry or visit. Within a sitting, order says enough. The selected row (or the
  one under the mouse) shows its own time at the right. No time column.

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
    timeline.ts           canonical ordering, replay when an event arrives late
    plan.ts               day plans and what's waiting; Today's sections as queries; 4am days
    yesterday.ts          yesterday's lines not done, offered on today (yesterday.cases.json)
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
    away.ts               the away rule (idle, sleep, app not running)
    ipc.ts                main's side of the contract
    store.ts              EventLog: the JSONL file + timeline; append (local) / ingest (remote)
    sync.ts, sync-assets.ts  SyncClient: push/ack, pull by seq, backoff, status; screenshots
    server.ts             dev or prod: where this Mac's log is, which hub, :dev/:prod
    capture.ts, diag.ts, crash-report.ts, files.ts (atomic writes), wm.ts
    usage.ts              this device's usage counts: monthly files, a line per start
  src/preload/index.ts    the window.sidebar API, typed by $shared/ipc
  src/renderer/src/       Svelte 5 (runes)
    App.svelte            layout, overlays, wiring to main
    lib/store.svelte.ts   the renderer's timeline; `rev` is the one reactive signal
    lib/view.svelte.ts    what's on screen vs. the thread you're in; derived lists; moving around
    lib/outline.ts, selection.svelte.ts   rows, focus marks, day/section headings; folds, selection
    lib/inview.svelte.ts, span.ts   a long log renders only the rows in and near view
    lib/today.ts          any day's lists and sections (each entry once) and how its rows read
    lib/Outline, FocusMark, Header, Composer, MentionPicker, ModeLine, CommandLine .svelte
    lib/compose.svelte.ts, mention.svelte.ts   the entry box and the # picker's state
    lib/bindings.ts       normal-mode keys;  lib/commands.ts  the `:` commands, as a table
    lib/pickers.ts        one config per finder purpose (Switcher.svelte just shows a picker)
    lib/actions.ts        every write goes through here (undoable ones via history.perform)
    lib/planning.ts       the plan keys' writes: commit, done, off/not that day/skip, defer
    lib/dayplan.ts, planmove.ts   the Plan in time (times, clashes, part headings, now); J and K
    lib/plankeys.ts, plantext.ts   c x dd > and :commit/:defer; how the day reads on screen
    lib/filter.ts         the / filter (stance and words), the preview's other side, history
    pins.ts (shared), lib/pinning.ts   what's pinned where and until when, what's due; P's writes
    lib/pinkeys.ts, pinview.ts   P, :pin, :unpin, ↵ on a pin; the pins view's groups and words
    lib/changes.ts, edit.ts   dd/D/move/stance/yank/undo/capture; editing in place
    lib/signals.ts        what main tells the window (summon, ⌥Tab, yield, captures, status)
    lib/ui.svelte.ts      overlay, flash, focus helpers
    lib/usage.ts, tally.ts   counting a feature where it's used; the view and row, use:tally clicks
    lib/Entry, DayLines, Editor, Help, Keys, Rich .svelte; editor.ts (CodeMirror+vim); keys.ts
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
  `SIDEBAR_AWAY_MS=60000` shortens the away rule's 30 minutes for testing it; the rule says what
  it decided (and why) in `/tmp/sidebar.log` as `[away] …` lines.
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
folds and in-place editing, thread switching, `in` association, focus tracking with visits in
the log, undo, idle and away handling, the docked strip, panel behavior, fullscreen handling,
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
- **Noisy visits:** brief focus visits (seconds long, from browsing with tracking on) clutter
  thread logs. Quick returns within 2 minutes merge, but a filter for very short visits may be
  needed.
