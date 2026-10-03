import { contextBridge, ipcRenderer } from "electron";
import type { Draft, Ev, Id } from "../shared/model";
import type { SyncStatus } from "../main/sync";

export type SummonTarget =
  | { kind: "normal" }
  | { kind: "composer"; quick?: boolean }
  | { kind: "caption"; entry: Id }
  | { kind: "switcher" };

export interface SidebarStatus {
  pinned: boolean;
  hidden: boolean;
  side: "left" | "right";
  width: number;
  native: boolean;
  trusted: boolean;
  managedApps: number;
  adjustments: number;
  /** Another app's fullscreen Space is showing on the sidebar's display, so it's out of the way. */
  underFullscreen: boolean;
}

export type CyclePhase = { phase: "start" | "step"; delta: number } | { phase: "commit" | "cancel" };

const on = <T>(channel: string, cb: (v: T) => void) => ipcRenderer.on(channel, (_e, v: T) => cb(v));

const api = {
  load: (): Promise<{ events: Ev[]; dataDir: string }> => ipcRenderer.invoke("store:load"),
  /** Append facts; resolves with their event ids. The stamped events arrive via onEvents. */
  append: (drafts: Draft[]): Promise<string[]> => ipcRenderer.invoke("store:append", drafts),
  onEvents: (cb: (evs: Ev[]) => void) => on("store:events", cb),
  /** The connection to the hub on neutron. */
  syncStatus: (): Promise<SyncStatus> => ipcRenderer.invoke("sync:status"),
  onSync: (cb: (s: SyncStatus) => void) => on("sync:status", cb),

  /** Interactive region capture into a thread (default: current). */
  capture: (opts: { thread?: Id; caption?: boolean }): Promise<{ entry?: Id; cancelled?: boolean }> =>
    ipcRenderer.invoke("capture", opts),
  onCaptured: (cb: (entry: Id) => void) => on("captured", cb),

  /** Give the keyboard back to the app you came from. */
  yieldFocus: () => ipcRenderer.send("win:yield"),
  /** ⇧Esc was pressed: we're about to hand the keyboard back. */
  onYielding: (cb: () => void) => on("yielding", cb),
  onSummon: (cb: (t: SummonTarget) => void) => on("summon", cb),
  onWindowFocus: (cb: (focused: boolean) => void) => on("win:focus", cb),
  /** The renderer's DOM focus is the ground truth for "the sidebar has the keyboard". */
  reportFocus: (focused: boolean) => ipcRenderer.send("win:dom-focus", focused),
  onCycle: (cb: (c: CyclePhase) => void) => on("cycle", cb),

  setLayout: (next: { pinned?: boolean; hidden?: boolean; side?: "left" | "right"; width?: number }): Promise<SidebarStatus> =>
    ipcRenderer.invoke("wm:set", next),
  status: (): Promise<SidebarStatus> => ipcRenderer.invoke("wm:status"),
  onStatus: (cb: (s: SidebarStatus) => void) => on("status", cb),
  debug: (): Promise<unknown> => ipcRenderer.invoke("wm:debug"),

  /** Into the diagnostics log (~/Library/Logs/note-sidebar/errors.jsonl). */
  report: (p: { level: "error" | "warn"; message: string; stack?: string; where?: string }) => ipcRenderer.send("diag:report", p),
  openExternal: (url: string) => ipcRenderer.send("open:external", url),
  openAsset: (name: string) => ipcRenderer.send("open:asset", name),
  copy: (text: string) => ipcRenderer.send("clipboard:write", text),
};

contextBridge.exposeInMainWorld("sidebar", api);

export type SidebarApi = typeof api;
