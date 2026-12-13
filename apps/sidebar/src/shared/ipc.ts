// The contract between main, preload and the renderer: every channel and what crosses it.
// Requests are asked by the renderer and answered by main (invoke/handle); commands are told to
// main (send/on); pushes go from main to the renderer. Channels are named "<area>:<what>".
// Main and preload both go through the typed helpers built on these maps, so they can't drift.
import type { ReviewCaptureRect, ReviewPinInput, ReviewSnapshot } from "@context/dev-review/transport";
import type { BuildInfoSummary } from "@context/issues/client";
import type { CopyEntry, CopyStatus, Issue } from "@context/issues/core";
import type { BrowserCommands, BrowserPushes, BrowserRequests } from "./browser-ipc";
import type { ContextOverlayEvent, ContextOverlayPresented, ContextOverlayUpdate } from "./context-overlay";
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

type BrandedChannel<C extends string, T> = C & { readonly __ch?: () => C; readonly __ipc?: () => T };
type ChannelName<S> = S extends { readonly __ch?: () => infer C extends string } ? C : never;
type SpecOf<V> = V extends { readonly __ipc?: () => infer T } ? T : never;

const reqCh =
  <C extends string>(ch: C) =>
  <A extends unknown[] = [], R = undefined>() =>
    ch as BrandedChannel<C, { args: A; result: R }>;
const cmdCh =
  <C extends string>(ch: C) =>
  <A extends unknown[] = []>() =>
    ch as BrandedChannel<C, A>;
const pushCh =
  <C extends string>(ch: C) =>
  <P>() =>
    ch as BrandedChannel<C, P>;

