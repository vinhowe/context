# note-agent — design

The canonical model. Every build decision should trace here; when a build strains an
invariant, change this doc first, deliberately. Companion: `TESTCASES.md` (the living
suite the design is checked against) and `NOTES.md` (agent-facing editing policy).

---

## North star

Externalization, not productivity. A trustworthy external substrate for the contents of a
mind — attention, commitments, direction, thinking — where an LLM absorbs the parsing cost
so the substrate stays human-shaped. Built on the user's Obsidian vault (plain markdown,
synced). The product is **felt alignment** — the visible path from high-level intentions to
what you're doing right now; productivity is a side effect. The user's ultimate control is
non-negotiable.

The system we're building toward: an **ambient, reorganizable tool with little-to-no
precommitment but high expressivity, whose primitives lead by design into virtuous cycles.**
You speak to it in one line; it maintains your externalized mind; it reaches back on rhythms
you authored, through sessions it starts on your behalf. It starts nearly empty and becomes
the exact shape of the arrangements you've found useful — because every arrangement is prose
you affirmed and can rewrite, and real software is compiled underneath only for the parts you
proved you use.

---

## The four primitives

The framework is almost embarrassingly small. Everything a user would call a feature
(habit tracker, seeder, inbox, spaced-rep, morning ritual) is a page of **prose**. The
framework never learns a use case.

**The razor for "is this a primitive":** (a) generic name, not a domain noun — `note`,
`trigger`, `run`, `channel` yes; `seeder`, `habit`, `inbox`, `router` no; (b) earns its place
by serving cases it was not designed for; (c) can't be pushed into prose. Operational
definition of overfitting: **logic in code that could have been prose.**

*(The count is really four + one: the four interpreted-regime primitives below, plus **the
Gate** — the executed regime behind the P3 compilation border. See "The Gate" after Lenses; it
is where lenses, `compute_wake`, widgets, and app manifests live.)*

### 1. Note

A markdown file + frontmatter in the vault. The agent's verbs are deliberately poorer than
the human's: **read, append, seed (create new), minimal-edit, link** — never rewrite history,
never delete. The human has all verbs. Sacredness binds the agent only.

Everything else DESIGN once called a primitive is a *role a note plays* under a prose
convention: a **store** is a note whose spec's prose defines a light grammar for it; a
**steering doc** is a note injected into runs as policy; a **spec** is a note declaring
triggers + behavior; a **projection** is a note a run regenerates (provenance-stamped,
backlinks not copies). None are framework kinds.

### 2. Trigger

The entire scheduling system is **one frontmatter key + one flag**:

- `wake: <timestamp>` on any note — a dumb scheduler indexes vault frontmatter; when a note's
  wake passes, it starts a run focused on that note. Many notes carry their own wake.
