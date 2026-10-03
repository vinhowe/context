# Threads — an interrupt handler for attention

*Agreed 2026-09-12. Status: MVP built 2026-09-12, all six build-order items including the HUD.
Litigated one item at a time; the life-plan integration (intentions, `for:`) is deliberately
punted until this MVP has been lived with.*

## What it is for

Keeping track of what I was doing when I switch to something else — especially when I'm
waiting on something to finish — and getting back into it cheaply. The evidence base is
task-interruption research (Trafton; Masicampo & Baumeister): the cost of a switch is
*resumption*, and encoding a resumption cue at the moment of leaving removes both the lag and
the intrusion of the unfinished task. **The one-line cue is the intervention**, not bookkeeping.

Because this sits directly in the path of friction it must be absurdly fast on every hot path:
no LLM, no mouse, no timers except ones I asked for. The old intention-loop overlay is not
reused: its enforcement (countdowns, tracking) made it intrusive. Church-and-state holds.

## Representation (markdown)

Threads are **sections of the daily note**, inside a machine-owned region at the end:

```
…captures…

------
# threads
## paper eval
- 13:50 rerunning table 2 with fixed seeds
## eval sweep
- 14:02 from: paper eval
- 14:40 wait: sweep · 20:30
- 15:12 resumed
- 15:13 plot loss vs seed
- 16:01 done
------
```

- Region delimiters are long dash rules (three dashes stay user input — see
  `_daily-instructions.md`). Created lazily on the first thread of the day. Single level.
- **Log = store grammar**: one line, server-stamped `HH:MM`, my words verbatim. The last line
  is the resumption cue.
- **Everything is derived, nothing indexed.** Status = last line's mark (`wait:` / `park` /
  `done`, else active). Current = most recently stamped active section. Parent = the `from:`
  line (spawned-from, a call stack — *not* part-of; project membership is a sentence, later).
- **Names are unique only among active threads.** Same name on different days is fine and
  natural. A same-day duplicate gets ` (2)`. Cross-day reference: `[[2026-09-12#eval sweep]]`.
- **Cross-day**: appending to an active thread writes into *today's* section for it (created
  with a `continued` line). A thread's log is its sections in date order.
- **Waits are one-shot specs** (`specs/wait-<slug>.md`, `wake:` + link back). No machine
  frontmatter ever lands on the daily note.

### Promotion: the day is the only log

A thread file, when one exists, is a **derived index of embeds**, never a copy:

```
threads/eval-sweep.md
from: paper eval · started 2026-09-12 · active
------
![[2026-09-12#eval sweep]]
![[2026-09-13#eval sweep]]
------
```

Obsidian transcludes the sections, so it reads as one continuous log with zero duplication
(one-source-of-truth: derived surfaces carry backlinks, not copies). The file is created
automatically the first time a thread is touched on a second day; it can also be human-created
first for a known-long project. Deleting it loses nothing. Hand-written thread-level notes go
above the machine region. Nothing is ever cut out of a day.

## Interaction (desktop)

One surface for acting (the pill), one optional surface for looking (the HUD).

**Ambient (0 keys).** The collapsed pill's line shows the current thread:
`● eval sweep · waiting: sweep (18m) · plot loss vs seed`. Dot = status. No thread → nothing.

**Thread mode.** `⌃⌥Space` then `>` — or `⌥.` straight in. Typing `>` alone opens the palette:
current thread's last lines on top, then active threads by recency; type to filter; `⏎`
switches; `⏎` on no match spawns it as a child of current; `⌘⏎` spawns a root; `esc` leaves.

**Marks** (parsed only at line start; a bare line is a cue):

| type | effect |
|---|---|
| `plot loss` | stamp a cue on current |
| `~sweep 20m` | wait; trailing `20m`/`1h` arms a wake; no duration = untimed wait; rest of line is the cue |
| `+eval plots` | spawn child of current, switch |
| `@pa` | fuzzy switch; `@..` = parent |
| `x` / `z` | done / park (also `⌘D` / `⌘P` in the mode), pop to parent |

The palette footer shows the marks as a legend. Plain text without `>` stays capture (LLM).
The machine writes what I never type: stamps, `from:`, `resumed`, the wake spec.

**Being reached.** A timed wait fires a native notification: "eval sweep — plot loss vs seed"
with `go` / `10m` / `done`; the reply field appends a line.

**Latency contract.** Thread ops render optimistically and confirm from the server over the
deterministic widget channel (~30 ms, base-sha put). Offline: outbox; ambient marked stale.

**HUD (optional, `⌥H`).** A second window: transparent, frameless, non-focusable,
click-through (`setIgnoreMouseEvents(true, {forward: true})`), all Spaces incl. fullscreen,
screen-saver level. Shows the stack — parent chain, current bold with its cue, waits with live
countdown, parked dimmed — and disappears when nothing is live. Read-only. `⌥⇧H` toggles
*move mode* (solid, draggable; position persists in `hud.json`). As built it is the same
renderer bundle opened at `#hud` (not a widget-host iframe), fed by the same `threads.state`
push as the pill. Note: dismissing the pill uses `app.hide()`, so the HUD is re-shown
inactive a beat later.

## Build order

1. Server lens (`server/src/widgets/threads.ts`, mirrors `time-block.ts`): parse/render the
   region; ops: cue, wait, new, go, done, park; derived state; wait → one-shot spec.
2. Settle pipeline: treat the region as machine-owned (region rule, not just path rule).
3. Pill: `>` mode, palette, marks, ambient line, `⌥.`.
4. Wake notification with `go` / `10m` / `done`.
5. Promotion file (embed index) on second-day touch.
6. HUD window + widget — after the bar has been used for a few days.

## Deliberately not now

`for:` links to intentions; any EOD/weekly read-back of threads; time totals of any kind.
