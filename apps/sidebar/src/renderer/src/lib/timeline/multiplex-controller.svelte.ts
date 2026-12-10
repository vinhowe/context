// Cohesive workspace multiplexer controller: routes pane commands, maps Agents routes to
// PaneSurfaces, links surfaces to the active task, and builds WorkspaceStageContext.
import type { AgentIssuesTarget, AgentThreadRef, AgentThreadSummary } from "@context/agents";
import type { CanvasHostConfig, LiveAppFrameBridge } from "@context/canvas-web/host";
import type { BrowserHostCommand, BrowserTabSummary } from "$shared/browser-ipc";
import type { ContextOpenTarget } from "$shared/ipc";
import type { Id } from "$shared/model";
import { newThread as createOutlinerThread } from "../actions";
import type { BrowserStore } from "../browser/browser.svelte";
import type { BrowserPaneSlotRegistry } from "../browser/pane-slots.svelte";
import type { CanvasBoardsStore } from "../canvas-boards.svelte";
import type { CanvasPaletteBridge } from "../canvas-palette-provider";
import { store as outlinerStore } from "../store.svelte";
import { findPaneById, paneSurfaceKey } from "./layout";
import type { PaneCommand } from "./multiplex-keys";
import type { WorkspaceStageContext } from "./stage-context";
import type { TimelineStore } from "./store.svelte";
import type { CanvasBoardOption, OutlinerThreadOption, PaneSurface, WorkspaceLayout } from "./types";

const UTILITY_VIEWS: readonly string[] = ["issues", "providers", "extensions", "new"];

export function isUtilityView(view: string): boolean {
  return UTILITY_VIEWS.includes(view);
}

export function httpBaseFromHub(hub: string | null): string {
  return hub
    ? hub
        .replace(/^ws/i, "http")
        .replace(/\/sync\/?$/i, "")
        .replace(/\/+$/, "")
    : "http://127.0.0.1:9330";
}

export function createLiveFramesBridge(): LiveAppFrameBridge {
  return {
    syncFrames: (specs) => window.sidebar.canvasFramesSync([...specs]),
    onFrameVideo: (cb) => window.sidebar.onCanvasFrameVideo(cb),
    onFrameStatus: (cb) => window.sidebar.onCanvasFrameStatus(cb),
    sendInput: (frameId, event) => window.sidebar.canvasFramesInput(frameId, event),
    reload: (frameId) => window.sidebar.canvasFramesReload(frameId),
    captureSnapshot: (frameId) => window.sidebar.canvasFramesSnapshot(frameId),
    inspectDesign: (frameId) => window.sidebar.canvasFramesInspect(frameId),
    disposeAll: () => window.sidebar.canvasFramesDispose(),
  };
}

export function createCanvasHostConfig(opts: {
  readonly canvasServer: string | null;
  readonly boardId?: string;
  readonly liveFrames: LiveAppFrameBridge;
  readonly paletteHost: CanvasPaletteBridge["host"];
}): CanvasHostConfig {
  return {
    apiBaseUrl: "/canvas-proxy",
    ...(opts.canvasServer ? { wsBaseUrl: opts.canvasServer.replace(/^http/i, "ws") } : {}),
    fontsBaseUrl: "/assets/fonts",
    fallbackFontsBaseUrl: "/assets/fallback-fonts",
    syncUrl: false,
    ...(opts.boardId ? { initialBoardId: opts.boardId } : {}),
    embedded: true,
    liveFrames: opts.liveFrames,
    paletteHost: opts.paletteHost,
  };
}

export function linkEntryToAgentThread(entryId: Id, environmentId: string, threadId: string): void {
  void Promise.all([import("../store.svelte"), import("../actions")])
    .then(async ([{ store }, { linkAgent }]) => {
      await store.init();
      await linkAgent(entryId, { environmentId, threadId });
    })
    .catch(() => undefined);
}

export interface HostCommandDeps {
  readonly browserStore: BrowserStore;
  readonly onOpenCommandBar: () => void;
  readonly onToggleSidebar: () => void;
  readonly onCloseActive: () => void;
  readonly onPaneCommand: (cmd: PaneCommand) => void;
}

function dispatchMruKey(shiftKey: boolean): void {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", ctrlKey: true, shiftKey, bubbles: true }));
}