- `input: true` on **exactly one** note (the router) — anything typed into the command bar
  starts a run whose routing prose *is* that note's body (auto-seeded as `_router.md`; edit it
  in Obsidian to change how the bar behaves, no redeploy). Singleton: zero re-seeds the
  default, two+ is a surfaced lint error. The server contributes only the mechanical frame
  (time, the write-sink note, the editing policy, the typed input); the *decisions* live in
  the note. `input: true` vs a known filename is a toss-up — kept as frontmatter only to avoid
  a second "magic path" mechanism alongside the wake scan. *(Scope: the write-sink for recorded
  thoughts is today's daily note; routing edits to an arbitrary note is the next expansion.)*

Three deliberate exclusions, each a finding:

- **No recurrence syntax.** The **LLM is the cadence compiler**: a run reads its own prose
  ("every 2 days," "3 months later," "growing intervals") and writes the next *concrete*
  `wake:`. The scheduler only compares timestamps. This makes triggers dynamic for free and
  lets you edit cadence in plain English.
- **No condition triggers.** "Did I contradict myself?" is not a trigger; it's a run on a
  clock that decides. Triggers carry zero logic.
- **No event/presence trigger forms.** External events enter as data a channel writes; a spec
  that cares polls on its own wake. A channel adapter may do exactly one deterministic async
  act: write `wake: now` on a designated note. Presence is a *delivery modifier on
  notifications*, never an originator of action.

**Anything may write `wake:`** — a run onto itself (recurrence), onto another note
(invocation; this replaces any spawn/queue primitive — *appends are the message bus*), a
channel adapter (external poke), or the human. Runs communicate exclusively by editing notes.

**min-wake pattern (prose, not framework):** future-dated items are lines in a store; the
spec's wake = the earliest due item; on firing the run acts on due items and rewrites both the
item dates and its own wake. Per-item scheduling is *data*. Six unrelated cases (spaced-rep,
decision journal, anniversaries, waiting-on, someday/maybe, reading queue) reduce to this.

### 3. Run

An LLM transaction: **focus note + assembled instructions + tools → a transcript, a diff, and
a ledger entry.** Sovereignty is baked into the definition — a run you can't watch and undo is
the wrong primitive.

- **Assembly:** the focus note's prose + standing steering docs + a deterministic **senses
  preamble** (current time+timezone, the focus note, the ~10 recent-mtime files, live channels,
  and — once built — semantic-index hits). Recently-edited awareness lives here, as
  information provisioning, not a feature.
- **Tools:** vault verbs; **deterministic tools** (grep, count, and — the keystone
  generalization, §Roadmap — a sandboxed evaluator + structured/frontmatter query); channel
  sends; the **confirm gate**. The gate is a tool a run *chooses* because its prose said to;
  supervision is prose-driven, not a framework mode. Gated run parks; reply resumes/re-steers;
  confirm commits.
- **Ledger:** every run records trigger, focus note, diff summary, timestamp — queryable by
  later runs. Not a fifth primitive; *watchable implies recorded.* It is the empirical food for
  "am I using this?"
- Bounded, revertable, reply-to-continue, retry. **Agent-initiated:** a wake-fired run creates
  a session exactly like a user-fired one — its first event is an agent message, surfaced via
  notification. *A ritual firing is just a session you didn't start.*

**"LLM writes the program; it never *is* the computer."** Anything numeric, temporal, or
structured must compile (once) to a deterministic tool call executed verbatim, ideally with an
assertion the scheduler can check. This is the design's own thesis; today's grep/count stop it
one tool short (see Roadmap #1).

### 4. Channel

A logic-free conduit across the vault boundary. Ingress: the command bar; external adapters
that either append fetched data to a feed note or write `wake: now`. Egress: native
notifications (delivery modifiers: now / when-present; every notification links the spec line
that warrants it) and vault sync. Channels move bytes and hold no opinions; an adapter may only
append to or wake *its own* feed note (routing stays in prose).

Channel spans two axes — **direction** (in / out) × **mediation** (who executes the effect).
The filled cells: *ingress → Run* (a bar message), *egress → human* (a notification; the human
is the effect executor), and the third — *bidirectional, lens-mediated, Run-free* — the
**interactive surface**, Channel's **session mode** (see The Gate). A surface is not a new
primitive; it is Channel run at high frequency with a `put` lens on the write side.

### Orthogonality

Note = state, Trigger = when, Run = act, Channel = boundary. Remove one and a test case dies.
Add a fifth and the razor rejects it — everything tried (router, queue, reconciler, meta-layer,
scheduler, ledger, senses) decomposed into prose or into an aspect of these four.

---

## Composition, and how an utterance becomes a live thing

A **spec** is a note with optional trigger frontmatter, a prose body (what it's for, how to
behave), an optional store (grammar defined in its own prose), and a log section. Nothing about
this shape is parsed by the framework — it's culture, held in steering docs and the router's
drafting habits.

**Draft-then-affirm.** The human speaks natural prose; the agent structures it (schema,
cadence, path); the human affirms. The user never writes schema. "shave every 2 days" → a run
on the router recognizes a recurring reminder, drafts a spec note with a `wake:` it *compiled*
from your words + minimal prose behavior, and proposes via the confirm gate. You affirm or
re-steer in plain English. The only machine-facing byte (`wake:`) was written by the agent.

**The router is a composer, not just a dispatcher.** For "I'd like to try time blocking for a
week," it drafts a small *system*: a spec, a schedule, evidence-logging (because "see how it
goes" mandates data for the review), an end-of-week review offering keep/adjust/drop, and its
own teardown. The **trial pattern** (end-date wake + evidence + keep/adjust/drop) is a prose
template the router reaches for, never framework code.

**Bootstrap.** Install seeds one kernel: the router note with a paragraph of baseline prose
("thought → daily note; question → answer; recurring practice → draft a spec and confirm"). The
first spec is born from that seed; the router's dispatch table accretes clauses as repeated
input shapes prove themselves. The system starts nearly empty and grows into your life from
inputs.

---

## Invariants (the soul — violating any is failure)

- **Church-and-state.** Unjudged capture is strictly separate from enforcement/judgment specs.
  One-way valve: enforcement may read capture; capture never depends on it, and enforcement
  never writes into capture notes.
- **Appends sacred / past immutable (for the agent).** The human owns and may edit/delete
  anything; the agent appends, seeds, minimal-edits, never rewrites history.
- **Sovereignty.** Every agent action is watchable and revertable. (This is also what makes the
  system testable — see below.)
- **Warrant.** Every agent action traces to user-written prose. You affirm a *rule* once; its
  conditional consequences fire pre-authorized; a rule that would spawn a *new standing spec*
  stays gated.
- **One source of truth.** Derived surfaces carry backlinks/provenance, not copies.
- **The LLM absorbs specificity.** Use-case logic lives in prose interpreted at runtime.
- **Interpret first, compile on evidence** (see below).

---

## Memory (no private store)

There is no private agent memory; the vault *is* the memory, and the agent is stateless between
runs. Opaque evolving memory would break sovereignty + warrant. Three layers, all notes:

- **Working memory** = the senses preamble, assembled fresh per run. Ephemeral.
- **Standing instructions** = steering docs (compact policy/preferences, always-read, affirmed).
  Kept lean — factual knowledge stays in the vault and is *retrieved*, not injected wholesale.
- **Long-term store** = the vault (facts, entities, history, logs, ledger). Retrieved via
  recent-mtime + the semantic index (the bridge into working memory).

Learning: *recording* is a free append (receipted); *changing standing behavior* (editing a
steering doc) is draft-then-affirm. Memory forms legibly, never behind your back. This is the
Karpathy raw / wiki / schema model: vault = raw immutable source, steering docs = the
LLM-maintained-human-affirmed wiki, retrieval assembles the rest.

---

## Interpret first, compile on evidence (the JIT principle)

The LLM + four primitives + the widgets on hand are an **interpreter**: every tool runs
immediately, generally, and *badly*. "Baking in" is a **JIT** — tools that prove *hot* (used
repeatedly, proven valuable) earn bespoke treatment: a real widget, a deterministic path, a
tuned spec. Cold tools stay interpreted or retire. The framework never has to be complete.

- **Prose declares intent at full fidelity; the runtime renders at best-effort; baking-in raises
  the ceiling without touching the prose.** A view-spec says "render my day as a *timeline*";
  today it degrades to a list, next month the timeline widget ships — *same spec*. A behavior
  spec runs LLM-shittily today, deterministic-crisply once an evaluator is baked in — *same
  spec*.
- **When do we write software? Never speculatively — only to compile a path a trial proved hot.**
  Makes the system shippable now (ship the interpreter) and self-improving forever.
- **Hazard:** shitty-first can throw *false negatives* (you abandon a tool because its degraded
  form was unusable, not worthless). The trial's review must separate "didn't help" from "the
  jank got in the way"; a promising-but-hobbled trial is exactly the evidence that earns baking-in.

### UI is software, not prose

Behavior is infinitely reorganizable in prose; **UI is code with a floor.** Interface
decomposes into a small **widget vocabulary** (prose block, list/checklist, table, timeline,
counter, chart, columns, bubbles, prompt box); a **view-spec** (prose) arranges widgets over a
note's data, and the **reconciler** turns manipulations (drag a block) back into note edits. A
genuinely new widget is the UI analog of adding a primitive — rare, deliberate, real
engineering, demand-driven. The **overlay** is the composable widget host; the vault is the
substrate; Obsidian renders a subset inline. Open question: the minimal general widget
vocabulary (the UI twin of the primitive basis).

---

## Lenses — structured, rebuildable projections of text

Inboxes are prose today (`- Thing (2026-07-14)`) — fine at this scale. When a store gets large,
wants queries, or wants an input-rich UI, prose grammar breaks. The fix is **not a database
you manage**; it's a **lens**: a declarative grammar (Foster/Pierce bidirectional transforms;
cf. Augeas/Boomerang) that a single generic executor uses to project a note's text into a
queryable table and back — losslessly. **Text stays the one source of truth; the table is a
derived cache, deletable and rebuildable at any moment.** This is the *data* half of the JIT
dual: `compute_wake` compiled control-flow arithmetic out of prose; the lens compiles data
schema out of prose. The LLM **authors** the lens (once, gated); it is **never in the read or
write path** — or "lossless" is a lie.

**The unifying law** (collapses roadmap #1, #2, #5 and the reconciler into one mechanism):

> Every derived surface is a `get` over the text substrate; all are rebuildable; **at most one
> per region has a `put`.**

- **Queryable table** — a `get` *with laws*; the sole `put`-holder.
- **Semantic index** (#2) — a *lossy* `get`; no laws possible → structurally read-only (which
  is why it never writes).
- **Projection notes / `derived-from:`** (#5) — a `get` whose codomain is text.
- **The reconciler** (UI edits → note edits) — the `put`, now with laws.

**The lens artifact** (on-substrate, e.g. `lenses/daily-checks.lens.yaml`): a **region
selector** (heading path / fence tag / frontmatter), a **row grammar** (ordered *templates
with typed holes* — `"- took {check:slug} to work: {answer:enum(yes,no)}"`, not regexes), and
a **fallthrough** (any unmatched line → a first-class `raw` row carrying `source_bytes`
verbatim). A template-with-typed-holes is **invertible by construction** — `get` matches and
binds, `put` substitutes into the *same* template — so parser and serializer are two readings
of one declaration and **cannot silently disagree** (which a hand-written parser + serializer
can). Two regimes: **human line-grammar** (`reading.md` items — the *hard* case; `put` must
keep untouched rows byte-verbatim) and **fenced structured block** (YAML/CSV — the *trivial*
case; the lens degenerates to parser + canonical serializer).

**Laws + the guard** (this is the prize): `get` is **total** (mess parses as raw rows, never
fails). **GetPut** is byte-identical — a no-op edit produces no diff (untouched rows keep their
bytes; in the block regime, after one canonicalizing first write). **PutGet** is exact over the
row model. The executor **asserts both on every touch** and refuses on violation. Because human
mess falls through to raw rows, the guard trips only on *lens bugs*; **human drift surfaces
instead as a rising raw-row fraction** — a watchable statistic. "Composition-by-unchecked-
string-agreement" (the `## gym bag` contract between `gym-bag-check.md` and `eod-review.md`,
today two coincident strings no third artifact checks — drift makes the failure
*indistinguishable from the empty state*) becomes composition-checked-on-every-touch.

**Write path is typed-by-default.** Raw rows exist for *read*-side losslessness, but a run must
not *produce* them lazily. Two write ops: **`put_row`** (typed, validated, template-rendered —
the default, the only one prompts encourage) and an explicit, discouraged **`put_raw`** (for
genuine freeform annotation the grammar doesn't model). A `put_row` that fails validation
**errors** — it never silently degrades to raw (silent raw-ification is how structure rots).
**`put_raw` frequency is itself the signal**: recurring raw writes of a shape are the gardener
trigger to grow the grammar (usually one new optional field), gated.

**Schema evolution.** An optional field (`(nudged: …)`) is an **optional template group**,
present in text *iff* its field is non-null. Adding one is a **backward-compatible migration** —
old rows still match (group absent → binds null → renders absent), so the laws hold and the
raw-row fraction stays ~0: a green-light change. Renaming a required anchor is **breaking** —
old sections fall through, the fraction jumps, the gate flags it *at authoring time*, not three
quiet weeks later. Either way a migration is just a gated text diff — revertable like anything.

**Seat of truth: text only; write-through on commit, never write-back.** Table-as-truth is
`resumeThreadId` at data scale (revert the note, truth doesn't revert) — forbidden; **no
table-only durable state** (everything the row model holds must render to text). The commit
boundary is **interaction-defined** (mouse-up / blur), so N drag events collapse to one write;
a fenced-block commit is a sub-ms re-serialize + CAS on the baseline sha. The exact line:
**write-back is when the system believes something the text doesn't say; optimistic UI is when
the screen shows something the system doesn't yet believe** — the first installs a second
master, the second is latency-hiding. Timer-based flushing is the trap (it desyncs belief from
truth). If a genuinely high-rate editor ever needs coalescing, the disciplined form is a
**bounded edit session**: opened/closed by *interaction* not a timer, one region under the one
`put`-holder, crash = "session lost" *shown* (dirty indicator), close = one CAS write-through.

**Church-and-state / compilation.** The lens grammar is a *program* — authored by a run,
affirmed via the gate. **Promotion through the P3 gate is compilation**: the gate is the border
between the *interpreted* regime (LLM: lossy, flexible, prose) and the *executed* regime
(machine: exact, rigid, laws). The lens is the first full citizen of the executed side — the
**deferred-*executed* write** (machinery runs the artifact exactly), dual to the
deferred-*interpreted* write the four primitives are built on. `compute_wake` was its first
instance; the lens is the second.

**Obsidian.** No CodeMirror plugin — use the projection role: render a human summary *into* the
note (summary on top, data below the fold; the viewer is markdown). The legibility spectrum:
line-grammar (structure *is* the readable text) → same-bytes + get-only lens (identical in
Obsidian, now queryable — first notch costs nothing) → denser grammars / frontmatter-per-file
(Obsidian-native `put` via Bases/Dataview) → data-dominant note (fenced block + projection
summary). Own cost: for data-dominant notes, per-change diffs stop being humanly watchable —
watchability moves up to the run **reporting properties** of the change ("shifted 0.3 mass from
9am to 2pm"). A note can migrate along this spectrum over time — that movement *is* the JIT
principle applied to data.

**Not a boundary violation.** The disposable table is not the banned "bidirectional sync with
an external system-of-record" — it isn't sovereign; write-through to one truth ≠ reconciliation
between two truths. The trap that boundary names is *write-back*, ruled out above.

**Build order (premature now — stores are tiny; three break-lines trigger it):** the first
**aggregate read across notes** grep can't fake; the first **wide record** (the probabilistic
time-block note); the first **editable UI widget**. Then, in order — (1) get-only lens +
disposable SQLite (in `.data`, rebuilt on mtime change) + query tool [= roadmap #1, with a
theory]; (2) the GetPut guard + raw-row statistic (retires the string-agreement gap — rewire
`gym-bag → eod-review` as the proving case); (3) the `put`, only when the first widget ships.
**The time-block is the right first tenant** — structured (trivial regime), run-written and
run-read, so it needs only stage 1 + a projection summary; no `put` until a UI does.

---

## The Gate — booking the fifth element (apps, surfaces, manifests)

**The honest count was never four.** When P3 became the border between the *interpreted* regime
(LLM: lossy, flexible, prose) and the *executed* regime (machine: exact, rigid, laws), and
`compute_wake` + the lens shipped as its first citizens, a fifth element entered the basis
unbooked: **the Gate** — the compilation border plus the executed regime behind it. It passes
the razor where nothing else in the app era does: a generic name (gate / compile / lens), it
earns its keep across unrelated cases (wake arithmetic, tables, the semantic index, widgets,
class grammars, future migrations), and it *definitionally cannot be pushed into prose* —
exactness-instead-of-interpretation is its entire content. Promotion through the gate **is**
compilation; an affirmed artifact is a compiled program the machine runs verbatim. The felt
sense that "something new arrived with the app platform" is right about the *something* and
wrong about the *when*: it arrived with the first lens; the widget platform is merely the first
time enough Gate-citizens sat in one directory to feel like a unit and demand a noun.

**The executed regime mirrors the interpreted one, role for role** — not new kinds, mirrored
roles a note plays across the border:

- prose grammar ↔ **lens-spec**
- **spec** (tells the *interpreted* dispatcher — the LLM on wake — what to do) ↔ **manifest**
  (tells the *executed* dispatcher — the host on load — what to bind and grant)
- LLM-run ↔ **compiled widget**

"App-ness" is nothing but *enough mirrored roles co-located in one directory to feel like a
unit* — the same feeling a memory region + an ELF header make ("a program"). Legitimate
feeling; no ontology behind it.

**An app is a macro, not a primitive.** The test that settles it: *does the app ever act as a
unit at runtime?* Walk any moment of the time-block capability — the widget renders (a lens
`get`), a block is dragged (a Channel event → a lens `put`), the daily note generates (a Run
over a spec), the morning offer arrives (`wake:` → notify). There is no instant at which "the
app" executes; it has no fetch-decode-execute of its own. *Program is not a primitive of a von
Neumann machine* — it is a memory region plus a loader convention. So:

> **app = manifest note × note-class × lens × view artifact [× specs]** — the store macro with a
> surface bolted on, one regime over. A new app needs zero framework additions.

**A surface is Channel's session mode**, not a peer of Run. It fills Channel's empty
direction×mediation cell: *bidirectional, lens-mediated, Run-free*. Its one genuinely new fact:
**it is the first vault-write path that bypasses the LLM entirely** (human → widget → `put` →
vault′; every prior write was LLM-authored or human-direct-in-markdown). It decomposes cleanly —
`surface = Channel session ∘ lens put` — so it earns a *name and laws*, not primitive status.
("Continuity" is fake: the transport is discrete messages, and liveness is a `region-changed`
trigger → push — subscription, not ticking. "Statefulness" is transport ephemera — no private
*truth*; killing a widget mid-drag loses nothing the ontology cares about.) **The five surface
laws:**

1. Every surface write passes through a `put` lens — no free writes, ever.
2. Grants live in the manifest, enforced by the host — a sandbox is an executed-regime
   invariant; prose can't hold it.
3. Session state is ephemera; its loss must be free.
4. Liveness is *subscription* (change-triggered push), never *ticking* — the vault still doesn't
   tick; the watcher does, beside the wake-scanner.
5. **A surface never originates an interruption** — presence and interruption are disjoint
   grants; a surface that wants attention goes through notify like everyone else.

*(A tempting taxonomy to resist: "run / notify / surface = three resolutions of a trigger" is a
router dispatch table, not ontology. A trigger's codomain has two kinds — a **Run**
(computation) or a **Channel act** (notify and surface-open are both Channel acts). Keep it in
the router spec; don't promote it into the basis.)*

**The manifest is a header, not an index.** It *references and never contains*: pointers (which
note-class, which lens, which view) + grants — no duplicated truth. A pointing-only manifest
cannot lie semantically; it can only **dangle**, and a dangling pointer is checkable at load
time, mechanically. (An index copies and drifts — `resumeThreadId`/one-source-of-truth failure
at capability scale.) This resolves "is the capability itself a note?": the capability is a
*distributed program*; **its name and privileges are a note — the manifest — and nothing else
about it is.**

**Note-class already exists, distributed.** A class = a **selector** (a glob like
`days/{today}.md`) + a **grammar** (a lens-spec). Both exist; the store macro was the note-class
mechanism half-noticed ("a note + a prose grammar" = a one-member class with an interpreted
schema). Discipline, not a primitive: *one grammar per class, referenced never copied* — else
two apps binding the same class drift.

**Disposition** = a manifest field naming which trigger kinds may open a surface, plus one law.
*Summoned* = an input-trigger resolution (the router opens the view). *Offered* = a wake-trigger
→ notify (the notification is the handle, never auto-imposed). **Ambient is legal, narrowly:** an
always-present surface makes *one* spatial claim, *once*, at installation (a human act);
thereafter it is furniture — a standing `get` + a change-subscription rendering silently (the
thread overlay has always run this). The boundary "presence is a delivery modifier, not an
originator" governs *interruptions*, and surface-law 5 holds it: **ambient may render and
accept; it may never notify.**

---

## Testability — unit tests for agents

The design is *unusually* testable, and for a structural reason: **because there is no private
memory, agent behavior is a pure function of (vault state, input) → (new vault state + channel
outputs).** The diff a run produces *is* the assertable output. Sovereignty ≈ observability ≈
testability. Two tiers:

**Tier 1 — deterministic unit tests (fast, every commit).** Nondeterminism is confined to the
Run, so most of the system is classically testable: scheduler dueness (frontmatter + clock →
which notes fire), `wake:` validation, min-wake computation, the dead-man scan, rate-limit /
run-mutex / arm-before-act ordering, the reconciler's mechanical fast-path, diff / revert /
baseline-sha / dirtiness, `seal:` visibility, the evaluator/query tools, and note-verb invariant
enforcement (the agent cannot rewrite/delete). The minimalism is what makes this cover so much.

**Tier 2 — behavioral evals (statistical, on change).** A corpus of `(fixture vault state,
input or wake, asserted properties of the resulting state)`. Deterministic properties assert
directly ("milk is `[x]` and nothing else changed"; "a spec exists in specs/ with a wake ~2
days out"); fuzzy properties (did the seeder carry forward *verbatim*? did the answer list the
right todos?) use an LLM judge against a rubric. Run N times; assert **pass-rate thresholds**,
not single-pass — evals are statistical, not binary. **`TESTCASES.md` is the corpus.**

- **Specs carry their own examples.** A spec may include prose fixtures ("given yesterday had
  `- [ ] email advisor`, today carries it forward"); the harness runs them. Testing is
  prose-composable, human-affirmed, lives next to the spec.
- **Tests migrate interpreted → compiled.** An eval case for a hot path becomes a deterministic
  Tier-1 test once its path is baked in. The suite hardens as the system compiles.
- **The corpus is the drift net.** Behavior lives in prose interpreted by an evolving model; the
  eval corpus is how we catch silent behavioral drift and *manage* the prose-interpretation bet.
- **Limits (own them):** statistical not binary (flaky by nature — threshold, don't assert);
  LLM-judge fallibility (rubrics + spot-checks); cost (evals run on-change, not every commit);
  never exhaustive (cover the adversarial/important cases, i.e. the battery).

---

## Generalization roadmap (ranked; each a generalization, not a new primitive)

Derived from the adversarial battery (`TESTCASES.md`). None teaches the framework a use case.
Items 1, 2, and 5 are unified by the **Lenses** section above (every derived surface is a
`get` over text; one `put` per region).

1. **Complete Run's deterministic tools** — grep/count → sandboxed evaluator + structured/
   frontmatter query, with "compile once, execute verbatim, assert." *The keystone:* it converts
   the design's worst failure class (confident wrong numbers/dates on things that matter — doses,
   taxes, DST, joins, SM-2 store rewrites) into its best pattern, and makes the "LLM writes the
   program" invariant true. Highest leverage.
2. **Semantic index** as a derived, rebuildable, read-only fifth *sense* (feeds the preamble;
   never writes → sovereignty untouched). Grep is literal; "what have I thought about X" and
   "where did I put Y" are the two highest-value queries and both die on it.
3. **Note admits attachments + a generic multimodal read verb** (and its dual: write an image
   artifact). Closes whiteboard photos, voice memos, annotated PDFs, charts — one verb.
4. **Actuator channel** — outbound payloads that cross the boundary only on explicit human fire
   (notification "send it" button; the human is always the irreversible actor). Completes the
   drafts that die in the vault (the weekly advisor email).
5. **Notes declare their own exceptions** — `scratch:` regions (agent-rewritable ephemeral
   state), `seal:` (agent-blind — makes church-and-state true at the transport layer for the
   therapy journal), `derived-from:`/`derived-at:` (provenance-stamped regenerable caches →
   legalizes hierarchical summarization/map-reduce), timezone-qualified wakes, batch-confirmed
   transformations. Invariants stay defaults; the note is where exceptions are declared.

---

## Boundaries (stay out — chasing them corrupts the design)

- **Bidirectional sync with external systems-of-record** (shared calendar, team task manager,
  bank, GitHub). Feed in, propose out, never mirror. Two-way reconciliation is a distributed-
  systems engine that shreds one-source-of-truth. (The internal lens table is *not* this — it's
  a rebuildable projection of the vault, not a second sovereign; see Lenses.)
- **Multi-user / shared state.** A second sovereign breaks every invariant at once. Digests out
  to people; never people in.
- **Sub-minute real-time / live gaze.** Belongs to the always-on overlay daemon, which reports
  *into* the vault via a channel. A vault that ticks is never watchable.
- **Autonomous irreversible world-acts** (spending money, holding secrets in plaintext). This is
  where "revertable" becomes a lie; the human stays the irreversible actor.

**Division of labor:** vault = deliberate, append-only, reviewable substrate; overlay =
live/ephemeral/rich-UI daemon reporting in via channels.

---

## Guardrails (the dumb scheduler earns its keep)

The scheduler is the one component allowed deterministic guardrail code — substrate hygiene, not
domain logic, so the razor holds:

- **Validate `wake:` at the write tool** (reject non-ISO / >1yr out / far-past) — catches LLM
  date-compilation errors at the source.
- **Dead-man scan** — "fired recently per ledger but no future wake and not retired → flag." The
  only defense against *silent schedule death*, whose failure signature is absence (no diff, no
  notification, nothing to watch).
- **Rate-limit + run-mutex** — max N runs/note/hour, one run at a time on the server. Kills
  cascade loops (A wakes B wakes A) and concurrency lost-updates.
- **Arm-before-act** — a recurring run writes its next `wake:` *before* doing work, so a crash
  leaves it scheduled (silent death → harmless re-fire).
- **Deterministic "next 24h" digest** — wakes are frontmatter, so "what fires soon" is a grep,
  not a run; also the answer to sovereignty-at-scale.
- **Sync-race guards** — runs execute only on the server against the canonical copy; ignore
  conflict-copy filenames; "fired within the last hour per ledger → skip" (double-fire guard).
- **Store line-format convention** (in `NOTES.md`) — store items are single `- ` lines, dated
  items lead with an ISO date. The cheapest insurance in the design: without it "no schema"
  becomes "no exit."
- **Cheap router tier** — the router run uses a fast/small model, escalating to a strong model
  only for real work.
- **Unsupervised ⇒ maximally conservative + always-revertable** — the worst case of an
  unwatched run is "a diff you catch tomorrow," never a quiet mutation.

---

## Year-two nervous list (with the cheapest thing to do now)

1. **LLM-compiled wakes silently dying** → validate-at-write + dead-man scan + tz in senses.
2. **Sync clobbering armed wakes / double-fires** → server-single-writer + fired-recently guard +
   ignore conflict copies.
3. **Prose stores calcifying into unparseable history** → the line-format convention *now*.
4. **Sovereignty hollowing into theater at ~20 runs/day** → per-note rate limit + the wake digest
   + an attention budget in a steering doc.
5. **Enforcement accretion feeling like surveillance** → constitutional cap on enforcement specs
   (add one, retire one) + a felt-experience prompt in the meta-review.

---

## Build order / status

**Built:** the vault substrate; the server driving Codex per run (submit / follow-up / retry /
revert; answer-vs-edit classification; confirmable create/move actions); the overlay command bar
+ session view (transcript, markdown, colored diffs, history scrub) + native rich notifications
(reply/revert) + Obsidian deep-links; per-note serialization, baseline/dirtiness, durable run
store.

**Next brick — the scheduler:** `wake:` frontmatter scanning + agent-initiated ping-sessions
(the notification → click → a chat the agent started, using the UI already built), with the
guardrails above baked in. This is what turns the system from "responds when I type" into
"reaches me on rhythms I authored." Then the morning ritual as the first prose spec.

**Then:** Run's evaluator/query tools (roadmap #1); the semantic index; the widget-host overlay.
*(Done: MCP tool use in place of string markers; the router as an editable `input:` note.)*
