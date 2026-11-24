// The contract between main, preload and the renderer: every channel and what crosses it.
// Requests are asked by the renderer and answered by main (invoke/handle); commands are told to
// main (send/on); pushes go from main to the renderer. Channels are named "<area>:<what>".
// Main and preload both go through the typed helpers built on these maps, so they can't drift.
import type { Ev, Id } from "./model";
import type { Count } from "./usage";

export type Side = "left" | "right";

/** What the user said about a line of the interface's copy (main/copy.ts): kept as it is, or
 *  `to` what it should say. */
export interface CopySaid {
  text: string;
  to?: string;
  at: string;
}

export type SummonTarget =
  | { kind: "composer" }
  | { kind: "outline" }
  | { kind: "caption"; entry: Id }
  /** A challenge asking (main/remind.ts): at it, its answer line open. */
  | { kind: "answer"; entry: Id };

export type CyclePhase = { phase: "start" | "step"; delta: number } | { phase: "commit" | "cancel" };

export interface SidebarStatus {
  pinned: boolean;
  side: Side;
  /** The native window manager loaded, and has Accessibility permission. */
  native: boolean;
  trusted: boolean;
}

export interface LayoutChange {
  pinned?: boolean;
  hidden?: boolean;
  side?: Side;
  width?: number;
}

/** Neutron's hubs: the real log, and the sandbox (main/server.ts). */
export type Server = "prod" | "dev";

export interface SyncStatus {
  state: "off" | "connecting" | "online" | "offline";
  /** Which hub (none: a test's own, SIDEBAR_DATA). */
  server?: Server;
  /** This device's events the hub hasn't confirmed yet. */
  pending: number;
  /** When the hub was last heard from. */
  lastSync?: string;
}

interface CaptureRequest {
  thread?: Id;
  caption?: boolean;
}
export interface CaptureResult {
  entry?: Id;
  cancelled?: boolean;
}

interface ProblemReport {
  level: "error" | "warn";
  message: string;
  stack?: string;
  where?: string;
}

/** Renderer asks, main answers. */
export interface Requests {
  "store:load": { args: []; result: Ev[] };
  /** A web page's title (null: none, or it couldn't be fetched). */
  "link:title": { args: [url: string]; result: string | null };
  /** The icon of the site a link is on, as a data URL (null: none). */
  "link:icon": { args: [url: string]; result: string | null };
  /** This device's new facts, stamped in the renderer and applied there already
   *  (store.svelte.ts): written, and told to every window (store:events; the one that made them
   *  has them). The ids of those written (not ones it had). */
  "store:append": { args: [events: Ev[]]; result: string[] };
  /** The device this is, for the renderer to stamp its facts as. */
  "store:device": { args: []; result: string };
  "sync:status": { args: []; result: SyncStatus };
  /** :dev, :prod: start again on that hub. "there": already on it; "test": a test's data dir
   *  (SIDEBAR_DATA) decides, not this. */
  "server:use": { args: [server: Server]; result: "restarting" | "there" | "test" };
  "capture:region": { args: [request: CaptureRequest]; result: CaptureResult };
  /** A picture pasted or dropped into an editor, kept in the asset store: its name there
   *  (`<sha>.<ext>`), or null if it's not a picture or too big. */
  "asset:store": { args: [bytes: Uint8Array, ext: string]; result: string | null };
  "wm:set": { args: [change: LayoutChange]; result: SidebarStatus };
  "wm:status": { args: []; result: SidebarStatus };
  /** For poking at from CDP: window manager state, key window, fullscreen. */
  "wm:debug": { args: []; result: unknown };
  /** What the user has said about the interface's copy so far (main/copy.ts). */
  "copy:load": { args: []; result: CopySaid[] };
}

/** Renderer tells main. */
export interface Commands {
  /** Give the keyboard back to the app you came from. */
  "win:yield": [];
  /** A private thread on the page (or not any more): the window is out of screenshots meanwhile
   *  (main/ipc.ts registerCaptureIpc). (Named for the window history it once also held back.) */
  "attention:private": [on: boolean];
  /** An entry in a tab of the writing window (main/writing.ts), made or brought up. */
  "write:open": [entry: Id];
  /** Another tab of the writing window in front. */
  "write:tab": [to: WriteTabTo];
  /** A tab of the writing window has saved and may go (main asked: write:close-tab). */
  "write:tab-closed": [entry: Id];
  /** Take the keyboard, into the entry box (a link dropped on the window, drop.ts). */
  "win:take-keyboard": [];
  /** How many panes are on screen: the window that many strips wide (main/wm.ts widened). */
  "win:columns": [n: number];
  /** The renderer's DOM focus is the ground truth for "the sidebar has the keyboard". */
  "win:dom-focus": [focused: boolean];
  /** A summon's entry box is drawn, with the cursor in it (for the timing log, latency.ts). */
  "win:summon-drawn": [];
  /** A window of its own (main/popout.ts), at this thread ("": glance). */
  "win:pop-out": [thread: string];
  /** The user kept a line of the interface's copy, or said what it should say (main/copy.ts). */
  "copy:say": [said: CopySaid];
  /** Into the diagnostics log (~/Library/Logs/note-sidebar/errors.jsonl). */
  "diag:report": [problem: ProblemReport];
  "open:external": [url: string];
  "open:asset": [name: string];
  "clipboard:write": [text: string];
  /** Usage counts since the last send (main checks them again). */
  "usage:record": [counts: Count[]];
}

/** The writing window's tabs (main/writing.ts). */
export interface WriteTabs {
  tabs: Id[];
  active: Id | null;
}

/** Which tab to bring to the front: an entry's, one a step along, or one by place (-1: the last). */
export type WriteTabTo = { entry: Id } | { step: 1 | -1 } | { index: number };

/** Main tells the renderer. */
export interface Pushes {
  "store:events": Ev[];
  "sync:changed": SyncStatus;
  "wm:changed": SidebarStatus;
  /** A capture taken from the global shortcut landed as this entry. */
  "capture:done": Id;
  /** ⇧Esc: the keyboard is about to go back to the previous app. */
  "win:yielding": null;
  "win:summon": SummonTarget;
  /** The entries open in the writing window's tabs now (main/writing.ts): their rows say so. */
  "write:open": Id[];
  /** The writing window's tabs, in order, and the one in front. */
  "write:tabs": WriteTabs;
  /** A tab of the writing window is closing (⌘W): save it, then say it may go (write:tab-closed). */
  "write:close-tab": Id;
  /** How far down what's in the window starts: below a notification banner (or 0). */
  "win:inset": number;
  /** Every few seconds: go over what a key will need, so it stays in memory (warm.ts). */
  "win:warm": null;
  "win:cycle": CyclePhase;
}