/** VS Code-style Cmd+W: closes the active browser tab or focused split pane, never the whole window. */
export function closeActiveWorkspaceItem(
  timeline: TimelineStore,
  browserStore: BrowserStore,
  multiplexActive: boolean,
): void {
  if (!multiplexActive) return;
  const focused = timeline.focusedPane;
  if (focused?.surface.kind === "browser") {
    const tabUid = focused.surface.tabUid;
    const tab = browserStore.snapshot.tabs.find((t) => t.uid === tabUid);
    if (tab) browserStore.closeTab(tab.id);
    return;
  }
  if (timeline.isMultiPane) timeline.closeFocusedPane();
}

export function createHostCommandRouter(deps: HostCommandDeps): Readonly<Record<BrowserHostCommand, () => void>> {
  const { browserStore, onPaneCommand } = deps;
  return {
    "open-command-bar": deps.onOpenCommandBar,
    "toggle-sidebar": deps.onToggleSidebar,
    "focus-address": () => browserStore.focusAddress(),
    "toggle-find": () => browserStore.toggleFind(true),
    "find-next": () => browserStore.findStep(true),
    "find-prev": () => browserStore.findStep(false),
    "find-use-selection": () => void browserStore.useSelectionForFind(),
    "url-copied": () => browserStore.markUrlCopied(),
    "open-downloads": () =>
      browserStore.openOverlay("downloads", { x: window.innerWidth - 120, y: 12, width: 28, height: 28 }),
    "mru-next": () => dispatchMruKey(false),
    "mru-prev": () => dispatchMruKey(true),
    "toggle-pin": () => undefined,
    "close-active": deps.onCloseActive,
    "pane-split-right": () => onPaneCommand("pane-split-right"),
    "pane-split-down": () => onPaneCommand("pane-split-down"),
    "pane-close": () => onPaneCommand("pane-close"),
    "pane-toggle-zoom": () => onPaneCommand("pane-toggle-zoom"),
    "pane-focus-left": () => onPaneCommand("pane-focus-left"),
    "pane-focus-right": () => onPaneCommand("pane-focus-right"),
    "pane-focus-up": () => onPaneCommand("pane-focus-up"),
    "pane-focus-down": () => onPaneCommand("pane-focus-down"),
    "pane-focus-prev": () => onPaneCommand("pane-focus-prev"),
    "pane-focus-next": () => onPaneCommand("pane-focus-next"),
  };
}

interface RouteSnapshot {
  readonly view: string;
  readonly environmentId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
}

export interface RouteFallbackDeps {
  readonly route: RouteSnapshot;
  readonly localEnvironmentId?: string | null | undefined;
  readonly activeTab: BrowserTabSummary | null;
  readonly canvasBoardId: string | null;
  readonly outlinerThreadId: string | null;
}

function threadSurfaceFromRoute(deps: RouteFallbackDeps): PaneSurface | null {
  const { route } = deps;
  const environmentId = route.environmentId ?? deps.localEnvironmentId ?? null;
  return route.threadId && environmentId ? { kind: "agent", environmentId, threadId: route.threadId } : null;
}

export function surfaceFromRoute(deps: RouteFallbackDeps): PaneSurface | null {
  const { route } = deps;
  if (route.view === "thread") return threadSurfaceFromRoute(deps);
  if (route.view === "canvas") return deps.canvasBoardId ? { kind: "canvas", boardId: deps.canvasBoardId } : null;
  if (route.view === "outliner") {
    return deps.outlinerThreadId ? { kind: "outliner", threadId: deps.outlinerThreadId } : null;
  }
  if (route.view === "browser") return deps.activeTab ? { kind: "browser", tabUid: deps.activeTab.uid } : null;
  return null;
}

export function fallbackSurface(deps: RouteFallbackDeps): PaneSurface {
  return (
    surfaceFromRoute(deps) ?? (deps.activeTab ? { kind: "browser", tabUid: deps.activeTab.uid } : { kind: "picker" })
  );
}

export function reconcileHydratedBrowserTab(
  timeline: TimelineStore,
  browserStore: BrowserStore,
  hydratedTab: BrowserTabSummary,
): void {
  const surface = timeline.focusedPane?.surface;
  if (surface?.kind === "browser") {
    const persisted = browserStore.snapshot.tabs.find((t) => t.uid === surface.tabUid);
    if (persisted && persisted.id !== hydratedTab.id) browserStore.selectTab(persisted.id);
    return;
  }
  if (surface?.kind === "picker" && !timeline.state.activeTaskId) {
    timeline.syncBrowserActiveTab(hydratedTab.uid);
  }
}

