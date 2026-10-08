// The contract between main, preload and the renderer: every channel and what crosses it.
// Requests are asked by the renderer and answered by main (invoke/handle); commands are told to
// main (send/on); pushes go from main to the renderer. Channels are named "<area>:<what>".
// Main and preload both go through the typed helpers built on these maps, so they can't drift.
import type { Span, TopWindow } from "./attention";
import type { Draft, Ev, Id } from "./model";
import type { Count } from "./usage";

export type Side = "left" | "right";

export type SummonTarget = { kind: "composer" } | { kind: "caption"; entry: Id };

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

export interface SyncStatus {
  state: "off" | "connecting" | "online" | "offline";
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

/** What a pedal did (main/pedals.ts): F13 once ("new", its box opening), twice ("unnamed", the box
 *  closed); F16 once ("pick", its box opening), twice ("back", the box closed). */
export type PedalAct = "new" | "unnamed" | "pick" | "back";

/** A task in the pedal box's list. */
export interface BoxItem {
  id: string;
  title: string;
  detail: string;
  /** A CSS color. */
  color: string;
}

/** What the pedal box shows: a name to type for a task, or tasks to pick from. */
export type BoxShow = { kind: "name"; task: string; color: string } | { kind: "pick"; items: BoxItem[] };

/** What came of it: the name typed, or the task picked. */
export type BoxAnswer = { kind: "name"; task: string; text: string } | { kind: "pick"; task: string };

/** The current task, as the screen's border shows it (and the screenshots follow it). */
export interface TaskShown {
  id: string;
  /** A CSS color. */
  color: string;
  name: string | null;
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
  /** For each task (its stretches as the current one), the windows in front then, longest first. */
  "attention:tops": { args: [tasks: Span[][]]; result: TopWindow[][] };
  /** A web page's title (null: none, or it couldn't be fetched). */
  "link:title": { args: [url: string]; result: string | null };
  /** The icon of the site a link is on, as a data URL (null: none). */
  "link:icon": { args: [url: string]; result: string | null };
  /** Resolves with the new events' ids; the events themselves arrive as store:events. */
  "store:append": { args: [drafts: Draft[]]; result: string[] };
  "sync:status": { args: []; result: SyncStatus };
  "capture:region": { args: [request: CaptureRequest]; result: CaptureResult };
  "wm:set": { args: [change: LayoutChange]; result: SidebarStatus };
  "wm:status": { args: []; result: SidebarStatus };
  /** For poking at from CDP: window manager state, key window, fullscreen. */
  "wm:debug": { args: []; result: unknown };
}

/** Renderer tells main. */
export interface Commands {
  /** Give the keyboard back to the app you came from. */
  "win:yield": [];
  /** Open the pedal box (main/box.ts). */
  "box:open": [show: BoxShow];
  /** The current task, for the screen's border (null: none under way). */
  "task:shown": [task: TaskShown | null];
  /** Take the keyboard, into the entry box (a link dropped on the window, drop.ts). */
  "win:take-keyboard": [];
  /** The renderer's DOM focus is the ground truth for "the sidebar has the keyboard". */
  "win:dom-focus": [focused: boolean];
  /** A summon's entry box is drawn, with the cursor in it (for the timing log, latency.ts). */
  "win:summon-drawn": [];
  /** Into the diagnostics log (~/Library/Logs/note-sidebar/errors.jsonl). */
  "diag:report": [problem: ProblemReport];
  "open:external": [url: string];
  "open:asset": [name: string];
  "clipboard:write": [text: string];
  /** Usage counts since the last send (main checks them again). */
  "usage:record": [counts: Count[]];
}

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
  /** How far down what's in the window starts: below a notification banner (or 0). */
  "win:inset": number;
  /** What came of the pedal box. */
  "box:answer": BoxAnswer;
  /** A pedal (main/pedals.ts). */
  pedal: PedalAct;
  /** Every few seconds: go over what a key will need, so it stays in memory (warm.ts). */
  "win:warm": null;
  "win:cycle": CyclePhase;
}
