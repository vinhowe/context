# The sidebar on LiveStore (2026-11-24)

The user, 2026-11-24: "I want to migrate to the new arch. Do the whole thing. We'll figure out
phone later. Want a drizzle livestore spike." The new arch: event sourcing as a layer, LiveStore
over SQLite (Drizzle, asked for at first, left out: step 7). This says how, why, and what was measured. Branch
`livestore`.

## What was measured (photon's log: 32,714 facts, 15 MB; neutron)

|                                                                                      |                                                      |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| Today: replaying the log into the projection in memory (`Timeline`)                  | 60 ms                                                |
| LiveStore: committing the whole log, in memory or on disk                            | 4.8 s, then ~18 s more while its eventlog is written |
| LiveStore: opening a store already on disk                                           | ~1 s                                                 |
| LiveStore: opening after a table or materializer changed (rebuilt from its eventlog) | 8 s                                                  |
| A query over the tables (group by thread)                                            | 1–2 ms                                               |

26,188 of the facts are `look`s from the Chrome extension. 10 of the 32,714 arrived out of time
order.

So: the first load (once per device) and a rebuild after a schema change cost seconds, not
milliseconds, and photon is slower than neutron. Everything after is fast, and a write is durable
locally before anything else (the gap the old design had).

## The order: the hub's, not time's

LiveStore's log has one total order, the sync server's; a device pulls before it pushes, and its
own unconfirmed facts are rebased onto what it pulled (rolled back and applied again). Our hub
already numbers facts as they arrive (`seq`), so that's the order. Before, facts applied by time,
then device, then the order made, and a late fact replayed the projection from its place.

What changes: a fact made offline applies when it reaches the hub, not at its time. Its `at` still
says when it happened (a day's log, a fact's day: everything that reads `at` reads it as before).
In photon's log 10 facts in 32,714 arrived late. **Every device still sees the same thing**: the
order is still one order, agreed by all.

## The shape

- **The hub** keeps its log and its protocol, and checks a push that says where it follows
  (`after`): if the hub has more than that, it stores nothing and answers `behind` (LiveStore's
  `ServerAheadError`; the device pulls, rebases, pushes again). The phone's pushes, which don't
  say, are taken as before. The hub keeps whatever an event carries, so LiveStore's session id
  rides along (`session`), which LiveStore needs to recognise its own facts coming back.
- **The renderer** holds the store: LiveStore's web adapter (OPFS, the leader in a shared worker,
  so the pop-out and writing windows share it). Its sync backend (`livestore/hubsync.ts`) talks to
  the hub directly over the websocket. The LiveStore client id is the device's name, so `device`
  means what it did. In Electron the pages load from `app://` (a standard, secure scheme), since
  OPFS and shared workers need a real origin.
- **Each fact type is a LiveStore event of the same name** (`livestore/events.ts`), its data
  checked by an Effect schema: data from outside starts unknown and is checked, which the old
  store:append never did.
- **The projection**, in two stages:
  1. A `facts` table, every fact as a row in LiveStore's order, read into today's `Model`. The UI
     and every derivation stay as they are, and the behavior record guards the move.
  2. The projection moves into tables (entries, filings, ...), written by materializers as plain
     SQL and read through LiveStore. Each `Model` part goes when nothing reads it.