export function computeFocusedSurfaceKey(
  multiplexActive: boolean,
  layout: WorkspaceLayout | undefined,
  deps: RouteFallbackDeps,
): string | null {
  if (multiplexActive && layout) {
    const leaf = findPaneById(layout.root, layout.focusedPaneId);
    return leaf ? paneSurfaceKey(leaf.surface) : null;
  }
  const surface = surfaceFromRoute(deps);
  return surface ? paneSurfaceKey(surface) : null;
}

function linkSurfaceToTask(timeline: TimelineStore, surface: PaneSurface, title: string): void {
  const taskId = timeline.state.activeTaskId;
  if (!taskId) return;
  if (surface.kind === "browser") timeline.linkTab(taskId, surface.tabUid);
  else if (surface.kind === "agent") {
    timeline.linkAgentThread(taskId, { environmentId: surface.environmentId, threadId: surface.threadId, title });
  } else if (surface.kind === "canvas") {
    timeline.linkCanvasBoard(taskId, { boardId: surface.boardId, title });
  } else if (surface.kind === "outliner") {
    timeline.linkOutlinerThread(taskId, { threadId: surface.threadId, title });
  }
}

const PANE_COMMAND_ACTIONS: Readonly<Record<PaneCommand, (timeline: TimelineStore) => void>> = {
  "pane-split-right": (t) => t.splitFocused("row", { kind: "picker" }),
  "pane-split-down": (t) => t.splitFocused("col", { kind: "picker" }),
  "pane-close": (t) => {
    t.closeFocusedPane();
  },
  "pane-toggle-zoom": (t) => t.togglePaneZoom(),
  "pane-focus-left": (t) => t.focusDirection("left"),
  "pane-focus-right": (t) => t.focusDirection("right"),
  "pane-focus-up": (t) => t.focusDirection("up"),
  "pane-focus-down": (t) => t.focusDirection("down"),
  "pane-focus-prev": (t) => t.cyclePaneFocus(-1),
  "pane-focus-next": (t) => t.cyclePaneFocus(1),
};

function executePaneCommand(cmd: PaneCommand, timeline: TimelineStore, browserStore: BrowserStore): void {
  PANE_COMMAND_ACTIONS[cmd](timeline);
  const surface = timeline.focusedPane?.surface;
  if (surface?.kind !== "browser") return;
  const tab = browserStore.snapshot.tabs.find((t) => t.uid === surface.tabUid);
  if (tab) browserStore.selectTab(tab.id);
}

export interface WorkspaceActionsDeps {
  readonly timeline: TimelineStore;
  readonly browserStore: BrowserStore;
  readonly canvasPalette: CanvasPaletteBridge;
  readonly ensureStage: () => void;
  readonly openBrowserRoute: () => void;
  readonly getFallbackSurface: () => PaneSurface;
  readonly onCanvasBoardSelected: (boardId: string) => void;
}

export interface WorkspaceSurfaceActions {
  readonly openBrowserTab: (id: number, split?: boolean) => void;
  readonly openNewBrowserTab: (url?: string, targetPaneId?: string) => void;
  readonly reopenBrowserTab: () => void;
  readonly openOutlinerThread: (threadId: string, split?: boolean) => void;
  readonly openAgentThread: (environmentId: string, threadId: string, split?: boolean) => void;
  readonly openCanvasBoard: (boardId: string, split?: boolean) => void;
  readonly splitWithSurface: (surface: PaneSurface) => void;
  readonly runPaneCommand: (cmd: PaneCommand) => void;
  readonly toggleOutlinerSplit: (fallbackThreadId: string | null) => void;
  readonly syncBrowserTabForSurface: (surface: PaneSurface) => void;
}

export interface NavTargetState {
  thread: AgentThreadRef | null;
  issues: AgentIssuesTarget | null;
  outlinerSeq: number | null;
  outlinerThread: { id: Id; seq: number } | null;
  canvasSeq: number | null;
  canvasBoardId: string | undefined;
  browserSeq: number | null;
  extensionsSeq: number | null;
  draft: { readonly entryId: Id; readonly title: string; readonly text: string } | null;
}

export function emptyNavTargets(prev?: NavTargetState): NavTargetState {
  return {
    thread: null,
    issues: null,
    outlinerSeq: null,
    outlinerThread: prev?.outlinerThread ?? null,
    canvasSeq: null,
    canvasBoardId: prev?.canvasBoardId,
    browserSeq: null,
    extensionsSeq: null,
    draft: null,
  };
}

