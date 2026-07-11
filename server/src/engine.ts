import { randomUUID } from "node:crypto";
import { readFile, writeFile, rm } from "node:fs/promises";
import { relative, join } from "node:path";
import { createTwoFilesPatch } from "diff";
import { snapshotMd, changedFiles, combinedDiff, type FileChange } from "./scheduler/vault-snapshot.js";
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
      const prompt =
        rec.initiator === "scheduled"
          ? this.buildScheduledFollowUpPrompt(this.noteRel(rec), text)
          : this.buildFollowUpPrompt(this.noteRel(rec), text);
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
      const before = await snapshotMd(config.vaultDir);
      const prompt = this.buildScheduledPrompt(noteRel, body, await this.policyText());
      const turnStart = rec.events.length;
      const ac = new AbortController();
      this.inflight.set(rec.id, ac);
      try {
        const result = await runCodex({
          workingDir: config.vaultDir,
          prompt,
          resumeThreadId: null,
          onEvent: (e) => this.emitEvent(rec, e),
          signal: ac.signal,
        });
        const changes = changedFiles(before, await snapshotMd(config.vaultDir));
        rec.threadId = result.threadId ?? rec.threadId;
        rec.diff = combinedDiff(changes);
        if (changes.length) this.emitEvent(rec, { kind: "diff", text: rec.diff });
        await this.store.saveBaseline(rec.id, JSON.stringify(changes));
        rec.summary = result.summary;
        if (result.usage) rec.billing = { mode: "subscription", usage: result.usage };
        rec.status = result.exitCode === 0 ? "done" : "error";
        if (result.exitCode !== 0) rec.error = `codex exited ${result.exitCode}`;
        if (rec.status === "done") this.emitNotifications(rec, turnStart);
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
    });
    return rec.id;
  }

  /** Revert the note to the run's baseline (only if not dirtied since). */
  async revert(runId: string): Promise<void> {
    const rec = this.store.get(runId);
    if (!rec) return;
    if (rec.initiator === "scheduled") return this.revertScheduled(rec);
    if (rec.postSha === null) return;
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

  private buildScheduledFollowUpPrompt(noteRel: string, reply: string): string {
    return [
      `You are the scheduled spec \`${noteRel}\`. I just replied to its last notification:`,
      "",
      reply,
      "",
      `Adjust the spec, editing only \`${noteRel}\`. If I asked to snooze / reschedule / postpone, set its \`wake:\` frontmatter to the right time — COMPUTE it with the shell (e.g. \`date -u -d '+10 minutes' +%Y-%m-%dT%H:%M:%SZ\`), never write a timestamp you worked out yourself. If I said done / dismiss, leave the wake cleared. Do NOT re-send the reminder or output a NOTIFY/SUGGEST line unless I explicitly asked to be reminded again right now. Make the minimal edit and keep your reply brief.`,
    ].join("\n");
  }

  private buildScheduledPrompt(noteRel: string, body: string, policy: string): string {
    return [
      `It is ${new Date().toISOString()}. You are running a scheduled note (a "spec"): \`${noteRel}\`.`,
      "Execute the instructions in its body below. You MAY read and edit any note in the vault as the instructions direct — but make the minimal edits that honor them and touch nothing they don't call for.",
      `This note's \`wake:\` frontmatter was just cleared. If its instructions are recurring, set \`${noteRel}\`'s next \`wake:\` — COMPUTE the timestamp with the shell (e.g. \`date -u -d '+2 days 09:00' +%Y-%m-%dT%H:%M:%SZ\`), never write one you worked out yourself. If it is one-shot, leave the wake cleared.`,
      "If the instructions are a question or a no-op today, do nothing and say so briefly.",
      "To send me a message or reminder, output a line exactly: `NOTIFY: <text>` — it becomes a notification. For a pure reminder, use NOTIFY and don't edit any note.",
      "You may also offer me quick replies for the notification's session with a line: `SUGGEST: reply one | reply two` (e.g. `SUGGEST: snooze 10 min | again tomorrow | done`). If I later reply (e.g. 'snooze 10 min'), reschedule by setting this note's `wake:` accordingly.",
      "",
      "## Editing principles",
      policy.trim() || "(none provided)",
      "",
      `## The spec (\`${noteRel}\`)`,
      body,
    ].join("\n");
  }

  private async revertScheduled(rec: RunRecord): Promise<void> {
    const raw = await this.baselineContent(rec);
    if (!raw) return;
    let changes: FileChange[];
    try {
      changes = JSON.parse(raw) as FileChange[];
    } catch {
      return;
    }
    await this.enqueue(rec.notePath, async () => {
      for (const c of changes) {
        const abs = join(config.vaultDir, c.path);
        const cur = await readFile(abs, "utf8").catch(() => "");
        if (cur !== c.after) continue; // edited since — skip (protect manual edits)
        if (c.before === "") await rm(abs, { force: true }).catch(() => {});
        else await writeFile(abs, c.before, "utf8");
      }
      rec.status = "reverted";
      await this.store.save(rec);
      this.emit({ type: "run.updated", run: rec });
    });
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

  private newRecord(
    target: NoteTarget,
    notePath: string,
    text: string,
    initiator: "user" | "scheduled" = "user",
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

    const turnStart = rec.events.length; // scan only this turn's output for markers/NOTIFY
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
      if (rec.status === "done") {
        this.applyActionMarkers(rec, turnStart);
        this.emitNotifications(rec, turnStart);
      }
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

  /** Agent-message text from this turn only (events pushed since `since`). Scanning the whole
   *  transcript would re-fire markers/notifications from earlier turns on every follow-up. */
  private turnAgentText(rec: RunRecord, since: number): string {
    return rec.events
      .slice(since)
      .filter((e) => e.kind === "agent_message")
      .map((e) => e.text ?? "")
      .join("\n");
  }

  /** Parse OPEN: / PROPOSE_CREATE: markers from this turn's messages. */
  private applyActionMarkers(rec: RunRecord, since: number): void {
    const text = this.turnAgentText(rec, since);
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

  /** Emit any NOTIFY: lines this turn wrote as user-facing messages (e.g. reminders),
   *  plus any SUGGEST: quick replies. Each becomes a transcript card + a native push. */
  private emitNotifications(rec: RunRecord, since: number): void {
    const text = this.turnAgentText(rec, since);
    const suggestMatch = text.match(ACTION_MARKERS.suggest);
    const suggestions = suggestMatch
      ? suggestMatch[1]!.split("|").map((s) => s.trim()).filter(Boolean)
      : undefined;
    for (const m of text.matchAll(ACTION_MARKERS.notify)) {
      const body = m[1]!.trim();
      if (!body) continue;
      this.emitEvent(rec, suggestions ? { kind: "notify", text: body, suggestions } : { kind: "notify", text: body });
      this.emit({ type: "notify", runId: rec.id, body, ...(suggestions ? { suggestions } : {}) });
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
