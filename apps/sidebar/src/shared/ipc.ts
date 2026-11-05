// The contract between main, preload and the renderer: every channel and what crosses it.
// Requests are asked by the renderer and answered by main (invoke/handle); commands are told to
// main (send/on); pushes go from main to the renderer. Channels are named "<area>:<what>".
// Main and preload both go through the typed helpers built on these maps, so they can't drift.
import type { InFront, Span, TopWindow } from "./attention";
import type { Draft, Ev, Id } from "./model";
import type { Count } from "./usage";

export type Side = "left" | "right";

export type SummonTarget = { kind: "composer" } | { kind: "outline" } | { kind: "caption"; entry: Id };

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

/** What a pedal press means (main/pedals.ts): F13 a new task ("new", its box opening), or with its
 *  box open, closing it ("unnamed"); F16 the box to pick ("pick"), or with it open, out of tasks
 *  ("untask"). */
export type PedalAct = "new" | "unnamed" | "pick" | "untask";

/** A task in the pedal box's list. */
export interface BoxItem {
  id: string;
  title: string;
  detail: string;
  /** A CSS color. */
  color: string;
  /** When it was current: what its preview shows (its windows then). */
  spans: Span[];
  /** Called by a name (a thread's), not by a window or a time: ahead on a tie. */
  named?: boolean;
}

/** A task's preview: how long it counted, and the windows most in front, longest first. */
export interface BoxPreview {
  /** How long the task counted (ms; the pedal box and away aside). */
  ms: number;
  windows: TopWindow[];
}

/** What the pedal box shows: a name to type for a task (and, for a task just begun, the earlier
 *  ones to go back to instead), or tasks to pick from. */
export type BoxShow =
  { kind: "name"; task: string; color: string; items: BoxItem[] } | { kind: "pick"; items: BoxItem[] };

/** What came of it: the name typed, or the task picked. */
export type BoxAnswer =
  | { kind: "name"; task: string; text: string }
  /** `instead`: picked from the box naming a task just begun, which goes. */
  | { kind: "pick"; task: string; instead?: string }
  /** A new task, named as typed in the picker. */
  | { kind: "create"; text: string }
  /** A task dropped from the list (⌘⌫): a mistake, gone from the lists. */
  | { kind: "drop"; task: string };

/** A task at the bottom of the screen. */
export interface Bubble {
  id: string;
  /** A CSS color. */
  color: string;
  label: string;
  /** It has a name (else it's called by its top window, or by when it was). */
  named: boolean;
  /** When it was current: what hovering it previews. */
  spans: Span[];
  /** Something waits on you in its thread (waits.ts): since when (ms), for what, and what it says
   *  (its entry's title), if anything does. */
  waiting?: { since: number; for: "news"; says?: string };
}

/** The tasks at the bottom of the screen: the last few, then those something waits on you in (the
 *  longest waiting first; a thread never yet a task is there as itself), then the current one. */
export interface TaskStrip {
  current: Bubble | null;
  recent: Bubble[];
  waiting: Bubble[];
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
  "attention:tops": { args: [tasks: Span[][]]; result: InFront[] };
  /** A web page's title (null: none, or it couldn't be fetched). */
  "link:title": { args: [url: string]; result: string | null };
  /** The icon of the site a link is on, as a data URL (null: none). */
  "link:icon": { args: [url: string]; result: string | null };
  /** Resolves with the new events' ids; the events themselves arrive as store:events. */
  "store:append": { args: [drafts: Draft[]]; result: string[] };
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
}

/** Renderer tells main. */
export interface Commands {
  /** Give the keyboard back to the app you came from. */
  "win:yield": [];
  /** Open the pedal box (main/box.ts). */
  "box:open": [show: BoxShow];
  /** The current task, for the screen's border (null: none under way). */
  "task:shown": [strip: TaskStrip | null];
  /** You're in a private thread (or not any more): nothing of the screen is kept meanwhile. */
  "attention:private": [on: boolean];
  /** An entry in a tab of the writing window (main/writing.ts), made or brought up. */
  "write:open": [entry: Id];
  /** Another tab of the writing window in front. */
  "write:tab": [to: WriteTabTo];
  /** A tab of the writing window has saved and may go (main asked: write:close-tab). */
  "write:tab-closed": [entry: Id];
  /** The day's cards on the table over the screen (a click on the band, or :deal in the sidebar);
   *  at that card, to say how it went (one asking, at the band), or null. */
  "cohere:open": [report: Id | null];
  /** The spread put away (Esc). */
  "cohere:close": [];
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
  /** The spread is up: show the day's cards afresh (main/cohere.ts), at that card to say how it
   *  went (a reminder's notification, or one asking at the band), or null. */
  "cohere:open": Id | null;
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