function applySurfaceTarget(
  next: NavTargetState,
  target: ContextOpenTarget,
  nextSeq: () => number,
  ws: WorkspaceSurfaceActions,
): void {
  if (target.kind === "outliner") {
    next.outlinerSeq = nextSeq();
    if (!target.threadId) return;
    next.outlinerThread = { id: target.threadId, seq: next.outlinerSeq };
    ws.openOutlinerThread(target.threadId);
  } else if (target.kind === "canvas") {
    if (target.boardId) ws.openCanvasBoard(target.boardId);
    else next.canvasSeq = nextSeq();
  } else if (target.kind === "browser") {
    next.browserSeq = nextSeq();
    if (target.url) ws.openNewBrowserTab(target.url);
  } else {
    next.extensionsSeq = nextSeq();
  }
}

export function applyContextOpenTarget(
  prev: NavTargetState,
  target: ContextOpenTarget,
  nextSeq: () => number,
  ws: WorkspaceSurfaceActions,
): NavTargetState {
  const next = emptyNavTargets(prev);
  if (target.kind === "thread") {
    next.thread = { environmentId: target.environmentId, threadId: target.threadId };
    ws.openAgentThread(target.environmentId, target.threadId);
  } else if (target.kind === "draft") {
    next.draft = { entryId: target.entryId, title: target.title, text: target.text };
  } else if (target.kind === "issues") {
    next.issues = {
      ...(target.tab ? { tab: target.tab } : {}),
      ...(target.issueId ? { issueId: target.issueId } : {}),
    };
  } else {
    applySurfaceTarget(next, target, nextSeq, ws);
  }
  return next;
}

function openTabIntoPane(deps: WorkspaceActionsDeps, url: string | undefined, targetPaneId: string | undefined): void {
  deps.ensureStage();
  void deps.browserStore.openTab(url).then(async (newId) => {
    if (newId === null) return;
    let tab = deps.browserStore.snapshot.tabs.find((t) => t.id === newId);
    if (!tab) {
      const fresh = await deps.browserStore.refreshState();
      tab = fresh.tabs.find((t) => t.id === newId);
    }
    if (!tab) return;
    const surf: PaneSurface = { kind: "browser", tabUid: tab.uid };
    if (targetPaneId) deps.timeline.replacePaneSurface(targetPaneId, surf);
    else deps.timeline.openSurface(surf);
  });
}

export function createWorkspaceSurfaceActions(deps: WorkspaceActionsDeps): WorkspaceSurfaceActions {
  const { timeline, browserStore } = deps;
  const mode = (split: boolean): "split-right" | "focus-or-replace" => (split ? "split-right" : "focus-or-replace");
  const ensureSeeded = (): void => {
    if (!timeline.activeLayout) timeline.openSurface(deps.getFallbackSurface());
  };
  const selectUid = (uid: string): void => {
    const tab = browserStore.snapshot.tabs.find((t) => t.uid === uid);
    if (tab) browserStore.selectTab(tab.id);
  };
  return {
    openBrowserTab: (id, split = false) => {
      const tab = browserStore.snapshot.tabs.find((t) => t.id === id);
      browserStore.selectTab(id);
      deps.ensureStage();
      if (tab) timeline.openSurface({ kind: "browser", tabUid: tab.uid }, mode(split));
      else deps.openBrowserRoute();
    },
    openNewBrowserTab: (url, targetPaneId) => openTabIntoPane(deps, url, targetPaneId),
    reopenBrowserTab: () => {
      deps.ensureStage();
      void browserStore.reopenTab();
    },
    openOutlinerThread: (threadId, split = false) => {
      void outlinerStore.init().catch(() => undefined);
      deps.ensureStage();
      timeline.openSurface({ kind: "outliner", threadId }, mode(split));
    },
    openAgentThread: (environmentId, threadId, split = false) => {
      deps.ensureStage();
      timeline.openSurface({ kind: "agent", environmentId, threadId }, mode(split));
    },
    openCanvasBoard: (boardId, split = false) => {
      deps.ensureStage();
      deps.onCanvasBoardSelected(boardId);
      deps.canvasPalette.selectBoard(boardId);
      timeline.openSurface({ kind: "canvas", boardId }, mode(split));
    },
    splitWithSurface: (surface) => {
      deps.ensureStage();
      ensureSeeded();
      if (surface.kind === "browser") selectUid(surface.tabUid);
      timeline.openSurface(surface, "split-right");
    },
    runPaneCommand: (cmd) => {
      deps.ensureStage();
      ensureSeeded();
      executePaneCommand(cmd, timeline, browserStore);
    },
    toggleOutlinerSplit: (fallbackThreadId) => {
      deps.ensureStage();
      ensureSeeded();
      timeline.toggleOutlinerSplit(fallbackThreadId);
    },
    syncBrowserTabForSurface: (surface) => {
      deps.ensureStage();
      if (surface.kind === "browser") selectUid(surface.tabUid);
    },
  };
}