- **Main** holds no log. A capture or a pasted picture it keeps and sends to the hub (a picture
  from another device comes down the first time it's shown); the renderer writes the entry. The
  reminders due here the renderer works out, main shows, and a reply comes back to be written.
- **The phone**: later. It speaks the hub's old protocol meanwhile.

## Steps

1. The hub: checked pushes, and catching up says how far. Tests. **Done.**
2. `livestore/`: events with schemas, the `facts` table, the hub sync backend; tested against a
   real hub (node adapter, in memory). **Done.**
3. The renderer on LiveStore (stage 1); main hands its facts over (`store:commit`); the Chrome
   panel on the same store. **Done**: the behavior record runs on the in-memory adapter against a
   hub in the page (`tests/behavior/hub.ts`, the real protocol), its steps waiting until the store
   has nothing waiting; 599 steps, the same as before but for what was meant to change (main no
   longer says the sync's state, so steps 166, 167 and 445 to 446 are empty now; three at the end
   take the hub away and bring it back).
4. Electron: `app://`, the shared worker. **Seen working on neutron** (Electron under Xvfb,
   against a hub of photon's log): the page at app://, the store in OPFS, an entry written and at
   the hub, reopened from where it was. Next: the hub on neutron (prod and dev) with checked
   pushes, then photon, the test data dir first, then the real log.
5. Ground up (the user, 2026-11-24: no compatibility kept, cruft the thing to avoid): the log
   translated to vocabulary 2 (docs/vocabulary.md), looks dropped, the Chrome extension gone (back
   in step 8); the hub on SQLite; main without a log (pictures go up as they're kept and come down as they're
   shown, reminders worked out here and shown by main, captures written here). **Done.**
6. Live (2026-11-24): the prod hub on neutron seeded from the translated log (its old data kept
   in `~/.local/share/note-hub.v1`), running from this branch's worktree (a systemd drop-in,
   `note-hub.service.d/livestore.conf`, until the branch lands); the sidebar on photon from this
   branch, its first open from the hub in a few seconds. The phone is on the old ones until it's
   moved (the dev hub went 2026-11-24).
7. Stage 2, a part at a time, **done**, LiveStore only (the user, 2026-11-24): its table definitions are
   the one schema, its query builder the simple reads, raw SQL checked against a table's row schema
   the few joins. Drizzle would have been a second schema, and its types would lie through
   LiveStore (it converts rows in its own drivers).
   - The projection is portable SQL: tables and, for each fact, the statements it runs
     (entries.ts), applied by LiveStore in the renderer and by node:sqlite in Node (local.ts: the
     tests, the gateway, the perf kit), and by GRDB on the phone later. The Model takes a
     projection (projection.ts) and reads its entries from it: loaded whole, then the entries a fact
     touches read again (a batch's at once). Entries and filings are done: their JS appliers are
     gone, and every view reads them from the tables, the behavior record unchanged. A test holds
     LiveStore and node:sqlite to the same tables on any history.
   - What stands as the latest said, per thing (a prediction, a to-do, privacy, a thread's order,
     a due day), is one table (standing.ts), each part of the Model reading its kind from it.
   - A test holds LiveStore and node:sqlite to the same rows in every table, for any history.
   - Pins (pinned.ts) and buffers (buffered.ts) have tables of their own.
   - Challenge answers and reminders, a day's order and where its parts start are kinds of
     `standing` too (an answer keeps the prediction standing as it's written, worked out in SQL);
     comparing's sittings are a table (sittings.ts), the scores worked out from them when asked.
   - Plans are tables (planned.ts): each day's choices per entry, a commit or decline keeping when
     first chosen, and how it went per entry and day; what's put off until a day is `standing`.
   - Tasks' facts are a table (tasklog.ts), in order; how tasks stand (current, their stretches,
     said after the fact and over) is worked out from them when asked, as comparing's scores are:
     that's time logic, plainer in TS than in SQL.
   - The Model applies nothing now: every fact's effect is SQL, and the Model only lets go of what
     a fact makes stale and reads the entries it touched again.
   - The `facts` table and FactFeed are gone. Each table a fact writes bumps its counter
     (`changes`); the renderer watches that one query, and what's moved it lets go of (the entries
     read again whole: a change from elsewhere says only that the table changed). What's made here
     it takes in at once, the entries it touched read again, and the counters taken as seen. The
     stage is done: the log is LiveStore's, the projection its tables, the Model a reader of them.
   - A year of the perf kit's facts (30,426) now opens in 20.7 s from an empty store in memory, up
     from 15 s: each fact runs its statements as LiveStore takes it. Only an empty store pays it.
8. Context, the Chrome extension, back (the user, 2026-11-24: it stays, without looks), a client
   like any other: its panes are the sidebar's own parts on the sidebar's own store (LiveStore,
   kept in the extension's storage, one leader for every pane, synced with the hub), the service
   worker posting the little that's its own (a watched page's change) in vocabulary 2. Link
   previews came back to the hub with it. The old extension had kept sending looks into the new
   log (1,272 of them, ignored by every client): the hub now refuses a fact in the old envelope
   (one with a `v`), so a client that wasn't updated can't add to the log, and the log was written
   again without them (2026-11-24: 5,390 facts, the 15 other old ones kept without their `v`; the
   old log in `~/.local/share/note-hub.before-dropping-looks`). Every device's store starts again
   from a new log: photon's was set aside and refilled from the hub.

9. What to read again (2026-11-24): a fact from elsewhere said only that a table changed, so the
   page read every entry again (90 ms on a year of the perf kit's facts, 150 ms on the heavy log;
   a write paid it too, once the counters moved). Now each fact that changes an entry stamps it
   (touched.ts) with SQLite's autoincrement, which a rebase's rollback doesn't wind back (tried on
   LiveStore's own SQLite: a changeset's inverse puts the rows back but not sqlite_sequence), and
   the page reads just the entries stamped since it last looked, from anywhere: 6 ms and 11 ms, a
   write 10 to 14 ms. An empty store opens about 15% slower (each fact writes its stamp too).

## Found on the way

- Opening a store with nothing in it, from a hub with a year of facts (the perf kit's: 30,431),
  takes 15 s in memory; 54,953 take 27 s. In Electron with OPFS, photon's 32,714 took about
  2 min 20 s on neutron, most of it LiveStore writing its copy (the store opens at once, empty, and
  fills as it comes). Once per device (and after a storage format change). Reopening: well under a
  second.
- A materializer may read only its fact: the first `facts` table said each row's sequence number,
  and LiveStore refused it (the leader and the window disagreed). A row's place is its rowid.
- The leader's count of facts the hub hasn't confirmed is LiveStore's own, not its public API
  (`StoreInternalsSymbol`); the window's own count only covers what the leader hasn't taken.
- Online, a fact waits for the hub a moment: the mode line showed the count for that moment, and
  at 340 px it wrapped and moved the outline. It counts only while the hub's out of reach.
- The record's step 595 (`#` in a row) wasn't steady before this either: a row in or out of the
  outline's window, run to run. The hub coming back (598) was unsteady until hubsync.ts tried the
  hub each second while it's out of reach (LiveStore's own retry waits up to half a minute) and
  the harness waited for what's due, the clock where it was; once in a while it still differs.
- The perf kit's scenes looked for a thread at the top of Today, which is glance since 2026-11-18,
  and its year was before day threads: mended 2026-11-24 (a year of day threads, the scenes on
  today's lines).

## Open

- Looks: gone from the new log, the old ones too (the user, 2026-11-24, docs/vocabulary.md).
- LiveStore is beta (0.5; minor releases may break, and a storage format change rebuilds every
  device's copy). Pinned to exact versions.
- No compaction yet, in LiveStore (on its roadmap) or here.
