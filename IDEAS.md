# Running lists

## Ideas for later
- Keep previous agent conversations around — 30d, or indefinitely, or whatever. (Decided: keep forever for now; revisit if storage ever becomes a problem — hard to imagine it will.)
- **Queue / bus abstraction** — a general primitive for how work (runs, follow-ups, ticks) is enqueued and dispatched. Now understood as the **router** (see DESIGN.md); this is where it gets built for real.
- Model tiering: a cheap fast-path for purely procedural edits (verbatim append under a heading), escalating to the strong agent for anything requiring interpretation. (Deferred; v1 is always-Codex.)
- **Meta-layer for apps** — a way to trial new apps and manage their lifecycle as a transient arrangement of the system (create/trial/retire, review clauses). Parked; revisit after the router + first apps exist.
- **Recently-edited notes awareness (for the agent)** — not a user-facing view, but context for the agent itself: inject the last ~10 recently-modified notes (flatten the vault, order by mtime/ctime) into the prompt so it knows what exists / was just touched (helps "open my japan note"), plus a tool for the agent to list all of them on demand.

## Resolved
- **Daily-note template** → option 2: an agent seeds today from yesterday, guided by an editable day-template steering doc. The daily note is the first app. (See DESIGN.md.)

## Design invariants (do not violate without discussion)
- The markdown file in the Obsidian vault is the only source of truth. Every view is a regenerable projection; delete all views and lose nothing.
- Appends are sacred: never rewrite history. Reset/retry only when the note is clean (not manually edited since the last agent write).
- Every agent action traces to something the user wrote (a warrant). No self-originated nagging.
- One ambient notification, updated in place — never a stream of them.
- User's ultimate control and steerability over any automated edit.