/** Single shared contract for `window.sidebar` (derives Requests/Commands/Pushes types + preload + behavior stub). */
export const CORE_IPC_SPEC = {
  invoke: {
    storeOptions: reqCh("store:options")<[], StoreOptions>(),
    linkTitle: reqCh("link:title")<[url: string], string | null>(),
    linkIcon: reqCh("link:icon")<[url: string], string | null>(),
    capture: reqCh("capture:region")<[caption: boolean], CaptureResult>(),
    storeAsset: reqCh("asset:store")<[bytes: Uint8Array, ext: string], string | null>(),
    setLayout: reqCh("wm:set")<[change: LayoutChange], SidebarStatus>(),
    status: reqCh("wm:status")<[], SidebarStatus>(),
    debug: reqCh("wm:debug")<[], unknown>(),
    reviewLoad: reqCh("review:load")<[], ReviewLoadResult>(),
    reviewCreate: reqCh("review:create")<[input: ReviewPinCreate], ReviewPin | null>(),
    reviewDismiss: reqCh("review:dismiss")<[id: string], boolean>(),
    reviewCopy: reqCh("review:copy")<[update: ReviewCopyUpdate], ReviewCopyEntry | null>(),
    reviewCapture: reqCh("review:capture")<[rect?: ReviewCaptureRect], { bytes: Uint8Array; ext: string } | null>(),
    reviewBuildInfo: reqCh("review:build-info")<[sha: string, app?: string], ReviewBuildSummary | null>(),
    pendingUpdate: reqCh("update:pending")<[], PendingUpdate | null>(),
    buildInfo: reqCh("update:build-info")<[], BuildInfo>(),
    canvasFramesSnapshot: reqCh("canvas-frame:snapshot")<[frameId: string], string | null>(),
    canvasFramesInspect: reqCh("canvas-frame:inspect")<[frameId: string], CanvasLiveFrameLintReport | null>(),
    statsGet: reqCh("stats:get")<[], StatsSnapshot>(),
    statsRefresh: reqCh("stats:refresh")<[], StatsSnapshot>(),
    statsSetConfig: reqCh("stats:set-config")<[config: StatsConfig], StatsSnapshot>(),
    taskManagerGet: reqCh("task-manager:get")<[], TaskManagerSnapshot>(),
    taskManagerRefresh: reqCh("task-manager:refresh")<[], TaskManagerSnapshot>(),
    taskManagerAction: reqCh("task-manager:action")<[action: TaskManagerAction], TaskManagerActionResult>(),
  },
  send: {
    remindUp: cmdCh("remind:up")<[ups: RemindUp[]]>(),
    yieldFocus: cmdCh("win:yield")(),
    takeKeyboard: cmdCh("win:take-keyboard")(),
    writingTab: cmdCh("write:tab")<[to: WriteTabTo]>(),
    writingTabClosed: cmdCh("write:tab-closed")<[entry: Id]>(),
    openWriting: cmdCh("write:open")<[entry: Id]>(),
    openContext: cmdCh("context:open")<[target: ContextOpenTarget]>(),
    contextNotify: cmdCh("context:notify")<[notification: ContextAgentNotification]>(),
    contextNotifyDismiss: cmdCh("context:notify-dismiss")<[key: string, title?: string]>(),
    contextReady: cmdCh("context:ready")(),
    contextOverlayReady: cmdCh("context-overlay:ready")(),
    contextOverlayUpdate: cmdCh("context-overlay:update")<[update: ContextOverlayUpdate]>(),
    contextOverlayEvent: cmdCh("context-overlay:event")<[event: ContextOverlayEvent]>(),
    contextOverlayPresented: cmdCh("context-overlay:presented")<[ack: ContextOverlayPresented]>(),
    contextCycleEnd: cmdCh("context:cycle-end")(),
    popOut: cmdCh("win:pop-out")<[thread: string]>(),
    inPrivate: cmdCh("attention:private")<[on: boolean]>(),
    reportFocus: cmdCh("win:dom-focus")<[focused: boolean]>(),
    setColumns: cmdCh("win:columns")<[n: number]>(),
    summonDrawn: cmdCh("win:summon-drawn")(),
    report: cmdCh("diag:report")<[problem: ProblemReport]>(),
    reportStall: cmdCh("diag:stall")<[ms: number, message: string]>(),
    openExternal: cmdCh("open:external")<[url: string]>(),
    openAsset: cmdCh("open:asset")<[name: string]>(),
    copy: cmdCh("clipboard:write")<[text: string]>(),
    recordUsage: cmdCh("usage:record")<[counts: Count[]]>(),
    restartToUpdate: cmdCh("update:restart")(),
    canvasFramesSync: cmdCh("canvas-frame:sync")<[specs: CanvasLiveFrameSpec[]]>(),
    canvasFramesInput: cmdCh("canvas-frame:input")<[frameId: string, event: CanvasLiveFrameInput]>(),
    canvasFramesReload: cmdCh("canvas-frame:reload")<[frameId: string]>(),
    canvasFramesDispose: cmdCh("canvas-frame:dispose")(),
    openTaskManager: cmdCh("task-manager:open")(),
    statsSetUsageLimits: cmdCh("stats:usage-limits")<[plans: UsageLimitPlan[]]>(),
  },
  on: {
    onRemindSaid: pushCh("remind:said")<{ entry: Id; day: string; words: string }>(),
    onCaptured: pushCh("capture:done")<Attachment>(),
    onYielding: pushCh("win:yielding")<null>(),
    onSummon: pushCh("win:summon")<SummonTarget>(),
    onWritingOpen: pushCh("write:open")<Id[]>(),
    onWritingTabs: pushCh("write:tabs")<WriteTabs>(),
    onWritingCloseTab: pushCh("write:close-tab")<Id>(),
    onWarm: pushCh("win:warm")<null>(),
    onContextNavigate: pushCh("context:navigate")<ContextOpenTarget>(),
    onInset: pushCh("win:inset")<number>(),
    onCycle: pushCh("win:cycle")<CyclePhase>(),
    onTaskCycle: pushCh("win:task-cycle")<CyclePhase>(),
    onStatus: pushCh("wm:changed")<SidebarStatus>(),
    onUpdateChanged: pushCh("update:changed")<PendingUpdate | null>(),
    onStatsSnapshot: pushCh("stats:snapshot")<StatsSnapshot>(),
    onStatsRefreshUsageLimits: pushCh("stats:refresh-usage-limits")<null>(),
    onTaskManagerSnapshot: pushCh("task-manager:snapshot")<TaskManagerSnapshot>(),
  },
  listen: {
    onCanvasFrameStatus: pushCh("canvas-frame:status")<CanvasLiveFrameStatus>(),
    onContextOverlayUpdate: pushCh("context-overlay:update")<ContextOverlayUpdate>(),
    onContextOverlayEvent: pushCh("context-overlay:event")<ContextOverlayEvent>(),
  },
} as const;

