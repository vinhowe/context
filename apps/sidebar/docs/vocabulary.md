# The log's vocabulary, version 2 (2026-11-24)

The user, 2026-11-24, for the rebuild (docs/livestore.md): ground up rather than carrying every old
form forward; drop habits and focus; looks gone from the hub, the old ones too, for now. The old log is translated once
into this one (`scripts/translate-log.ts`), and kept as it was, read only, beside it.

## The envelope

`{ id, type, at, actor, device, data }`. No `v`: a fact whose shape changes gets a new name
(`commit2`), never a new meaning under the old one. Each type's data has a schema, checked when a
fact is made and when one arrives (`src/shared/livestore/facts.ts`).

## What's in it

| Facts                                                              |                                                          |
| ------------------------------------------------------------------ | -------------------------------------------------------- |
| `create` `edit` `title` `file` `unfile` `delete` `restore`         | entries, threads, filing                                 |
| `open` `resolve` `cross` `feel` `private`                          | a thread's state, an item crossed off, stance, privacy   |
| `order` `buffer` `todo` `due`                                      | a thread's order, buffers, to-dos, due days              |
| `pin` `unpin`                                                      | pins                                                     |
| `predict` `report` `remind`                                        | challenges                                               |
| `compare`                                                          | choosing within a list (the Chrome panel)                |
| `task` `back` `leave` `name` `drop`                                | tasks (the gateway writes them for Claude Code sessions) |
| `commit` `uncommit` `decline` `mark` `arrange` `schedule` `divide` | the day's plan (the phone)                               |

## What the translation does with the old log

- **In order**: the old one's (time, then device, then the order made), so the new log adds up to
  exactly what the old one showed; from then on, the hub's order.
- **Reshaped**: `restance`, and a stance said with a `file` (earlier logs), become `feel` (the
  latter as a fact of its own, `<id>-f`, only where the filing was new, as the old projection
  read it); `open { on: false }` becomes `open`; `v` goes.
- **Dropped**, read by nothing or never used: `track` `wait` `canvas` `take` `mute` `cohere`
  `intend` `break` `unbreak` `estimate` `start` `stop`; habits (`habit` `stand` `withdraw`
  `close`, and a `commit` taken on as a habit); focus (`focus` `unfocus`: tasks took their place);
  a `commit` that was an old break (`app`); a type nobody knows.
- **Dropped, for now: looks** (`look`), the Chrome extension's record of time on a site, said every
  minute while it lasts: 80% of the old log. The old hub's log keeps them (taking them out of the
  middle would move every device's place in it); the new one never has them.