export interface StageContextDeps {
  readonly timeline: TimelineStore;
  readonly browserStore: BrowserStore;
  readonly slotRegistry: BrowserPaneSlotRegistry;
  readonly canvasPalette: CanvasPaletteBridge;
  readonly canvasBoardsStore: CanvasBoardsStore;
  readonly getAgentThreads: () => readonly AgentThreadSummary[];
  readonly getCanvasBoards: () => readonly CanvasBoardOption[];
  readonly getOutlinerThreads: () => readonly OutlinerThreadOption[];
  readonly getCanvasHostConfig: (boardId: string) => CanvasHostConfig;
  readonly isStoreReady: () => boolean;
  readonly getPrimaryCanvasPaneId: () => string | null;
  readonly getPrimaryOutlinerPaneId: () => string | null;
  readonly onSelectCanvasBoard: (boardId: string) => void;
  readonly onOpenExtensions: () => void;
  readonly onNewBrowserTabForPane: (paneId: string) => void;
  readonly onReopenBrowserTab: () => void;
  readonly onCloseBrowserTab: (id: number) => void;
  readonly onSplitDraggingChange: (dragging: boolean) => void;
}

export function buildWorkspaceStageContext(deps: StageContextDeps): WorkspaceStageContext {
  const { timeline, browserStore, canvasPalette, canvasBoardsStore } = deps;
  return {
    timeline,
    browserStore,
    slotRegistry: deps.slotRegistry,
    canvasPalette,
    getAgentThreads: deps.getAgentThreads,
    getCanvasBoards: deps.getCanvasBoards,
    getOutlinerThreads: deps.getOutlinerThreads,
    getCanvasHostConfig: deps.getCanvasHostConfig,
    isStoreReady: deps.isStoreReady,
    getPrimaryCanvasPaneId: deps.getPrimaryCanvasPaneId,
    getPrimaryOutlinerPaneId: deps.getPrimaryOutlinerPaneId,
    onOpenExtensions: deps.onOpenExtensions,
    onNewBrowserTabForPane: deps.onNewBrowserTabForPane,
    onReopenBrowserTab: deps.onReopenBrowserTab,
    onCloseBrowserTab: deps.onCloseBrowserTab,
    onPickSurfaceForPane: (paneId, surface, title) => {
      timeline.replacePaneSurface(paneId, surface);
      linkSurfaceToTask(timeline, surface, title);
      if (surface.kind === "browser") {
        const tab = browserStore.snapshot.tabs.find((t) => t.uid === surface.tabUid);
        if (tab) browserStore.selectTab(tab.id);
      } else if (surface.kind === "canvas") {
        deps.onSelectCanvasBoard(surface.boardId);
      }
    },
    onLinkSurfaceToActiveTask: (surface, title) => linkSurfaceToTask(timeline, surface, title),
    onCreateOutlinerForPane: async (paneId, name) => {
      await outlinerStore.init();
      const id = await createOutlinerThread(name);
      timeline.replacePaneSurface(paneId, { kind: "outliner", threadId: id });
      if (timeline.state.activeTaskId) {
        timeline.linkOutlinerThread(timeline.state.activeTaskId, { threadId: id, title: name });
      }
    },
    onCreateCanvasForPane: async (paneId, title) => {
      const created = await canvasBoardsStore.createBoard(title);
      if (!created) return;
      timeline.replacePaneSurface(paneId, { kind: "canvas", boardId: created.id });
      if (timeline.state.activeTaskId) {
        timeline.linkCanvasBoard(timeline.state.activeTaskId, { boardId: created.id, title: created.title });
      }
    },
    onSplitDraggingChange: deps.onSplitDraggingChange,
  };
}
