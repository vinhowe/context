import { contextBridge, ipcRenderer } from "electron";
import type { NoteTarget, ServerMessage } from "@note-agent/shared";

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
};

contextBridge.exposeInMainWorld("noteAgent", api);

export type NoteAgentApi = typeof api;
