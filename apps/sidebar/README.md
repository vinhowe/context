# sidebar (desktop prototype)

A docked, vim-first threads sidebar. Separate from `apps/overlay` (own name, data, launchd label,
CDP port) so both run side by side. For why it's shaped this way, read [DESIGN.md](DESIGN.md) first.

## Model

One append-only log, `events.jsonl`, in `~/Library/Application Support/note-sidebar/`. Override
the location with `SIDEBAR_DATA`. Everything else is a projection of that log
(`src/shared/model.ts`), which main and the renderer each replay.

- **Events** are present tense: `create edit file unfile restance open resolve focus unfocus
  delete restore track`, for day plans `commit decline uncommit mark schedule`, and for pins
  `pin unpin`.
  - Each carries `{id, type, v, at, actor, device, data}`.
  - Readers skip anything they don't recognize.
- **Threads.** A thread is an entry that has entries filed into it, or that was opened or
  focused.
  - Its first line is the title and the rest is its notes.
  - The focus stack (most recently used first) comes from `focus` events.
- **Images** are stored under `assets/<sha256>.<ext>` and served as `asset://<sha>.<ext>`.
- **Focus is the person's**, not the device's: a focus from any device moves you, and focus
  tracking (`track`) is on or off everywhere at once. Time spent in a thread shows in its log.
- **Today** is the top view: this month's and this week's lines, then today's plan: three
  buffers, empty until you put something on them, each with free-text notes under its heading
  (`b`), and `wd` `ww` `wm` move a row between them (a week's row
  says how many of the lines under it that week are done), then yesterday's lines not done offered after it under
  *From yesterday* (folded; ignored, they're gone tomorrow), what's still to do (`2 of 4 done` in the
  header), what's due and asking under *Time to start*, what's done of the plan under *Done*, folded until it's opened, pins due, then the day's log as a timeline: what was written,
  the stretches of attention, and what was done of the plan, where each
  happened (`Breakfast done 9:40`). The threads view (`gt`) has the unfinished threads twice over,
  and the entries in no thread. *Recent* is by attention: what had your attention today, then the
  threads still held, the longest held first, at least 5 and at most 15. A thread holds its place
  by how often you've come back to it (writing or editing in it, a plan, a pin; not just being in
  it): a one-off fades the next day, one you've come back to on many days holds for weeks. Nothing
  needs closing. Each names the areas it's in (the biggest first, two at most then "+N"; a click
  on one goes in). A thread with one parent, also in Recent, shows under it instead, and so on up;
  the parent shows once, where the newest of them is. *By area* is by structure: an area is a
  thread in no other (or, where threads hold each other with nothing above them, each of that
  loop), and its fold holds the threads inside it, newest first; one filed in several shows under
  each, marked "also in …". Areas with nothing in 60 days fold into one line, "N quiet threads".
  By area always lists every area, whatever shows above it too (it's the whole structure);
  otherwise each entry shows once among Today's rows, earlier sections winning. Anything put off
  until a later day is left out of Recent, and says so (`2 waiting for later days`). A day starts
  at 4am. A limit on a commitment fills with time focused in the thread; past it, the mode line
  says so. A commitment's aim (what done means that day) is an ordinary entry in it, shown under
  the row with the latest thing written in it that day.
- **Coming up** (today, under Suggested): what the school's Canvas says is due in the next two
  weeks, one line per course (`CS 401`, `3 in 2 weeks`, `next due Mon (2)`); `l` opens it onto
  its items, each with when it's due. An item is Canvas's until you act on it: `c`, `>`, `r`, `x`
  (or filing it, `F` `f` `m`) takes it up first, as an entry of yours in a thread for its course,
  with a link to it on Canvas, then does what you pressed (one undo for the taking). `↵` on an
  item opens it on Canvas; `dd` on a course's line mutes the course. A row of yours from Canvas
  says when it's due wherever it shows, in amber once your plan for it no longer fits (planned or
  put off past it). Submitted, or done here, it leaves. The Canvas sync writes what Canvas says
  (docs/canvas.md); nothing of yours is ever made or changed by it.