type CoreInvokeMap = typeof CORE_IPC_SPEC.invoke;
type CoreSendMap = typeof CORE_IPC_SPEC.send;
type CoreOnMap = typeof CORE_IPC_SPEC.on;
type CoreListenMap = typeof CORE_IPC_SPEC.listen;
type CorePushMap = CoreOnMap & CoreListenMap;

/** Renderer asks, main answers. */
export type Requests = BrowserRequests & {
  [K in keyof CoreInvokeMap as ChannelName<CoreInvokeMap[K]>]: SpecOf<CoreInvokeMap[K]>;
};

/** Renderer tells main. */
export type Commands = BrowserCommands & {
  [K in keyof CoreSendMap as ChannelName<CoreSendMap[K]>]: SpecOf<CoreSendMap[K]>;
};

/** Main tells the renderer. */
export type Pushes = BrowserPushes & {
  [K in keyof CorePushMap as ChannelName<CorePushMap[K]>]: SpecOf<CorePushMap[K]>;
};

export type CorePreloadApi = {
  [K in keyof CoreInvokeMap]: SpecOf<CoreInvokeMap[K]> extends { args: infer A extends unknown[]; result: infer Res }
    ? (...args: A) => Promise<Res>
    : never;
} & {
  [K in keyof CoreSendMap]: SpecOf<CoreSendMap[K]> extends infer A extends unknown[] ? (...args: A) => void : never;
} & {
  [K in keyof CoreOnMap]: (cb: (payload: SpecOf<CoreOnMap[K]>) => void) => void;
} & {
  [K in keyof CoreListenMap]: (cb: (payload: SpecOf<CoreListenMap[K]>) => void) => () => void;
};

export const DESKTOP_BRIDGE_INVOKE = {
  getLocalEnvironmentBearerToken: reqCh("agents-bridge:local-token")<[], unknown>(),
  getConnectionCatalog: reqCh("agents-bridge:catalog-get")<[], string | null>(),
  setConnectionCatalog: reqCh("agents-bridge:catalog-set")<[raw: unknown], boolean>(),
  discoverSshHosts: reqCh("agents-bridge:ssh-discover")<[], unknown>(),
  resolveSshHost: reqCh("agents-bridge:ssh-resolve")<[alias: unknown], unknown>(),
  ensureSshEnvironment: reqCh("agents-bridge:ssh-ensure")<[target: unknown, opts: unknown], unknown>(),
  disconnectSshEnvironment: reqCh("agents-bridge:ssh-disconnect")<[target: unknown], unknown>(),
  fetchSshEnvironmentDescriptor: reqCh("agents-bridge:ssh-descriptor")<[httpBaseUrl: unknown], unknown>(),
  bootstrapSshBearerSession: reqCh("agents-bridge:ssh-bootstrap")<
    [httpBaseUrl: unknown, credential: unknown],
    unknown
  >(),
  fetchSshSessionState: reqCh("agents-bridge:ssh-session")<[httpBaseUrl: unknown, bearerToken: unknown], unknown>(),
  resolveSshPasswordPrompt: reqCh("agents-bridge:ssh-prompt-resolve")<[requestId: unknown, password: unknown]>(),
} as const;

export type DesktopBridgeRequests = {
  [K in keyof typeof DESKTOP_BRIDGE_INVOKE as ChannelName<(typeof DESKTOP_BRIDGE_INVOKE)[K]>]: SpecOf<
    (typeof DESKTOP_BRIDGE_INVOKE)[K]
  >;
};
