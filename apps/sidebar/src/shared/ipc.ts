// The contract between main, preload and the renderer: every channel and what crosses it.
// Requests are asked by the renderer and answered by main (invoke/handle); commands are told to
// main (send/on); pushes go from main to the renderer. Channels are named "<area>:<what>".
// Main and preload both go through the typed helpers built on these maps, so they can't drift.
import type { ReviewCaptureRect, ReviewPinInput, ReviewSnapshot } from "@context/dev-review/transport";
import type { BuildInfoSummary } from "@context/issues/client";
import type { CopyEntry, CopyStatus, Issue } from "@context/issues/core";
import type { BrowserCommands, BrowserPushes, BrowserRequests } from "./browser-ipc";
import type { Attachment, Id } from "./model";
import type { StatsConfig, StatsSnapshot, UsageLimitPlan } from "./stats";
import type { TaskManagerAction, TaskManagerActionResult, TaskManagerSnapshot } from "./task-manager";
import type { Count } from "./usage";

export type Side = "left" | "right";

export type SummonTarget =
  | { kind: "composer" }
  | { kind: "outline" }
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

/** Where the renderer's store (LiveStore, docs/livestore.md) keeps the log, and the hub it syncs
 *  with. */
export interface StoreOptions {
  /** This device: the store's client, and what its facts say they came from. */
  device: string;
  /** The store's name ("prod"; a test's data dir: "test"). */
  store: string;
  /** The hub's websocket ("ws://host:port/sync"); null: none, the log stays here. */
  hub: string | null;
  /** The Canvas HTTP origin (e.g. "https://canvas-dev.tailnet.ts.net"); null: disabled. */
  canvasServer?: string | null;
  /** Kept in the page's own storage (OPFS, shared by its windows), or in memory only (a test). */
  storage: "opfs" | "memory";
}

export interface SyncStatus {
  state: "off" | "connecting" | "online" | "offline";
  /** This device's events the hub hasn't confirmed yet. */
  pending: number;
  /** When the hub was last heard from. */
  lastSync?: string;
}

/** A screen capture: the picture, kept (the renderer writes its entry), or nothing. */
export type CaptureResult = { attachment: Attachment } | { cancelled: true };

/** A reminder to show as a notification (main/remind.ts), as the renderer says it (remind.ts). */
export interface RemindUp {
  /** Its entry and when it asks: one notification each, once. */
  key: string;
  entry: Id;
  day: string;
  title: string;
  body: string;
}

/** A desktop notification for an agent thread finishing or needing user attention. */
export interface ContextAgentNotification {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly body: string;
}

interface ProblemReport {
  level: "error" | "warn";
  message: string;
  stack?: string;
  where?: string;
}

export type ReviewCopyEntry = CopyEntry;

export interface ReviewCopyUpdate {
  id: string;
  status: CopyStatus;
  template?: string;
  variants?: Record<string, string>;
  app?: string;
}

export type ReviewPin = Issue;
export type ReviewPinCreate = ReviewPinInput;
export type ReviewBuildSummary = BuildInfoSummary;
export type ReviewLoadResult = ReviewSnapshot;

export interface PendingUpdate {
  sha: string;
  commit?: string;
  branch?: string;
  dirty?: boolean;
  runtimeHash?: string;
  reloadOnly?: boolean;
  subject: string;
  builtAt: string;
}

export interface BuildInfo {
  runningSha: string | null;
  runningBranch?: string | null;
  runningDirty?: boolean;
  stagedSha: string | null;
  stagedBranch?: string | null;
  stagedDirty?: boolean;
  subject?: string;
  builtAt?: string;
}

