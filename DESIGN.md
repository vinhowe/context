# note-agent — design

The steering document for the whole system. Every build decision should trace to
something here; when a build strains an invariant, change this doc first, deliberately.

## North star

Externalization, not productivity. A trustworthy external substrate for the contents of
a mind — attention, commitments, direction, thinking — where an AI absorbs the parsing
cost so the substrate stays human-shaped. The product is *felt alignment* (the path from
intention to now being visible); productivity is a side effect. Ultimate control and
steerability by the user is non-negotiable.

The transport is Obsidian Sync. Everything is plain markdown in the vault. Obsidian keeps
~1 month of version history — the outer safety net beneath everything below.

## The two axes (the core cut)

State lives on two axes that must never feed on each other:

- **Time-indexed — the daily note.** "What happened on the 8th." Append-only, freeform,
  chronological. A human journal. The *event tape*, not a database.
- **Topic-indexed — app stores.** `habits.md`, `intentions/`, `inbox.md`. "How's my gym
  habit." Each app's own file(s); the source of truth for that app.

The cardinal error we refuse: making topic-state a **read-time scrape of the time-log**
(e.g. "the habit tracker = everything under `# Important` in every daily note"). That is
fragile, slow, and silently breaks when prose drifts. Instead: **route at write-time,
never re-derive at read-time.**

## Primitives

Five, and every feature is a recombination of them:

1. **Overlay (capture).** The single always-on input surface. You fire text (or images);
   it goes somewhere useful. Zero-friction, warranted by the act of typing.
2. **Router.** A write-time, app-aware clerk. Classifies each input and dispatches it to
   the owning store(s). This is the "queue/bus" — one input fans out to many stores.
   **The keystone.** More important than any individual app.
3. **Steering docs.** Editable prose policies a clerk reads before acting. `NOTES.md`
   (how to edit notes), the day-template doc (how to seed a day), routing rules. One
   mechanism, many instances. Human-owned; the agent obeys them.
4. **Stores.** Topic-axis source-of-truth files. Structured enough for cheap software
   parsing; still human-editable (see File taxonomy).
5. **Projections.** Summonable views over a store (`/habits` bubbles, a tab), regenerated
   on demand, never themselves the source of truth. Disposable by construction.

Plus one connective tissue:

- **Reconciler.** When a human edits a store/projection off-grammar, the mechanical parser
  fails on that region and the reconciler (AI, slow path) translates the edit back into
  store events — or surfaces it as an unsorted capture. Human edits are never a parse error.

## Invariants

- **Church and state.** Alignment/capture (freeform, unjudged) is separate from any
  enforcement. The two axes carry this: the **time axis stays pure freeform**; the
  **topic axis** may carry light structure because it is the app's machine-facing state.
  A one-way valve only: enforcement may read alignment; alignment never depends on it.
- **Warrant.** Every agent action traces to something the user wrote. No self-originated
  nagging, no unsolicited judgment, no choosing its own moment to interrupt.
- **Appends sacred (for the agent).** The agent never rewrites history: it seeds new
  files, appends, and makes minimal edits. Reset/retry only when the target is clean.
- **The user owns everything.** The user may edit or delete anything in Obsidian at any
  time. The system's job is to *absorb* that, never to resist or restore it. Sacredness
  binds the agent, not the user.
- **One source of truth per fact.** A fact lives in exactly one store. The daily note
  carries **backlinks, not copies** — echoes/pointers, so deleting the echo never
  destroys the fact.
- **Legibility is the price of implicitness.** Because routing is agent-driven and
  invisible, the system always shows *where it filed things* (placement receipts) and
  makes correction cheap (edit = re-route). Implicit + transparent + revertable is safe;
  implicit alone is not.
- **Everything revertable.** Every agent run is a diffable, revertable event under one
  control surface. Placement receipts are safe precisely because any run can be undone.
- **Schema minimalism.** Structure appears only where a machine genuinely must parse, and
  only on the topic axis. Every stored field is a confession you don't trust the reader —
  prefer improving a steering doc over adding a field.

