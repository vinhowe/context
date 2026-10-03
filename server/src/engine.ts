import { randomUUID } from "node:crypto";
import { readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { relative, join, dirname } from "node:path";
import { snapshotMd, changedFiles, combinedDiff, type FileChange } from "./scheduler/vault-snapshot.js";
import type {
  NoteTarget,
  PendingAction,
  RunEvent,
  RunRecord,
  ServerMessage,
} from "@note-agent/shared";
import { config } from "./config.js";
import { runCodex } from "./codex-runner.js";
import { findRouter, ensureRouter } from "./router.js";
import { RunStore } from "./run-store.js";
import { resolveNotePath, workingDirFor, createNote, moveNote } from "./note-store.js";
import { recordSelfWrite } from "./self-writes.js";
import { ensureDailyNote } from "./daily-note.js";
import { addProposal, type Proposal } from "./proposals.js";
import { upsertTranscript } from "./transcripts.js";
import { renderRecent, firstLine } from "./recent.js";

type Emit = (msg: ServerMessage) => void;

/** Every bar turn ends with the agent's own one-line recap — the reply line future runs see.
 *  Gated by config.wrapUp; when off, the window falls back to the truncated last message. */
const WRAP_UP_RULE = config.wrapUp
  ? [
      "Finish EVERY turn by calling the `wrap_up` tool with a one-line recap of what you did or answered (after any edits, as your last action). Future runs see only that line of this exchange.",
    ]
  : [];

export class Engine {
  private store = new RunStore();
  /** Per-note serialization: edits to a given file never overlap. */
  private chains = new Map<string, Promise<unknown>>();
  /** In-flight runs, for cancellation. */
  private inflight = new Map<string, AbortController>();

  constructor(private emit: Emit) {}

  /** Set by the server: called whenever the proposal backlog changes (add/approve/decline). */
  onProposalsChanged: (() => void) | null = null;

  async init(): Promise<void> {
    await this.store.init();
    const router = await ensureRouter();
    if (router === null) {
      console.warn("[note-agent] multiple `input: true` router notes — bar input errors until one remains");
    } else {
      console.log(`[note-agent] router: ${router}`);
    }
  }

  listRuns(limit?: number): RunRecord[] {
    return this.store.list(limit);
  }

  /** A notification from the system itself (no run behind it) — e.g. a scheduler
   *  guardrail flag. Goes through the same emit path, so the offline backlog holds it. */
  systemNotify(body: string, open?: string): void {
    this.emit({ type: "notify", runId: "system", body, ...(open ? { open } : {}) });
  }

  cancel(runId: string): void {
    this.inflight.get(runId)?.abort();
  }

  /** Handle a structured tool call from a run (via the MCP bridge). Replaces marker parsing:
   *  a tool call is unambiguously an action; its args are data. */
  async handleToolCall(runId: string, tool: string, args: any): Promise<{ ok: boolean; error?: string }> {
    const rec = this.store.get(runId);
    if (!rec) return { ok: false, error: "unknown run" };
    switch (tool) {
      case "notify": {
        const body = String(args?.body ?? "").trim();
        if (!body) return { ok: false, error: "empty body" };
        const suggestions = Array.isArray(args?.suggestions)
          ? args.suggestions.map((s: unknown) => String(s)).filter(Boolean)
          : undefined;
        const open = typeof args?.open === "string" && args.open.trim() ? args.open.trim() : undefined;
        this.emitEvent(rec, {
          kind: "notify",
          text: body,
          ...(suggestions ? { suggestions } : {}),
          ...(open ? { open } : {}),
        });
        this.emit({
          type: "notify",
          runId: rec.id,
          body,
          ...(suggestions ? { suggestions } : {}),
          ...(open ? { open } : {}),
        });
        return { ok: true };
      }
      case "open_note": {
        const path = String(args?.path ?? "").trim();
        if (!path) return { ok: false, error: "empty path" };
        this.emitEvent(rec, { kind: "info", text: `opened ${path}` });
        this.emit({ type: "open_note", path });
        return { ok: true };
      }
      case "propose_note": {
        const path = String(args?.path ?? "").trim();
        const title = String(args?.title ?? "").trim();
        if (!path) return { ok: false, error: "empty path" };
        return this.propose(rec, { kind: "create_note", path, title });
      }
      case "propose_move": {
        const from = String(args?.from ?? "").trim();
        const to = String(args?.to ?? "").trim();
        if (!from || !to) return { ok: false, error: "need from and to" };
        return this.propose(rec, { kind: "move_note", from, to });
      }
      case "propose_intake": {
        // The settle run drafting an intake proposal — an INTENT, never a diff. It goes
        // to the overlay's approval backlog; nothing is applied until approved.
        const intent = String(args?.intent ?? "").trim();
        const source = String(args?.source ?? "").trim();
        if (!intent) return { ok: false, error: "empty intent" };
        const p = addProposal(intent, source || rec.notePath);
        if (!p) return { ok: true }; // proposed before (approved, declined, or expired) — silently absorbed
        this.emitEvent(rec, { kind: "info", text: `proposed: ${intent}` });
        this.onProposalsChanged?.();
        return { ok: true };
      }
      case "propose_spec": {
        const path = String(args?.path ?? "").trim();
        const summary = String(args?.summary ?? "").trim();
        const content = String(args?.content ?? "");
        if (!path || !content.trim()) return { ok: false, error: "need path and content" };
        return this.propose(rec, { kind: "create_spec", path, summary, content });
      }
      case "wrap_up": {
        // The agent's own one-line recap of this turn — the reply line of the recency window.
        // A follow-up turn overwrites it: the window shows the exchange's latest state.
        const summary = firstLine(String(args?.summary ?? ""), 160);
        if (!summary) return { ok: false, error: "empty summary" };
        rec.recap = summary;
        await this.store.save(rec);
        this.emit({ type: "run.updated", run: rec });
        return { ok: true };
      }
      default:
        return { ok: false, error: `unknown tool: ${tool}` };
    }
  }

  /** Record a pending action from a proposal tool and surface it for confirmation. */
  private async propose(rec: RunRecord, action: PendingAction): Promise<{ ok: boolean }> {
    rec.pendingAction = action;
    this.emitEvent(rec, {
      kind: "info",
      text:
        action.kind === "create_note"
          ? `proposed note ${action.path}`
          : action.kind === "move_note"
            ? `proposed move ${action.from} → ${action.to}`
            : `proposed spec ${action.path}`,
    });
    await this.store.save(rec);
    this.emit({ type: "run.updated", run: rec });
    return { ok: true };
  }

  // ---- public operations ------------------------------------------------

  /** Fire a new session from bar input. The routing prose comes from the `input: true`
   *  router note (editable in the vault); freeform thoughts are recorded in the target
   *  note (today by default), everything else happens through tools. */
  async submit(
    target: NoteTarget,
    text: string,
    images?: { name: string; dataBase64: string }[],
  ): Promise<string> {
    const notePath = resolveNotePath(target);
    const rec = this.newRecord(target, notePath, text);
    await this.store.save(rec);
    this.emit({ type: "run.started", run: rec });

    void this.enqueue(notePath, async () => {
      this.emitEvent(rec, { kind: "user_message", text });
      const router = await findRouter();
      if (!router.ok) {
        this.failRun(
          rec,
          router.kind === "none"
            ? "No router note found (a note with `input: true` frontmatter)."
            : `Multiple router notes carry \`input: true\` — expected exactly one: ${router.paths.join(", ")}`,
        );
        return;
      }
      const noteRel = this.noteRel(rec);
      const recent = renderRecent(this.store.list(), rec.id);
      const prompt = this.buildRouterPrompt(router.router.prose, noteRel, text, await this.policyText(), recent);
      await this.execute(rec, prompt, images, null);
    });
    return rec.id;
  }

  /** Continue a session (resume its thread) with another message, additively. */
  async followUp(runId: string, text: string): Promise<void> {
    const rec = this.store.get(runId);
    if (!rec) return;
    await this.enqueue(rec.notePath, async () => {
      rec.pendingAction = null; // chatting instead of confirming dismisses the proposal
      rec.status = "running";
      rec.turns.push({ at: new Date().toISOString(), text });
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
      this.emitEvent(rec, { kind: "user_message", text });
      const prompt =
        rec.initiator === "scheduled"
          ? this.buildScheduledFollowUpPrompt(this.noteRel(rec), text)
          : this.buildFollowUpPrompt(text);
      await this.execute(rec, prompt, undefined, rec.threadId);
    });
  }

  /** Undo the run's edits and redo them from scratch with feedback. */
  async retry(runId: string, feedback: string): Promise<void> {
    const rec = this.store.get(runId);
    if (!rec) return;
    await this.enqueue(rec.notePath, async () => {
      await this.applyReset(rec);
      rec.status = "running";
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
      this.emitEvent(rec, { kind: "user_message", text: `↺ ${feedback}` });
      const prompt = this.buildRetryPrompt(feedback);
      await this.execute(rec, prompt, undefined, rec.threadId);
    });
  }

  /** Fire a scheduled spec: an agent-initiated run that executes the note's own prose,
   *  editing whatever notes it directs (multi-file diff). The note's wake was already
   *  cleared by the executor (arm-before-act); a recurring spec re-arms as part of its work. */
  async fireScheduled(noteRel: string): Promise<string | null> {
    const notePath = join(config.vaultDir, noteRel);
    let body: string;
    try {
      body = await readFile(notePath, "utf8");
    } catch {
      return null; // note vanished
    }
    const rec = this.newRecord({ kind: "path", path: noteRel }, notePath, `⏰ ${noteRel}`, "scheduled");
    await this.store.save(rec);
    this.emit({ type: "run.started", run: rec });

    await this.enqueue(notePath, async () => {
      const prompt = this.buildScheduledPrompt(noteRel, body, await this.policyText());
      await this.execute(rec, prompt, undefined, null);
    });
    return rec.id;
  }

  /** The vault settled after hand edits: read the dirty notes and DRAFT intake proposals
   *  (via the propose_intake tool) for clearly inbox-shaped additions. Edits nothing. */
  async fireSettle(dirtyPaths: string[]): Promise<string | null> {
    const router = await findRouter();
    if (!router.ok) return null;
    const notePath = join(config.vaultDir, dirtyPaths[0] ?? "");
    const rec = this.newRecord(
      { kind: "path", path: dirtyPaths[0] ?? "" },
      notePath,
      `✎ settled: ${dirtyPaths.join(", ")}`,
      "system", // quiet like scheduled, but NOT dead-man scanned (its notePath is no spec)
    );
    await this.store.save(rec);
    this.emit({ type: "run.started", run: rec });
    await this.enqueue(notePath, async () => {
      const prompt = this.buildSettlePrompt(dirtyPaths, router.router.prose);
      await this.execute(rec, prompt, undefined, null);
    });
    return rec.id;
  }

  /** An approved proposal: apply its intent FRESH against the files as they are now —
   *  never a stored diff. Idempotent: if the item is already there, do nothing. */
  async applyProposal(p: Proposal): Promise<string> {
    const rec = this.newRecord({ kind: "today" }, resolveNotePath({ kind: "today" }), `✓ ${p.intent}`, "system");
    await this.store.save(rec);
    this.emit({ type: "run.started", run: rec });
    await this.enqueue(rec.notePath, async () => {
      const prompt = [
        `It is ${new Date().toISOString()}. I just approved this intake action — apply it now:`,
        "",
        p.intent,
        "",
        `(It was drafted from \`${p.source}\`. The files may have changed since — apply the intent against their CURRENT state. If the item is already present in its target, do nothing. Make the minimal edit; add no meta-commentary; edit nothing else. Reply in one short line.)`,
      ].join("\n");
      await this.execute(rec, prompt, undefined, null);
    });
    return rec.id;
  }

  private buildSettlePrompt(dirtyPaths: string[], routerProse: string): string {
    return [
      `It is ${new Date().toISOString()}. I hand-edited these notes and have now stopped (they've settled):`,
      ...dirtyPaths.map((p) => `- \`${p}\``),
      "",
      "Read them. Using the routing policy below, look ONLY for clearly inbox-shaped additions I wrote by hand — grammar-prefixed lines (`shopping list: X`, `cause-effect: X -> Y`, `stimulus: X`, …), list items under store-shaped headings (e.g. `## Shopping`), reading items — that are NOT already in their target store note.",
      "",
      "For each one, call the `propose_intake` tool with:",
      '- `intent`: one imperative line describing the exact application, e.g. `add "milk" to shopping list.md under ## Inbox` — precise enough that a later run can apply it against changed files.',
      "- `source`: the note it came from.",
      "",
      "STRICT RULES: Do NOT edit any file. Do NOT propose from free prose — only unambiguous, inbox-shaped lines; when in doubt, leave it alone. Do NOT propose items already in their store. Do not call notify. If nothing qualifies, do nothing and reply 'nothing to propose'.",
      "",
      "## Routing policy (from my router note)",
      routerProse,
    ].join("\n");
  }

  /** Undo a run's edits (restore every file it changed), unless edited since. */
  async revert(runId: string): Promise<void> {
    const rec = this.store.get(runId);
    if (!rec) return;
    await this.enqueue(rec.notePath, async () => {
      await this.applyReset(rec);
      rec.status = "reverted";
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
    });
  }

  // ---- internals --------------------------------------------------------

  private noteRel(rec: RunRecord): string {
    const wd = workingDirFor(rec.target);
    return relative(wd, rec.notePath) || rec.notePath;
  }

  private enqueue<T>(notePath: string, task: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(notePath) ?? Promise.resolve();
    const next = prev.then(task, task);
    this.chains.set(notePath, next.catch(() => {}));
    return next;
  }

  private async policyText(): Promise<string> {
    return readFile(config.notesPolicyPath, "utf8").catch(() => "");
  }

  /** Thin mechanical frame around the router note's prose: the routing DECISIONS live in the
   *  editable note; the server supplies only the mechanical facts (time, the write-sink note,
   *  policy, the input). "LLM writes the program; the machine executes." */
  private buildRouterPrompt(
    routerProse: string,
    noteRel: string,
    userText: string,
    policy: string,
    recent = "",
  ): string {
    return [
      `It is ${new Date().toISOString()}. You maintain my Obsidian markdown notes and answer questions about them.`,
      `Record freeform thoughts in \`${noteRel}\` (today's daily note; create it if missing). When my input clearly belongs in a particular note — a store like a reading list, or a project/topic note — file it there instead, creating the note if it doesn't exist. Prefer appending under a sensible heading; make minimal edits and preserve everything else. For actions that aren't note edits, use your tools: open_note, propose_move, propose_spec, notify.`,
      ...(recent
        ? [
            "",
            "## Recent exchanges (my last few bar inputs, oldest first: what I typed, → what changed, ↩ your recap)",
            "Use these for continuity — a pronoun, a 'that', or a follow-on thought usually refers to one of them. Don't redo anything already done here.",
            recent,
          ]
        : []),
      "",
      "## Routing policy (from my router note — I edit this in Obsidian)",
      routerProse || "(the router note is empty)",
      "",
      "## Editing principles (when you do edit)",
      policy.trim() || "(none provided)",
      "",
      "## What I typed (verbatim)",
      userText,
      "",
      "Keep replies brief and to the point. When editing: place freeform thoughts under a sensible heading, check off or append list items as appropriate, preserve everything else, make the minimal edit, and add no meta-commentary to the file.",
      ...WRAP_UP_RULE,
    ].join("\n");
  }

  private buildFollowUpPrompt(userText: string): string {
    return [
      "Continue. If my message is a question, answer it from the notes without editing; if it's an instruction, make the minimal edit (in whatever note it concerns) and keep your previous edits unless I ask otherwise.",
      "",
      "## My follow-up",
      userText,
      "",
      "Keep replies brief. Add no meta-commentary to the files.",
      ...WRAP_UP_RULE,
    ].join("\n");
  }

  private buildScheduledFollowUpPrompt(noteRel: string, reply: string): string {
    return [
      `You are the scheduled spec \`${noteRel}\`. I just replied to its last notification:`,
      "",
      reply,
      "",
      `Respond to my reply, editing whatever notes it concerns (usually just this spec \`${noteRel}\`). If I asked to snooze / reschedule / postpone, set the spec's \`wake:\` — COMPUTE it with the shell (e.g. \`date -u -d '+10 minutes' +%Y-%m-%dT%H:%M:%SZ\`), never write a timestamp you worked out yourself. If I said done / dismiss, leave the wake cleared. Otherwise do what the reply asks (e.g. mark an item read in the note where it lives). Do NOT re-send the reminder (do not call the notify tool) unless I explicitly asked. Keep the edit minimal and your reply brief.`,
    ].join("\n");
  }

  private buildScheduledPrompt(noteRel: string, body: string, policy: string): string {
    return [
      `It is ${new Date().toISOString()}. You are running a scheduled note (a "spec"): \`${noteRel}\`.`,
      "Execute the instructions in its body below. You MAY read and edit any note in the vault as the instructions direct — but make the minimal edits that honor them and touch nothing they don't call for.",
      `This note's \`wake:\` frontmatter was just cleared. If its instructions are recurring, set \`${noteRel}\`'s next \`wake:\` — COMPUTE the timestamp with the shell (e.g. \`date -u -d '+2 days 09:00' +%Y-%m-%dT%H:%M:%SZ\`), never write one you worked out yourself. If it is one-shot, leave the wake cleared.`,
      "If the instructions are a question or a no-op today, do nothing and say so briefly.",
      'To send me a message or reminder, call the `notify` tool with `body` (and optional `suggestions` like ["snooze 10 min","done"]). For a pure reminder, just call notify and edit no note. If I later reply (e.g. "snooze 10 min"), reschedule by setting this note\'s `wake:` accordingly.',
      "",
      "## Editing principles",
      policy.trim() || "(none provided)",
      "",
      `## The spec (\`${noteRel}\`)`,
      body,
    ].join("\n");
  }

  private buildRetryPrompt(feedback: string): string {
    return [
      "Your previous edits were undone. Redo them from scratch, taking this feedback into account:",
      "",
      feedback,
      "",
      "Follow the same editing principles. Make the minimal edits that honor the intent.",
    ].join("\n");
  }

  private newRecord(
    target: NoteTarget,
    notePath: string,
    text: string,
    initiator: "user" | "scheduled" | "system" = "user",
  ): RunRecord {
    const t = new Date().toISOString();
    return {
      id: randomUUID(),
      threadId: null,
      initiator,
      target,
      notePath,
      status: "running",
      turns: [{ at: t, text }],
      events: [],
      baselineSha: null,
      postSha: null,
      diff: null,
      billing: null,
      summary: null,
      error: null,
      pendingAction: null,
      recap: null,
      createdAt: t,
      updatedAt: t,
    };
  }

  private emitEvent(rec: RunRecord, event: Partial<RunEvent> & { kind: RunEvent["kind"] }): void {
    const full: RunEvent = { at: event.at ?? new Date().toISOString(), ...event };
    rec.events.push(full);
    void this.store.save(rec);
    this.emit({ type: "run.event", runId: rec.id, event: full });
  }

  private async baselineContent(rec: RunRecord): Promise<string | null> {
    return this.store.loadBaseline(rec.id);
  }

  /** The single run driver for every kind of run (bar, email, follow-up, retry, scheduled).
   *  Snapshots the vault's markdown before and after, so the run may edit whatever notes it
   *  needs; the diff and the before-images (for revert) span all changed files. */
  private async execute(
    rec: RunRecord,
    codexPrompt: string,
    images: { name: string; dataBase64: string }[] | undefined,
    resumeThreadId: string | null,
  ): Promise<void> {
    const workingDir = workingDirFor(rec.target);
    // Today's daily note exists before any run touches the vault — created here (from the
    // template), never by the model — and before the baseline snapshot, so a run's diff and
    // revert never treat the skeleton as the run's own edit.
    await ensureDailyNote();
    const before = await snapshotMd(config.vaultDir);

    const ac = new AbortController();
    this.inflight.set(rec.id, ac);
    try {
      const result = await runCodex({
        workingDir,
        prompt: codexPrompt,
        resumeThreadId,
        images,
        runId: rec.id,
        onEvent: (e) => {
          this.emitEvent(rec, e);
          // Register run writes the moment they happen — the vault watcher fires ~300ms
          // after the write, mid-run, and must not mistake it for a hand edit.
          if (e.kind === "file_change" && e.paths) void this.registerRunWrites(e.paths);
        },
        signal: ac.signal,
      });

      const changes = changedFiles(before, await snapshotMd(config.vaultDir));
      // Run edits are machine writes: register them so the watcher's settle pipeline
      // never mistakes the system's own work for a hand edit.
      for (const c of changes) recordSelfWrite(c.path, c.after);
      rec.threadId = result.threadId ?? rec.threadId;
      rec.diff = combinedDiff(changes);
      if (changes.length) this.emitEvent(rec, { kind: "diff", text: rec.diff });
      await this.store.saveBaseline(rec.id, JSON.stringify(changes));
      rec.summary = result.summary;
      if (result.usage) rec.billing = { mode: "subscription", usage: result.usage };
      rec.status = result.exitCode === 0 ? "done" : "error";
      if (result.exitCode !== 0)
        rec.error = `codex exited ${result.exitCode}` + (result.failure ? `: ${result.failure.slice(0, 300)}` : "");
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
      // Archive overlay requests (bar/voice/email) in `overlay transcripts.md`, newest first.
      if (rec.initiator === "user") void upsertTranscript(rec);
    } catch (err: any) {
      if (ac.signal.aborted) {
        rec.status = "canceled";
        await this.store.save(rec);
        this.emit({ type: "run.updated", run: rec });
      } else {
        this.failRun(rec, err?.message ?? String(err));
      }
    } finally {
      this.inflight.delete(rec.id);
    }
  }

  private async registerRunWrites(relPaths: string[]): Promise<void> {
    for (const rel of relPaths) {
      const content = await readFile(join(config.vaultDir, rel), "utf8").catch(() => null);
      if (content !== null) recordSelfWrite(rel, content);
    }
  }

  /** Restore the files a run changed to their pre-run content, skipping any that were edited
   *  since (protects manual/sync edits). Shared by revert and retry. */
  private async applyReset(rec: RunRecord): Promise<void> {
    const raw = await this.baselineContent(rec);
    if (!raw) return;
    let changes: FileChange[];
    try {
      changes = JSON.parse(raw) as FileChange[];
    } catch {
      return;
    }
    for (const c of changes) {
      const abs = join(config.vaultDir, c.path);
      const cur = await readFile(abs, "utf8").catch(() => "");
      if (cur !== c.after) continue; // edited since — leave it
      if (c.before === "") await rm(abs, { force: true }).catch(() => {});
      else {
        recordSelfWrite(c.path, c.before);
        await writeFile(abs, c.before, "utf8");
      }
    }
  }

  /** Confirm a run's pending action (create the proposed note, then open it). */
  async confirmAction(runId: string): Promise<void> {
    const rec = this.store.get(runId);
    if (!rec?.pendingAction) return;
    const action = rec.pendingAction;
    if (action.kind === "create_note") {
      const rel = await createNote(action.path, action.title);
      rec.pendingAction = null;
      rec.status = "done";
      this.emitEvent(rec, { kind: "info", text: `Created ${rel}` });
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
      // Overlay ensures it exists locally on photon before opening (beats sync latency).
      this.emit({ type: "open_note", path: rel, create: true, title: action.title });
    } else if (action.kind === "move_note") {
      const { from, to } = await moveNote(action.from, action.to);
      rec.pendingAction = null;
      rec.status = "done";
      this.emitEvent(rec, { kind: "info", text: `Moved ${from} → ${to}` });
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
      this.emit({ type: "move_note", from, to });
    } else if (action.kind === "create_spec") {
      const rel = action.path.endsWith(".md") ? action.path : `${action.path}.md`;
      const abs = join(config.vaultDir, rel);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, action.content.endsWith("\n") ? action.content : `${action.content}\n`, "utf8");
      rec.pendingAction = null;
      rec.status = "done";
      this.emitEvent(rec, { kind: "info", text: `Created spec ${rel} — the scheduler will run it.` });
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
    }
  }

  private failRun(rec: RunRecord, message: string): void {
    rec.status = "error";
    rec.error = message;
    void this.store.save(rec);
    this.emit({ type: "run.error", runId: rec.id, message });
    this.emit({ type: "run.updated", run: rec });
  }
}
