# note-agent — test cases

The living suite the design is checked against. Two uses:
1. **Design pressure** — every primitive decision is validated against the whole set; a case
   that needs a domain noun in the framework is a design failure.
2. **Eval corpus** — each case becomes a Tier-2 behavioral eval (see `DESIGN.md` § Testability):
   `(fixture vault state, input or wake) → asserted properties of the resulting state`.
   Deterministic properties assert directly; fuzzy ones use an LLM judge + rubric; run N times,
   threshold on pass-rate.

Tags: **PASS** = composes cleanly from the four primitives as prose today; **GAP** = a real
expressivity hole with a named generalization (never a use case in the framework); **BOUNDARY**
= out of mission, accept it (usually → the overlay/external systems).

---

## Part 1 — composition suite (does it fall out of the primitives?)

These must all be prose over {note, trigger, run, channel}. If one needs framework code named
after it, we overfit.

- **Habit tracker** ($5/miss + weekly report) — PASS. Capture wire = a router clause ("gym done"
  → append event line to `habits.md`, echo backlink in daily note). Report = a spec, weekly
  `wake:`, tallies via count tools, enumerate-and-backlink (no bare numbers). *Stresses:*
  machine-queryable state amid prose (→ line-format convention; and Roadmap #1 evaluator for the
  sums).
- **Inbox** — PASS. Input-routed store + optional weekly wake to resurface.
- **Morning seeder / ritual** — PASS. Spec, daily `wake:`; reads yesterday READ-ONLY, seeds today
  carrying unchecked items + active intentions *verbatim*, conservative skeleton, proposes via
  gate, auto-commits skeleton by 10am (harmless new file). *Stresses:* verbatim carry-forward
  (prose written adversarially against paraphrase; diff is the backstop); supervised recurrence
  with nobody present (timeout = auto-commit, safe because seed-new-file).
- **"shave every 2 days"** — PASS. Router recognizes recurrence → drafts spec with compiled
  `wake:` → gate → affirm. Canonical draft-then-affirm from a casual utterance.
- **Spaced repetition** — PASS (the acid test). min-wake: item `due`/`ivl` fields in HTML
  comments (machine fields the agent may rewrite; item prose sacred); spec wake = earliest due.
  *Stresses:* per-item dynamic triggers as *data*, not triggers (validates the cut); large-store
  rewrites → Roadmap #1 (mechanical edits, not LLM hand-rewrite — see D14).
- **Issue tracker** (daily check-in + biweekly review) — PASS. Two wakes on one spec.
- **Intentions DAG** — PASS. Plain notes, `parents:` wikilinks written by the agent at affirm;
  edges are hedged bets *in the prose of the edge line*; staleness is the lint watcher's food.
- **Contradiction/lint watcher** — PASS. Condition-as-scheduled-run: nightly `wake:`, reads files
  since a watermark against intentions, appends a *question* (not a verdict) + notifies.
  *Stresses:* warrant (the spec is the warrant; links the intention; tone is prose); church-and-
  state (enforcement-side; reads capture, writes only its own log).
- **"Am I using this tool?"** meta-review — PASS. A spec over specs: reads specs/ + the run
  ledger for engagement, proposes retirement (move to retired/ + strip wake) via gate. Also caps
  enforcement specs and lints the router for length. *Stresses:* self-reference (the gate is the
  fixed point).
- **Trials** ("try time blocking for a week") — PASS. Router *composes* a spec + schedule +
  evidence-logging + end-of-week keep/adjust/drop review + teardown. Trial pattern = prose
  template. *Stresses:* the router as composer, not dispatcher; UI (time blocking wants a
  timeline widget — interpret-first as a list, bake in the widget if it sticks).