## The daily note is the first app

- **spec** = the day-template steering doc ("how to template a day").
- **store** = yesterday's note.
- **projection** = today's scaffold, agent-materialized each morning (carry unchecked
  loose ends and active intentions forward *verbatim*; drop the rest; conservative
  baseline). New file only — never touch yesterday.
So the daily note is not special-cased; it is the proof-of-concept for the whole app
model. (This is why "generate today from yesterday, guided by an editable doc" wins over
"copy a static template": the latter is a projection with no memory.)

The daily note is also the **universal echo index**: whatever the router dispatches to a
store *also* leaves a backlink line in today's note, so the note remains a complete
chronological snapshot of the day.

## File taxonomy — who owns what, and the "generated?" question

Three kinds of files. None is ever hard-locked ("do not touch" contradicts user
ownership). Instead each carries a **legibility marker** so you know what editing it means:

1. **Human prose** (daily notes, intention notes, freeform). You own it; the LLM parses it
   only when needed. No required structure, ever. No marker.
2. **Stores** (`habits.md`, `inbox.md`). Structured-but-editable. A light, forgiving
   grammar (checklists, `<!-- HH:MM -->` markers, minimal frontmatter for entity ids) that
   a **deterministic parser reads on the fast path — no AI roundtrip to render a view.**
   The agent's writes conform to the grammar (its steering doc defines the format). Your
   edits are welcome: in-grammar edits parse directly; off-grammar edits trigger the
   reconciler. Marker: `<!-- note-agent:store <name> — edit freely; off-format edits get reconciled -->`.
3. **Materialized projections** (a rendered `views/…md`, if one exists). Generated from a
   store. Editing it is meaningful only as interaction: your edit (e.g. checking a box)
   is absorbed as a store event via the reconciler; the file is regenerated around it.
   Marker: `<!-- note-agent:generated view — your edits become <store> events; regenerated on change -->`.

So: **no locks; parseability comes from grammar + fallback, not from fencing humans out.**
The steady state (rendering a view, checking a box) is pure software, zero AI. AI enters
only to (a) route new freeform input, or (b) reconcile an off-grammar human edit.

## What happens when the user deletes things

Deletion is just an extreme manual edit, and it is always legitimate.

- **Deleting daily-note content** (a section, or the whole note): safe. Because state lives
  in topic stores and the daily note holds only backlink echoes, you lose journal text,
  never data. A deleted `gym ✓ → [[habits#gym]]` line does not un-happen the habit event;
  the streak survives in `habits.md`. The agent does **not** notice-and-restore (that would
  be unsolicited judgment). A later capture simply appends to the current, pruned state; the
  next morning's seeder regenerates regardless.
- **Deleting store content** (removing a habit, clearing the inbox): this edits truth, so it
  takes effect — it is your data to prune. Nets beneath you: our per-run baselines and
  Obsidian's version history. We never fight the edit.
- **Dirtiness never locks up.** A manual edit only means "the agent won't auto-reset over
  you." A fresh capture always works (new baseline = current content). No dead ends.

This is the strongest argument *for* the two-axis design: pruning your journal is harmless
precisely because the journal is an index, not the database.

## Build order

1. **Overlay** (capture surface) + the note-agent editing the daily note — the router's
   degenerate case (one app, no classification). *In progress: server engine done.*
2. **Router** as a real primitive + first non-trivial app: **inbox** (simple store,
   exercises routing + receipts + a `/inbox` projection without cadence/payment).
3. **Habits** (cadence, the $5 rule) once routing + projections are trustworthy.
4. Later: promotion (draft-then-affirm extraction of recurring capture patterns into new
   apps); meta-layer for trialing/retiring apps.

## Deferred (parked deliberately)

- Model tiering (cheap fast-path for procedural edits vs strong agent for interpretation).
- Meta-layer: a way to trial new apps and manage their lifecycle as a transient arrangement.
- Queue/bus generalization beyond the router's first form.