export interface CanvasLiveFrameUvRect {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

export interface CanvasLiveFrameSlice {
  readonly cropX: number;
  readonly cropY: number;
  readonly cropW: number;
  readonly cropH: number;
  readonly rasterScale: number;
  readonly dpr: number;
  readonly uvRect: CanvasLiveFrameUvRect;
}

export interface CanvasLiveFrameSpec {
  readonly frameId: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly zoomFactor?: number | undefined;
  readonly slice?: CanvasLiveFrameSlice | undefined;
  readonly active: boolean;
}

export interface CanvasLiveFrameStatus {
  readonly frameId: string;
  readonly url: string;
  readonly phase: "loading" | "live" | "offline" | "error";
  readonly title?: string;
  readonly error?: string;
}

export type CanvasLiveFrameInput =
  | {
      type: "mouseDown" | "mouseUp" | "mouseMove";
      x: number;
      y: number;
      button?: "left" | "middle" | "right";
      clickCount?: number;
    }
  | { type: "mouseWheel"; x: number; y: number; deltaX: number; deltaY: number }
  | { type: "keyDown" | "keyUp" | "char"; keyCode: string; modifiers?: string[] };

interface CanvasLiveFrameLintIssue {
  readonly severity: "error" | "warn";
  readonly kind: "overflow" | "broken-image" | "tiny-text" | "missing-label" | "console-error";
  readonly message: string;
  readonly selector?: string;
}

export interface CanvasLiveFrameLintReport {
  readonly url: string;
  readonly title: string;
  readonly issues: readonly CanvasLiveFrameLintIssue[];
  readonly metrics: {
    readonly horizontalOverflowPx: number;
    readonly brokenImages: number;
    readonly tinyTextCount: number;
    readonly consoleErrors: number;
  };
}

/** Renderer asks, main answers. */
export interface Requests extends BrowserRequests {
  /** Where the store keeps the log and syncs it. */
  "store:options": { args: []; result: StoreOptions };
  /** A web page's title (null: none, or it couldn't be fetched). */
  "link:title": { args: [url: string]; result: string | null };
  /** The icon of the site a link is on, as a data URL (null: none). */
  "link:icon": { args: [url: string]; result: string | null };
  /** `caption`: take the keyboard back after, to caption it. */
  "capture:region": { args: [caption: boolean]; result: CaptureResult };
  /** A picture pasted or dropped into an editor, kept in the asset store: its name there
   *  (`<sha>.<ext>`), or null if it's not a picture or too big. */
  "asset:store": { args: [bytes: Uint8Array, ext: string]; result: string | null };
  "wm:set": { args: [change: LayoutChange]; result: SidebarStatus };
  "wm:status": { args: []; result: SidebarStatus };
  /** For poking at from CDP: window manager state, key window, fullscreen. */
  "wm:debug": { args: []; result: unknown };
  /** Offline-first issues & copy approvals (main/issues.ts). */
  "review:load": { args: []; result: ReviewLoadResult };
  "review:create": { args: [input: ReviewPinCreate]; result: ReviewPin | null };
  "review:dismiss": { args: [id: string]; result: boolean };
  "review:copy": { args: [update: ReviewCopyUpdate]; result: ReviewCopyEntry | null };
  "review:capture": { args: [rect?: ReviewCaptureRect]; result: { bytes: Uint8Array; ext: string } | null };
  "review:build-info": { args: [sha: string, app?: string]; result: ReviewBuildSummary | null };
  /** Staged build waiting in `out.next/update.json` (main/update.ts). */
  "update:pending": { args: []; result: PendingUpdate | null };
  /** Running and staged build commit SHAs for provenance and verify checks (main/update.ts). */
  "update:build-info": { args: []; result: BuildInfo };
  /** Capture a bounded Retina PNG/JPEG snapshot of a live offscreen Canvas app frame. */
  "canvas-frame:snapshot": { args: [frameId: string]; result: string | null };
  /** Run live DOM design linting on an Electron offscreen Canvas app frame. */
  "canvas-frame:inspect": { args: [frameId: string]; result: CanvasLiveFrameLintReport | null };
  /** Sidebar micro dashboard: current local/SSH disk space + repo SLOC snapshot. */
  "stats:get": { args: []; result: StatsSnapshot };
  /** Trigger an immediate disk + SLOC poll for the sidebar micro dashboard. */
  "stats:refresh": { args: []; result: StatsSnapshot };
  /** Persist updated warning thresholds for the sidebar micro dashboard. */
  "stats:set-config": { args: [config: StatsConfig]; result: StatsSnapshot };
  /** Task Manager: current process/memory snapshot across Context (main/task-manager.ts). */
  "task-manager:get": { args: []; result: TaskManagerSnapshot };
  /** Task Manager: trigger immediate process/memory sample. */
  "task-manager:refresh": { args: []; result: TaskManagerSnapshot };
  /** Task Manager: run GC, heap snapshot, allocation sampling, reload, focus, or kill. */
  "task-manager:action": { args: [action: TaskManagerAction]; result: TaskManagerActionResult };
}

/** Renderer tells main. */
export interface Commands extends BrowserCommands {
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
  /** Open or focus the primary Context window, optionally jumping to a view, thread, or draft. */
  "context:open": [target: ContextOpenTarget];
  /** Show a native OS notification for an agent thread; clicking focuses that thread in Context. */
  "context:notify": [notification: ContextAgentNotification];
  /** Dismiss any active OS notification for the given agent thread key (`${environmentId}/${threadId}`). */
  "context:notify-dismiss": [key: string];
  /** The primary Context window's page mounted and is listening for `context:navigate`. */
  "context:ready": [];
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
  /** Into the diagnostics log (~/Library/Logs/Context/errors.jsonl). */
  "diag:report": [problem: ProblemReport];
  /** A frame that took `ms`, in words (main logs it unless it was the Mac's: main/stalls.ts). */
  "diag:stall": [ms: number, message: string];
  "open:external": [url: string];
  "open:asset": [name: string];
  "clipboard:write": [text: string];
  /** Usage counts since the last send (main checks them again). */
  /** The reminders due here to show as notifications now (main shows each once). */
  "remind:up": [ups: RemindUp[]];
  "usage:record": [counts: Count[]];
  /** Apply the staged update by restarting via launchd (main/update.ts). */
  "update:restart": [];
  /** Reconcile active offscreen live app frames on the Canvas (main/live-frames.ts). */
  "canvas-frame:sync": [specs: CanvasLiveFrameSpec[]];
  /** Forward interactive mouse/wheel/key input to a live offscreen Canvas app frame. */
  "canvas-frame:input": [frameId: string, event: CanvasLiveFrameInput];
  /** Reload a live offscreen Canvas app frame. */
  "canvas-frame:reload": [frameId: string];
  /** Dispose all live offscreen Canvas app frames owned by this renderer. */
  "canvas-frame:dispose": [];
  /** Open or focus the Context Task Manager window (main/task-manager.ts). */
  "task-manager:open": [];
  /** Publish aggregated T3 subscription usage limits from Context Shell into StatsService. */
  "stats:usage-limits": [plans: UsageLimitPlan[]];
}

/** The writing window's tabs (main/writing.ts). */
export interface WriteTabs {
  tabs: Id[];
  active: Id | null;
}

/** Which tab to bring to the front: an entry's, one a step along, or one by place (-1: the last). */
export type WriteTabTo = { entry: Id } | { step: 1 | -1 } | { index: number };

/** What to open inside the primary Context window (main/context-window.ts). */
export type ContextOpenTarget =
  | { kind: "focus" }
  | { kind: "outliner"; threadId?: Id }
  | { kind: "canvas"; boardId?: string }
  | { kind: "browser"; url?: string }
  | { kind: "extensions" }
  | { kind: "providers"; environmentId?: string }
  | { kind: "thread"; environmentId: string; threadId: string }
  | { kind: "draft"; entryId: Id; title: string; text: string }
  | {
      kind: "issues";
      tab?: "verify" | "ready" | "active" | "blocked" | "later" | "copy" | "all";
      issueId?: string;
    };

/** Main tells the renderer. */
export interface Pushes extends BrowserPushes {
  /** What was said in reply to a reminder's notification (main/remind.ts). */
  "remind:said": { entry: Id; day: string; words: string };
  "wm:changed": SidebarStatus;
  /** A capture taken from the global shortcut: its picture, kept (the renderer writes its entry). */
  "capture:done": Attachment;
  /** ⇧Esc: the keyboard is about to go back to the previous app. */
  "win:yielding": null;
  "win:summon": SummonTarget;
  /** The entries open in the writing window's tabs now (main/writing.ts): their rows say so. */
  "write:open": Id[];
  /** The writing window's tabs, in order, and the one in front. */
  "write:tabs": WriteTabs;
  /** A tab of the writing window is closing (⌘W): save it, then say it may go (write:tab-closed). */
  "write:close-tab": Id;
  /** Navigate the primary Context window to a specific surface, thread, or draft (main/context-window.ts). */
  "context:navigate": ContextOpenTarget;
  /** How far down what's in the window starts: below a notification banner (or 0). */
  "win:inset": number;
  /** Every few seconds: go over what a key will need, so it stays in memory (warm.ts). */
  "win:warm": null;
  "win:cycle": CyclePhase;
  /** Staged desktop update appeared or changed (main/update.ts). */
  "update:changed": PendingUpdate | null;
  /** Lifecycle status change for an Electron offscreen Canvas app frame. */
  "canvas-frame:status": CanvasLiveFrameStatus;
  /** Updated micro-dashboard stats snapshot (main/stats.ts). */
  "stats:snapshot": StatsSnapshot;
  /** Ask Context Shell to refresh live T3 provider usage limits when the user refreshes stats. */
  "stats:refresh-usage-limits": null;
  /** Live Task Manager process snapshot (main/task-manager.ts). */
  "task-manager:snapshot": TaskManagerSnapshot;
}