- **Pins:** an entry, as filed in a thread, held up as part of what that thread means to you now
  (`P`). A pin has a term, a week unless you say otherwise (`always` is allowed); when it ends
  the pin is due, still pinned, and Today's *Pins due* asks for it to be renewed (rewritten
  first, if you like) or unpinned. Nothing drops out by itself. A pinned entry shows a pin in
  that thread (amber when due), `g'` lists every pin by stance, `"` filters to the pins here and
  inside, and the stance preview shows pins first.
- **Any day:** `[` and `]` move to the day before or after. A day gone by is its record: the plan
  with outcomes (`moved to Sat`, `not done`) and Also. A later day shows its plan, what opens by
  then, and everything else.

## Sync

Every device keeps its own full log and syncs it through the hub on neutron (`hub/`, systemd
unit `ops/note-hub.service`, `ws://neutron:9330/sync`).

- This device's events are pushed until the hub acknowledges them; the ones still waiting are
  listed in `sync.json` next to the log, and survive restarts. Offline works: they wait.
- Everything else comes down, is added to the local log, and updates the window like any
  other event. Images travel with the entries that use them.
- Every device applies events in one order (time, then device, then the order made), so one
  arriving late replays the projection and all devices end up showing the same thing
  (`src/shared/timeline.ts`).
- `SIDEBAR_HUB` points elsewhere. With `SIDEBAR_DATA` set, sync is off unless `SIDEBAR_HUB` is
  set too, so test data never reaches the real hub.
- The mode line shows a cloud: dim when synced, with a count while sending, amber when offline.
- While the sidebar has the keyboard, a frame runs round the whole window; without it, the mode line
  says how to come back (right ⌘⌘).
- **Dev and prod.** `:dev` starts the sidebar again on the sandbox hub (`ops/note-hub-dev.service`,
  `ws://neutron:9331/sync`), with a copy of the log of its own in `dev/` beside the real one (and
  its own usage counts and window history); `:prod` goes back. Nothing moves between
  them, and the mode line says "dev" all the while. The choice is this Mac's (`server.json`).
  On neutron, `scripts/dev-hub.sh reset` starts the sandbox again empty, `reset --prod` as a copy
  of the real log. The hub names its log (`hub.json`), so devices on dev notice a reset: the
  sidebar throws its dev copy away and starts again with the new one. Prod's copy is never thrown
  away: if the real hub ever names another log, sync stops and says so.
- Both hubs are also behind Tailscale's HTTPS (`https://neutron.tailnet.ts.net:9430`, `:9431`
  for dev), which is how the phone reaches them.

## Window management (`native/wm.m`)

While docked, the sidebar owns a strip at one edge of the work area. Every other app's standard
windows are kept out of it using the Accessibility API:

- **Shrink or slide.** A window overlapping the strip is shrunk. If shrinking would squash it, or
  the app refuses the size, it slides out whole instead.
- **Drags.** Enforcement waits for mouse-up, so drags and resizes are never fought mid-gesture.
- **Restore.** Floating it (or quitting / SIGTERM) restores the windows it moved, unless you've
  moved them since.
- **Permission.** Requires Accessibility for Electron. Without it the sidebar still works; it just
  can't move other windows (the mode line shows `AX off`).

## Keys