- **Conditional meta-rules** ("follow up daily for a week if I miss the weekly check-in") — PASS.
  A run reads evidence about another behavior and conditionally arms new wakes (self-terminating
  daily escalation). *Stresses:* observability (the watched thing must leave checkable evidence);
  robust termination (a nag that can't tell "done" is a trust-killer → deterministic checker);
  granularity (poll, not real-time); taste (enforcement accretion).

---

## Part 2 — adversarial battery (where it strains; diamond-forming pressure)

Persona: Maya, AI-safety PhD, lives in her vault, lifts, reads ~65 things/year, Whoop, files
US taxes, on a visa. Grouped by the culprit commitment.

### A — media blindness (Note is text; grep sees no pixels)
- **A1 whiteboard photos** after advisor meetings, findable by "the two-loss-basins diagram" —
  GAP → Note admits attachments + Run multimodal read verb.
- **A2 voice memos** on the walk home — GAP (same verb; adapter drops .m4a, writes `wake: now`).
- **A3 annotated PDFs** of papers, highlights → lit notes — GAP (same verb; three desires, one
  fix — why it's a diamond).
- **A4 squat form-check video** feedback — BOUNDARY (frame-accurate biomechanics + annotated-video
  output makes Run a media pipeline).

### B — deterministic exactness / high stakes (the LLM is the only computer)
- **B5 SSRI taper** "what's tonight's dose?" — GAP → evaluator tool + note-level `strict:` (dose
  arithmetic must not be an LLM coin-flip).
- **B6 quarterly estimated taxes** (sum invoices, safe-harbor) — GAP → evaluator (currency sums).
- **B7 OPT/visa window** (90 days before / 60 after, received-date controls) — GAP → evaluator +
  scheduler-checked assertions (compiler and checker must not be the same fallible model).

### C — temporal logic
- **C8 lab meeting** 2nd & 4th Tuesday except holidays — GAP → evaluator date fns + a holiday-feed
  note; cadence stays prose, arithmetic mechanical.
- **C9 Denver→London travel** — GAP → timezone-qualified `wake:` + tz in senses (naive scalar
  silently shifts every trigger 7h).
- **C10 last business day of month** runway check — GAP → same evaluator.

### D — numbers at scale (analytics, joins, time-series)
- **D11 Whoop sleep vs deep-work correlation** — Split: raw ingestion BOUNDARY (wearable cloud is
  SoR; channel appends a daily digest); analysis GAP → deterministic query over a structured
  sidecar (note + optional data shadow).
- **D12 squat e1RM trend** — GAP → evaluator computes + attachment generalization writes a chart.
- **D13 reading-log rollups** (join across 80 book notes' frontmatter) — GAP → deterministic
  frontmatter query (the single most obviously missing verb; Dataview-shaped).
- **D14 2,000 SM-2 cards** — GAP → mechanical store updates (run emits a deterministic edit, tool
  applies; the LLM decides once, the machine repeats). Same shape as B5.

### E — semantic retrieval & long-horizon synthesis (grep is literal)
- **E15 "what have I ever thought about deceptive alignment?"** (spelled 5 ways over 3 years) —
  GAP → semantic index as a read-only sense.
- **E16 annual review** synthesis — GAP → provenance-stamped derived notes (relax one-source-of-
  truth to permit *caches* of truth; map-reduce falls out via `wake: now` on shards).
- **E17 "that paper Ryan mentioned, gradient hacking maybe"** — GAP (same index). The two
  highest-value queries both die on grep — the loudest single pressure.

### F — external systems-of-record & collaboration
- **F18 shared Google Calendar**, partner moves dinner — BOUNDARY (feed in, propose out, never
  mirror; two-way sync is a distributed-systems engine).
- **F19 GitHub issues** on the shared repo — BOUNDARY (stale-mirror + a second writer).
- **F20 gym-buddy accountability pact** — BOUNDARY for shared state (outbound *her* tally exists).
- **F21 couples' grocery list** — BOUNDARY (concurrent human edits need a CRDT).

### G — outbound irreversible acts (the vault can look, not touch)
- **G22 "book a sub-$400 EAG flight"** — Split: autonomous booking BOUNDARY (an agent that spends
  breaks sovereignty); watch-and-prepare GAP → actuator channel (human fires).
- **G23 weekly advisor email** — GAP → actuator channel. Drafts perfectly, can't send; probably
  the single highest weekly-value fix.

### H — real-time / ephemeral / high-churn
- **H24 pomodoro live countdown** — BOUNDARY (overlay's job; the 25-min wake works today).
- **H25 drift nudge** "you've been in Arc 22 min" — BOUNDARY (overlay's live gaze reports summaries
  in).
- **H26 between-sets logging**, instant — GAP but the *riskiest* (a channel bound to a user-authored
  script cracks "logic-free channels" — RESIST; let the overlay own sub-10s interaction).
- **H27 a "now" surface** (status/currently-reading) — GAP → `scratch:` region (agent-rewritable,
  past-immutability intact elsewhere).

### I — volume
- **I28 import 900 Raindrop bookmarks** — GAP → channel adapters batch-write notes mechanically
  (transport, not judgment); one follow-up run curates.
- **I29 backfill 365 dailies** with new frontmatter — GAP → batch confirm (one gate, sampled
  preview, one-shot revert).

### J — privacy / security (plaintext is a confession)
- **J30 therapy journal** surfaced to the API via senses — GAP → `seal:` (agent-blind by
  declaration; makes church-and-state true at the transport layer).
- **J31 SSNs / API keys** — BOUNDARY (secrets don't belong in synced plaintext an LLM reads; say
  so out loud).

### K — rich UI
- **K32 drag-a-block semester calendar / kanban** — BOUNDARY for the framework (Obsidian plugins /
  the overlay render the same notes richly).
- **K33 spatial argument-mapping on canvas** — GAP (narrow) → generalize Note to a per-format verb
  table ("append" = "add node" on canvas).

---

## Synthesis: the diamond-forming pressures (see DESIGN.md § Roadmap)

Ranked by how much closing the gap increases generality: **(1)** complete Run's deterministic
tools (evaluator + query) — resolves all of B/C/D, 9 cases, one culprit; **(2)** semantic index;
**(3)** attachments + multimodal read; **(4)** actuator channel; **(5)** note-declared exceptions
(scratch/seal/derived/tz-wakes/batch).

**Verdict:** no missing primitive. Every GAP is a generalization of the existing four — *except*
Run's deterministic tools, which are not a fifth primitive but the *completion of the fourth*:
the design stops one tool short of its own thesis ("LLM composes, machine executes, human
warrants").
