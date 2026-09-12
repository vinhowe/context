import { contextBridge, ipcRenderer } from "electron";
import type { NoteTarget, ServerMessage, ThreadsState } from "@note-agent/shared";

/** Latest trackpad scroll phase seen by the native NSEvent monitor (see native/cursor.c). */
export interface ScrollState {
  /** Increments on every NSEventPhaseBegan — identifies one two-finger gesture. */
  gesture: number;
  seq: number;
  phase: number;
  momentumPhase: number;
}

const api = {
  /** Ask main to resize the overlay window. */
  resize(height: number): void {
    ipcRenderer.send("overlay:resize", height);
  },
  /** Hide the overlay (background it) and return focus to the previous app. */
  hide(): void {
    ipcRenderer.send("overlay:hide");
  },
  /** Fire a new session (new thread). Defaults to today's daily note. clientId makes
   *  delivery ack-tracked: the renderer holds the text until the server confirms. */
  submit(text: string, target?: NoteTarget, clientId?: string): void {
    ipcRenderer.send("capture:submit", { text, target, clientId });
  },
  /** Continue a session (same thread), additively. */
  followUp(runId: string, text: string, clientId?: string): void {
    ipcRenderer.send("capture:followup", { runId, text, clientId });
  },
  /** Confirm a run's pending action (create the proposed note). */
  confirmAction(runId: string): void {
    ipcRenderer.send("capture:confirm", { runId });
  },
  /** Approve an intake proposal (⌘n) — applied fresh server-side. */
  approveProposal(id: string): void {
    ipcRenderer.send("proposal:approve", { id });
  },
  /** Decline an intake proposal (⌘⇧n) — never re-proposed. */
  declineProposal(id: string): void {
    ipcRenderer.send("proposal:decline", { id });
  },
  /** Process hand edits now instead of waiting out the settle window (⌘P). */
  settleFlush(): void {
    ipcRenderer.send("settle:flush");
  },
  /** Reset the note to the run's baseline and redo with feedback. */
  retry(runId: string, feedback: string): void {
    ipcRenderer.send("capture:retry", { runId, feedback });
  },
  /** Fired when the overlay is summoned fresh (Opt+Space) — show compose. */
  onShowCompose(cb: () => void): void {
    ipcRenderer.on("show-compose", () => cb());
  },
  /** Fired when a notification is clicked — focus that session. */
  onFocusSession(cb: (runId: string) => void): void {
    ipcRenderer.on("focus-session", (_e, runId: string) => cb(runId));
  },
  /** Stream of server messages (run lifecycle + events). */
  onServerMessage(cb: (msg: ServerMessage) => void): void {
    ipcRenderer.on("server:message", (_e, msg: ServerMessage) => cb(msg));
  },
  /** Connection up/down to the server (for the offline indicator + queue flush). */
  onConnection(cb: (connected: boolean) => void): void {
    ipcRenderer.on("connection", (_e, connected: boolean) => cb(connected));
  },
  /** Fired by ⌥. — open the bar in thread mode with `>` typed. */
  onShowThreads(cb: () => void): void {
    ipcRenderer.on("show-threads", () => cb());
  },
  /** A thread op (docs/threads.md): cue / wait / new / go / done / park / get. Deterministic,
   *  answered with the derived stack or an error. */
  threadOp(op: string, text?: string): Promise<{ state?: ThreadsState; error?: string }> {
    return ipcRenderer.invoke("thread:op", op, text);
  },
  /** HUD window: report content height; `empty` asks main to hide the pane entirely. */
  hudResize(height: number, empty: boolean): void {
    ipcRenderer.send("hud:resize", height, empty);
  },
  /** HUD window: move mode on/off (⌥⇧H) — the pane turns solid and draggable. */
  onHudMode(cb: (move: boolean) => void): void {
    ipcRenderer.on("hud-mode", (_e, move: boolean) => cb(move));
  },
  /** Show a vault widget (sandboxed iframe) in the overlay. */
  onShowWidget(cb: (app: string) => void): void {
    ipcRenderer.on("show-widget", (_e, app: string) => cb(app));
  },
  /** Read a widget's rows from its note (via the server's lens). */
  widgetGet(app: string): Promise<{ rows: unknown[]; error?: string }> {
    return ipcRenderer.invoke("widget:get", app);
  },
  /** Write one row through the lens `put`. `base` = the note version + row state this
   *  surface last saw; the server refuses the write if that same row moved (hand edits
   *  win) and returns current truth either way. */
  widgetPut(
    app: string,
    row: unknown,
    base?: { sha: string; row?: unknown },
  ): Promise<{ rows: unknown[]; sha?: string; path?: string; conflict?: boolean; error?: string }> {
    return ipcRenderer.invoke("widget:put", app, row, base);
  },
  /** Two-finger scroll drag (picture-in-picture style). start hides the cursor, move shifts
   *  the window by wheel deltas and warps the cursor along with it, end shows it again. */
  dragStart(): void {
    ipcRenderer.send("drag:start");
  },
  dragMove(dx: number, dy: number): void {
    ipcRenderer.send("drag:move", dx, dy);
  },
  dragEnd(): void {
    ipcRenderer.send("drag:end");
  },
  /** Mouse drag: move the window by exactly (dx, dy) screen pixels. */
  dragPan(dx: number, dy: number): void {
    ipcRenderer.send("drag:pan", dx, dy);
  },
  /** Current trackpad gesture phase, or null when the native addon isn't available. Sync:
   *  the wheel handler needs it before deciding whether to preventDefault. */
  scrollState(): ScrollState | null {
    return ipcRenderer.sendSync("drag:scroll-state") as ScrollState | null;
  },
};

contextBridge.exposeInMainWorld("noteAgent", api);

export type NoteAgentApi = typeof api;