Press `?` in the sidebar for the full list, and type to search it (`pin`, `day`, `dd`; every word must match, fuzzily as the `/` filter's words do, or `=word` exactly). Esc closes it.

### Global

| Key | Action |
|---|---|
| right ⌘ twice | the sidebar takes the keyboard, from anywhere: the outline, or an edit you left open (`o` writes) |
| ⇧Esc | back to your app from anywhere in the sidebar (any editor, any mode) |
| ⌥Tab | switch thread: hold ⌥, release to go. The threads you were last in; with focus tracking off, the ones you last looked at |
| F13 (pedal) | starting something else: a new task, current from the moment it's pressed (focus tracking turns on with it), and a box at the bottom of the screen to name it (↵: the thread called that, or a new one, since a named task is a thread; Esc, or the pedal again while it's open, leaves it unnamed), or ↑ to go back to an earlier task instead (the new one is dropped). The sidebar doesn't follow the task, and looking at a thread doesn't change it: each moves only when you move it (a pedal, the box or Claude's hook moves the task). At Today, the first thing you write in an unnamed task names it and starts its thread. Taken from every app. |
| F16 (pedal), or right ⌥ once | back: a box to pick an earlier task, the last one first and chosen (↵) unless something waits on you somewhere (then those first, the longest waiting chosen), each thread once (its 30 latest tasks), then every other thread, so typing finds any of them (picked: back to its latest task, or a task begun in it), type to narrow, ranked as the finder ranks (word starts and letters together first, a name ahead of a window's title, slips forgiven last), or start a new one by the name typed (⇧↵ always does); ⌘⌫ drops a task that was a mistake; pressed again while it's open, out of tasks altogether. The last four tasks show in bubbles along the bottom, then any something waits on you in, a Claude session or a watched page (bouncing until you go; click to go), then the current one, filled with its color. |
| ⌥S | capture a screen region into the current thread |
| drop a link | anywhere on the sidebar: into the entry box (at the cursor if you're writing, else at the end), which takes the keyboard |
| ⌘V a link | in an entry box or editor: in it goes, and once its page's title arrives it becomes `[Title](link)` (if it's still there untouched); over selected text, that text becomes the link. Links in entries show their site's icon. |
| ⌥P | dock to the screen's side / float (also `:dock`, `:float`) |
| ⌥⇧P | hide / bring back. Hidden: off screen, and other windows get their space back. Right ⌘ twice also brings it back. (In the sidebar: `H` or `:hide`.) |

### In the sidebar

The log is an outline. Threads inside the one you're viewing are folds you can open in place.

| Keys | Action |
|---|---|
| `Space` or `;` | find or create a thread |
| `⌃6` | previous thread |
| `N` | new thread inside this one (also `:sub name`) |
| `S` | split the selected entry off into a thread of its own, and go in: named by its first words (like Discord's threads; edit the title like any thread's), filed where it was (the thread it's shown in; at Today, the one thread it's in), and it moves in. With a run chosen by `V`, all of them, named by the first. One undo. |
| `V` | start a run of rows for `S` (entries) or `F` (threads) at the selected one: `j`/`k` stretch it, `Esc` (or any other key) lets it go. The mode line says VISUAL. |
| `-` | back to where you were (repeat to keep going back; with nothing left, Today) |
| `_` | up to a thread this one is in (if it's in several, pick one; if none, Today) |
| `F` | put a thread into another (also `:in <thread>`): the thread you're in; at Today or in the threads view, the thread row selected; with a run chosen by `V`, every thread in it, in one undo. The ones it's already in come first (picking one takes it out), then where its tasks began, the likeliest parents |
| `T` | focus tracking on/off (status chip shows it). On: going to a thread records that you're in it (⌥Tab stack, time). Off: looking around changes only the view (⌥Tab still follows what you look at); the chip names the thread you're still in. Writing always goes into what's on screen. |
| `t` | record by hand that you're in the thread on screen (at Today: in no thread) |
| `q` | leave the thread: the view becomes Today (the day: the plan, then yesterday's lines not done under From yesterday, Time to start, Done, pins due; then the day's log, everything written that day from every thread; it opens at the bottom, on the newest row, as a log does); from another day, back to today; from the pins or threads view, back to where you were |
| `gt` | the threads view: the threads by attention (Recent) and by structure (By area), then entries in no thread (also `:threads`, or "N in no thread"). Over the day you were on, so `c` plans for it; `gt` or `q` goes back. |
| `}` / `{` | at Today (and in the threads and pins views): the next section's heading, or back to this section's (again: the one before's). Under the title, a summary line names each section and how much is in it; a click goes there |
| headings | each section's heading is a line j/k stop on: `h`, `za` or ↵ (or a click) fold it to its heading and count, `l` opens it (on an open one, steps in); `h` on a row at Today goes to its heading; `zf` folds the section you're in; `zR` opens them all. Folded sections stay folded on this device |
| `[` / `]` | at Today: the day before / after (a day gone by shows what it held; `q` comes back) |
| `c` | commit the selected row to the day on screen (in a thread: today): opens `:commit` to edit, with what's committed now; a limit, a time, a part of the day, then what done means that day, all optional (`:commit 45m 15:00 outline the first three sections`, `:commit 1h afternoon`; the words are written in it as an entry, the aim; a part of the day counts only with nothing but details after it, so an aim can start with one). Not on a day gone by. |
| `p` | at Today, a new line at the end of the list you're on: *This month* or *This week* (its heading, or one of its rows), else the Plan. As `o` there: one line of vim; ↵ (in insert mode) puts it on that list as written, free text, a new entry in no thread (nothing read out of it: `:today` reads names and lengths), and opens the next under it; ↵ on an empty line, or Esc Esc, gives the keyboard back. In a thread: the entry box, saying on today, so what you write is filed there and on the day |
| `wd` `ww` `wm` | move the selected row (or a run chosen by `V`) to the day, the week or the month of the day on screen (in a thread: today's): off the list it was on, onto that one, one undo. On a line from yesterday, moving it lets it go there; on any other row it's only put on. `x` on a week's or month's row says it isn't something to tick |
| `L` | how long before it's due you'd start the selected row (or the thread you're in): opens `:lead 3d` on what it is now; `5d` ↵. A date of your own stays yours; Canvas's stays Canvas's, so when it moves the start moves too (docs/due.md) |
| `+` | keep a thread out of planning (the selected thread, or the one you're in): it says "not for planning" with a dashed circle; `+` again puts it back. For what you write in but don't pursue. |
| `J` `K` | in a thread, move the selected entry down or up: the thread is in your order from then on (a `your order` chip in the header; no days or sittings among its rows), what's written next still comes at the end, and `:bytime` puts it back as written. At Today, on *This week* or *This month*, move the row down or up in its buffer; on the day's plan, as it shows (in time): the day's order (`arrange`), as the phone's list moves a row. Rows planned alongside (`:with`) move as one with the first; on another of them, it moves out, on its own again. A time it had goes, and so does a part of the day it couldn't keep there (the flash says so; `u` puts it back). |
| `x` | in a thread, on an entry: crossed off (a list's item got, a read read), struck through and gathered under "N closed" at the top of the thread, which opens like a fold; `x` again: not any more. Elsewhere: done that day / not done (on a line from yesterday: on today, done). Not on the plan (Also, Recent, By area): put on it, done; that logs what you did. At Today, only on a to-do (`C`): a line is plain until it's made one, and `x` on a plain one says so. |
| `C` | make the selected line a to-do, or plain again: a line is plain until it's made one (no circle, not counted in the header's "2 of 4 done"), and only a to-do is ticked by `x` at Today. A habit is ticked as ever, and a line already marked that day stays as marked |
| `X` | on a challenge: its answer line, how it went, ↵, then `y` `p` `n` (as predicted?) or ↵, the day's answer and the line done. Otherwise done, saying what happened: opens `:done ` for the row; the words are written into the thread as an entry, so they're that day's "wrote" line |
| `>` | put off from today until a day, with an optional reason (`:defer fri waiting on Sam`; the reason is written in it as an entry) |
| `r` / `R` | run the selected row of today's plan from now: `r` switches to it (what else is running stops), `R` runs it alongside what's running; `r` on what's running stops it; on a row under *Done*, `r` keeps it going (not done after all, and running again); on a row planned alongside others, they all start together (`R`: together, alongside what's running). What's running shows in a strip under the header, wherever you are (a click goes into it), with until when it would end, and on the phone's Lock Screen; on a row worked on, `c` opens `:left` to say what's left of it (`:left 1h`; with nothing, as planned again). A row at a time doesn't run; done, off the plan or put off, it stops |
| `dd` in Today | on the plan, the week or the month: off it; suggested: not that day; from yesterday: let go; Also is time you spent, so it stays; in Pins due: unpin |
| `P` | pin the selected entry in the thread it's shown under, or renew its pin: opens `:pin ` with the term to keep (a week for a new or due pin); edit it to `2w`, `10d`, `oct 31`, `fri` or `always`. At Today, where rows aren't in a thread, it pins overall: a loose entry, or a whole thread, above any one pursuit (`#pin` while writing at Today does the same). `:unpin` unpins. |
| `gd` | to where the selected entry lives, selected and scrolled to there: inside an open fold, or in a filter's results, the thread it's shown under; at the top of Today (the plan, Also, Pins due), the thread it was first filed into (its "also in" chips name the others); a loose entry, its row in No thread |
| `gp` | to the next pin in the pinned strip under the header: a thread's pins (at Today, the overall ones), due first, always in view however far the log scrolls; clicking a line there does the same, and "+N more pinned" (past three) opens the pins view |
| `g'` | the pins view: every pin from every thread, due ones first, then the overall ones, then by stance in their thread (5 to 1, none), then finished threads' pins, each with its thread (or "overall") and term. `↵` goes into the pin's thread with it selected (an overall loose entry: Today, with it selected), `P` renews, `dd` unpins, `g'` or `q` goes back. |
| `j` `k` `gg` `G` | move |
| `l` / `h` | open a thread's fold (again: step in) / fold, or go to the parent row. A fold is a peek: its newest ten entries, with "N earlier, ↵ to go in" above them. In Today's By area, a fold holds the threads inside it instead, latest activity first. `l` or `↵` on "N quiet threads" opens that line like a fold |
| `za` `zR` `zM` | toggle fold / open all visible / close all |
| | Long entries are capped at about 12 lines with "N more lines"; `l` / `za` shows one in full, `h` caps it again. |
| `↵` | go into a thread row; on an entry, append to it |
| `i` / `a` | edit the selected entry in place (start / end); on a thread row, its title and notes; on a task's line in the log, the box to name it (an unnamed one, or another thread for a named one) |
| `e` | edit in normal mode |
| `o` `O` | at Today on *This month*, *This week* or the Plan (a row or its heading): a new line of vim under the row (`O`: above it; on the heading: first), and the new row goes there. Elsewhere: write a new entry (each thread keeps its own unsent draft in the box: going elsewhere puts it aside, coming back brings it back) |
| `b` | edit the thread's notes: back where you were in them last, in normal mode (on this device); the first time, writing at their end. At Today, on *This month*, *This week* or the Plan (its heading or a row): their notes, under the heading, free text; the first thing kept makes that buffer |
| `s` | capture into this thread |
| `f` | also file into another thread |
| `dd` | remove from the thread it's shown under |
| `D` | delete the entry (on a thread row: the thread; what was filed only there moves to the top). `:delete` deletes the thread you're in. Undo with `u`. |
| `u` / `⌃r` | undo / redo (also ⌘Z / ⌘⇧Z): new entries, edits, filing, stance, new threads, renames, resolves, captures. Undo appends the reversing facts; nothing in the log is rewritten. Thread switching isn't undone. |
| `1`–`5` | set stance: the entry's, wherever it's filed (in no thread, a 4 or 5 makes it hot in Unsorted) |
| `:` | command line: `:e`, `:rename`, `:finish` (a thread, for good), `:letgo`, `:private` (the thread out of sight from everywhere else, and no window history kept while you're in it; again: not any more), `:commit`, `:defer`, `:done` (for the day, with what happened), `:left` (what's left of a row worked on), `:bytime` (a thread in your order, back as written), `:today Breakfast 30m` (onto the day's plan in one go: by its name, what was planned lately or a thread, else something new, an entry in no thread, planned with how long, a time or a part of the day, and `with <row>` after them to plan it alongside one of the day's rows; one undo), `:due fri 5d` (due that day, and how long before it you'd start, three days unless said, or as said before; `none`: not due any more; `:lead 5d` (`L`) says only how long before; from its start day it asks under *Time to start*, below the Plan, where `c` plans it, `dd` is not today, `>` a later start; docs/due.md), `:with <row>` (planned alongside another of the day's rows: indented under it, sharing the clock, started with it; the rows' names offered as you type, ⇥ takes the first; `:with` alone: on its own again), `:pin`, `:unpin`, `:predict calmer, more present` (how it'll feel, said before trying it: the selected row is a challenge, asked about the evening it's on the day; `:predict` alone: not any more), `:dock`, `:float`, `:side`, `:width`, `:plain` (editing with markdown as typed; again: live preview), `:dev`, `:prod` (start again on the sandbox hub, or the real one) |
| `/` | filter the thread on screen and everything inside it: its entries, its sub-threads' entries, and theirs. At Today, everything: every entry as filed in every thread, and every entry in no thread (and one pinned overall, as pinned overall). What it finds reads as one log, oldest first, with day and sitting dividers: one row per filing, so an entry filed in two threads it looks through shows twice, each row in its own thread (a chip names it when it isn't the thread on screen; at Today, always), tinted by the entry's stance. `P`, `dd` and `gd` act on a row as filed in its thread, `1`–`5` on the entry, and `x`, `c` and the rest as on any row. ↵ on an empty line clears it. Each thread keeps its own filter, and Today its own, until you change it. It's typed in a bar at the top of the log, and filters as you type; ↵ keeps it and goes to the results; Esc clears it and closes the bar (so does ⌫ on an empty line). While one is on, the bar stays: what it is, where it looks and how much it shows (`#>=4  in Research and inside  12 of 340`); click it to change it, × or Esc in the log to clear it. Time spent isn't shown among the entries. ↑/↓ or ⌃p/⌃n walk through past filters (one history for every place), from what's typed, like vim's `/`. Kept on this device only. |
| `g/` | the same, on the thread's own entries only (`g/#>=4  in Research only  3 of 41`); at Today, the entries in no thread |
| | **A filter line** is `#` terms and words. `#1`–`#5`, `#<3`, `#>=4`, `#1-2`: the entry's stance; `#pin`: pinned there (with no thread: pinned overall). Several `#` terms mean any of them. Words must all match, case aside, fuzzily the way fzf matches (the letters in order, close together: `framng` finds framing, `jbap` job apps); `=word` matches exactly that. Fuzziness decides in or out, never the order: the log stays in time order. E.g. `/#>=4 framing`, `/#<=2 #pin =tax`. |
| `'` | everything emotionally relevant, here and inside (at Today, everywhere): the filter `#1-5 #pin`. `'` again, while that's the filter, clears it. |
| `"` | pins only, here and inside (at Today, everywhere): the filter `#pin`. `"` again clears it. |

### Editing (CodeMirror + vim)

| Keys | Action |
|---|---|
| ⌘↵ or `:w` | save |
| `Esc` | insert → normal → back to the outline |
| `j` / `k` past the first or last line | save and carry on in the next / previous entry |
| `:q!` | discard |
| `[[` | refer to an entry, found by what it says: the list shows each match's thread and when it was written; ↵ or ⇥ writes `[[ID]]`, its id alone, drawn everywhere as a chip with the entry's title now (struck through when it's crossed off or done). The cursor steps over a chip as one thing; `gd` on it saves and goes to the entry, and a click on a chip in a row, the notes or a pin does the same |
| ⌘V or a drop of a picture | in any editor (the entry box, an entry or a thread's notes edited in place, the writing window): the picture is kept by its content, as a screenshot is, and `![](asset:…)` goes in where you put it; it shows as the picture on every line but the cursor's, and in the entry's row. It travels with the text that names it, so undo and other devices just work; `gx` opens an entry's first picture |
| `:plain` | plain editing on this device: markdown as typed, no styling. Again: live preview, where text is styled as its row shows it and markup (`#`, `**`, `_`, backticks, a link's `[](url)`, `>`, code fences) hides except on the lines the cursor or selection is on; HTML renders there too, a line at a time. Also in the `:` line. While it's on, the mode line says "plain" as you write |
| `#1`–`#5` | stance for the new entry, from the same picker (↵; again clears). ⌘1–5 also works. While there's a stance, a panel above the entry box shows what the other self said in the thread: at 1–2, your latest 4–5 entries there; at 4–5, your 1–2; at 3, both. It goes with the stance. |
| ⇥ (with a stance) | filter the thread to the other side, its own entries as the panel shows them, as `g/` would (`g/#>=4`); on a list item, ⇥ moves the item in instead |
| `gw` | the selected entry in a tab of the writing window: tabs down its side, each saying what it's called, its threads, and a dot while it has typing not saved; larger type, the same editor, each tab with its own cursor and undo. ⌃⇥ / ⌃⇧⇥ (or `gt` / `gT`) step through the tabs, ⌘1–⌘8 go to one and ⌘9 to the last, ⌘W (or ⌘↵, or a tab's ×) closes one, saving first, ⌘⇧T opens the last closed again. It saves as you pause, when it loses the keyboard and as it closes (`:w` now). Closing the window puts it away with its tabs; they're back with it, after a restart too, where it was. While an entry's open in a tab, its row says "writing" and `i` brings that tab up instead |
| ⌘⇧↵ in the entry box | what's written there becomes an entry now (filed as the box says, with its stance) and opens in a tab of the writing window; empty, an empty one that goes if it's still empty when its tab closes |
| ⇥ / ⇧⇥ on a list item | move it in under the item above, or back out (in any editor, as in Obsidian); ↵ carries the list on |
| `#` | pick a thread to also file into, inline (in the entry box; in an entry edited in place, it's filed there and then, or taken out if it's in it already, and `#1`–`#5` set its stance): `#` alone lists recent threads, `#res` fuzzy-matches; ↑/↓ or ⌃n/⌃p, ↵ or Tab picks (again: removes), Esc closes. The `#query` text is removed. A thread titled exactly what's typed comes first among the threads. |
| `#"…"` | only threads, spaces allowed (`#"get back in sh`, the closing quote optional): no stance or `#pin` is offered, so a thread named `pin` or `3` is never out of reach |
| `#pin` | pin it in the thread it's written into once it's sent (`#pin 2w`, `#pin oct 31`, `#pin always`; a week if no term), from the same picker: a `pin 1w` chip shows by the stance; one undo takes back the entry and its pin. Sending with ⌘↵ while the picker still shows `#pin …` or `#1`–`#5` takes it as picked. `:pin 2w` in the entry box sets the chip, and `:pin 2w` while editing an entry in place saves it and pins it where it's shown, one undo for both |
| `#today` | on today's plan once it's sent (from `#tod`, the same picker; again: not after all): an `on today` chip shows by the stance, and one undo takes back the entry and the plan alike, as the phone's captures say it |
| ⌘T | the full finder, to file into any thread |

There's one relation, "in", and it's loose: a thread in another shows up there as a fold you can
open, and nothing else changes. No tree, no hiding, no silent re-filing: an entry goes exactly
where you file it, and a thread can be in any number of others.

After 30+ minutes idle, asleep or locked, you're no longer in a thread (an `unfocus` stamped with
when you left).

## Dev loop

```bash
pnpm --filter @note-agent/sidebar test   # model tests (vitest)
./scripts/redeploy-sidebar.sh            # sync → photon, build native + bundles, relaunch, screenshot
```

On photon:

- `node --experimental-strip-types scripts/cdp.ts 9334 shot|eval|keys|type …`, from
  `~/dev/note-agent`, drives the renderer.
- The app runs under launchd (`com.vinhowe.note-sidebar`), so macOS attributes permissions to the
  app rather than to ssh.
- It logs to `/tmp/sidebar.log`.
- Which features get used is counted per minute in `~/Library/Logs/note-sidebar/usage/` (never
  text; see DESIGN.md). `pnpm usage` on neutron reads it (over ssh, read only) with the hub's
  event log: never used since it existed, rarely, most, by area. `--from <folder>` reads a copy
  instead, `--all` keeps what an agent did over CDP.
