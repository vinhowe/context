import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { createTwoFilesPatch } from "diff";
import type {
  NoteTarget,
  RunEvent,
  RunRecord,
  ServerMessage,
} from "@note-agent/shared";
import { ACTION_MARKERS } from "@note-agent/shared";
import { config } from "./config.js";
import { runCodex } from "./codex-runner.js";
import { RunStore } from "./run-store.js";
import {
  resolveNotePath,
  workingDirFor,
  snapshot,
  revertTo,
  isClean,
  createNote,
  moveNote,
} from "./note-store.js";

type Emit = (msg: ServerMessage) => void;

export class Engine {
  private store = new RunStore();
  /** Per-note serialization: edits to a given file never overlap. */
  private chains = new Map<string, Promise<unknown>>();
  /** In-flight runs, for cancellation. */
  private inflight = new Map<string, AbortController>();

  constructor(private emit: Emit) {}

  async init(): Promise<void> {
    await this.store.init();
  }

  listRuns(limit?: number): RunRecord[] {
    return this.store.list(limit);
  }

  cancel(runId: string): void {
    this.inflight.get(runId)?.abort();
  }

  // ---- public operations ------------------------------------------------

  /** Fire a new session (new Codex thread) editing a note. Defaults to today. */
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
      const noteRel = this.noteRel(rec);
      const prompt = this.buildInitialPrompt(noteRel, text, await this.policyText());
      await this.execute(rec, prompt, images, null, true);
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
      const prompt = this.buildFollowUpPrompt(this.noteRel(rec), text);
      await this.execute(rec, prompt, undefined, rec.threadId, false);
    });
  }

  /** Reset the note to the run's baseline and redo the whole thing with feedback. */
  async retry(runId: string, feedback: string): Promise<void> {
    const rec = this.store.get(runId);
    if (!rec) return;
    await this.enqueue(rec.notePath, async () => {
      const baseline = await this.baselineContent(rec);
      if (baseline === null || rec.baselineSha === null) {
        this.failRun(rec, "No baseline to reset to.");
        return;
      }
      const guard = rec.postSha ?? rec.baselineSha;
      if (!(await revertTo(rec.notePath, baseline, guard))) {
        this.emit({ type: "note.dirty", notePath: rec.notePath, dirty: true });
        this.emit({ type: "run.error", runId, message: "Note edited since the last agent write — retry refused." });
        return;
      }
      rec.status = "running";
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
      this.emitEvent(rec, { kind: "user_message", text: `↺ ${feedback}` });
      const prompt = this.buildRetryPrompt(this.noteRel(rec), feedback);
      await this.execute(rec, prompt, undefined, rec.threadId, false);
    });
  }

  /** Revert the note to the run's baseline (only if not dirtied since). */
  async revert(runId: string): Promise<void> {
    const rec = this.store.get(runId);
    if (!rec || rec.postSha === null) return;
    await this.enqueue(rec.notePath, async () => {
      const baseline = await this.baselineContent(rec);
      if (baseline === null) return;
      if (!(await revertTo(rec.notePath, baseline, rec.postSha!))) {
        this.emit({ type: "note.dirty", notePath: rec.notePath, dirty: true });
        return;
      }
      rec.status = "reverted";
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
    });
  }

  async noteClean(runId: string): Promise<boolean> {
    const rec = this.store.get(runId);
    if (!rec || rec.postSha === null) return false;
    return isClean(rec.notePath, rec.postSha);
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

  private buildInitialPrompt(noteRel: string, userText: string, policy: string): string {
    return [
      "You maintain my Obsidian markdown notes and can also answer questions about them.",
      `You may read and edit ONLY the file \`${noteRel}\` (relative to your working directory). Never modify any other file.`,
      "",
      "First decide what my input needs:",
      "- If it is a QUESTION or a request for information (e.g. 'what are my todos?'), answer it directly from the file's current contents in your reply, and do NOT edit the file.",
      "- If it is an INSTRUCTION or a thought to record, make the minimal edit to honor it (create the file if it doesn't exist).",
      "- If I ask you to OPEN an existing note, do not edit anything; find its vault-relative path (you may `ls` to look) and output a line exactly: `OPEN: <path>`",
      "- If I ask you to CREATE a new note, do NOT create it yourself. Propose a sensible vault-relative path and a short title, and output a line exactly: `PROPOSE_CREATE: <path> | <title>` (you may `ls` to pick a good folder).",
      "- If I ask you to MOVE or relocate a note to a different folder, do NOT move it yourself. Find its current vault-relative path and the destination path (KEEP THE SAME FILENAME), and output a line exactly: `PROPOSE_MOVE: <from> | <to>`",
      "When genuinely ambiguous, prefer answering over editing.",
      "",
      "## Editing principles (when you do edit)",
      policy.trim() || "(none provided)",
      "",
      "## My input (verbatim)",
      userText,
      "",
      "Keep replies brief and to the point. When editing: place freeform thoughts under a sensible heading, check off or append list items as appropriate, preserve everything else, make the minimal edit, and add no meta-commentary to the file.",
    ].join("\n");
  }

  private buildFollowUpPrompt(noteRel: string, userText: string): string {
    return [
      `Continue with \`${noteRel}\`. Same rules: if my message is a question, answer it from the file's current contents without editing; if it's an instruction, make the minimal edit and keep your previous edits unless I ask otherwise.`,
      "",
      "## My follow-up",
      userText,
      "",
      "Keep replies brief. Add no meta-commentary to the file.",
    ].join("\n");
  }

  private buildRetryPrompt(noteRel: string, feedback: string): string {
    return [
      `The file \`${noteRel}\` was reset to before your edits. Redo the edit from scratch, taking this feedback into account:`,
      "",
      feedback,
      "",
      "Follow the same editing principles. Make the minimal edit that honors the intent.",
    ].join("\n");
  }

  private newRecord(target: NoteTarget, notePath: string, text: string): RunRecord {
    const t = new Date().toISOString();
    return {
      id: randomUUID(),
      threadId: null,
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
      createdAt: t,
      updatedAt: t,
    };
  }

  private diffOf(notePath: string, before: string, after: string): string {
    const label = relative(config.vaultDir, notePath) || notePath;
    return createTwoFilesPatch(label, label, before, after, "before", "after");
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

  private async execute(
    rec: RunRecord,
    codexPrompt: string,
    images: { name: string; dataBase64: string }[] | undefined,
    resumeThreadId: string | null,
    recordBaseline: boolean,
  ): Promise<void> {
    const notePath = rec.notePath;
    const workingDir = workingDirFor(rec.target);

    const before = await snapshot(notePath);
    if (recordBaseline) {
      rec.baselineSha = before.sha;
      await this.store.saveBaseline(rec.id, before.content);
    }
    await this.store.save(rec);

    const ac = new AbortController();
    this.inflight.set(rec.id, ac);
    try {
      const result = await runCodex({
        workingDir,
        prompt: codexPrompt,
        resumeThreadId,
        images,
        onEvent: (e) => this.emitEvent(rec, e),
        signal: ac.signal,
      });

      const after = await snapshot(notePath);
      rec.threadId = result.threadId ?? rec.threadId;
      rec.postSha = after.sha;
      const diff = this.diffOf(notePath, before.content, after.content);
      rec.diff = diff;
      if (hasChanges(diff)) this.emitEvent(rec, { kind: "diff", text: diff });
      rec.summary = result.summary;
      if (result.usage) rec.billing = { mode: "subscription", usage: result.usage };
      rec.status = result.exitCode === 0 ? "done" : "error";
      if (result.exitCode !== 0) rec.error = `codex exited ${result.exitCode}`;
      if (rec.status === "done") this.applyActionMarkers(rec);
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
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

  /** Parse OPEN: / PROPOSE_CREATE: markers from the agent's messages. */
  private applyActionMarkers(rec: RunRecord): void {
    const text = rec.events
      .filter((e) => e.kind === "agent_message")
      .map((e) => e.text ?? "")
      .join("\n");
    const create = text.match(ACTION_MARKERS.create);
    if (create) {
      rec.pendingAction = { kind: "create_note", path: create[1]!.trim(), title: create[2]!.trim() };
      return;
    }
    const move = text.match(ACTION_MARKERS.move);
    if (move) {
      rec.pendingAction = { kind: "move_note", from: move[1]!.trim(), to: move[2]!.trim() };
      return;
    }
    const open = text.match(ACTION_MARKERS.open);
    if (open) this.emit({ type: "open_note", path: open[1]!.trim() });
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

/** A unified patch has changes if any +/- line exists beyond the ---/+++ headers. */
function hasChanges(diff: string): boolean {
  for (const line of diff.split("\n")) {
    if ((line.startsWith("+") && !line.startsWith("+++")) || (line.startsWith("-") && !line.startsWith("---"))) {
      return true;
    }
  }
  return false;
}
