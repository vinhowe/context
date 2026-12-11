// Cohesive workspace multiplexer controller: maps Agents surface intents to PaneSurfaces,
// links surfaces to the active task, and builds WorkspaceStageContext.
import type { AgentIssuesTarget, AgentSurfaceIntent, AgentThreadSummary } from "@context/agents";
import type { CanvasHostConfig } from "@context/canvas-web/host";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { ContextOpenTarget } from "$shared/ipc";
import type { Id } from "$shared/model";
import { newThread as createOutlinerThread } from "../actions";
import type { BrowserStore } from "../browser/browser.svelte";
import type { BrowserPaneSlotRegistry } from "../browser/pane-slots";
import type { CanvasBoardsStore } from "../canvas-boards.svelte";
import type { CanvasPaletteBridge } from "../canvas-palette-provider";
import { store as outlinerStore } from "../store.svelte";
import { pruneSlotsForLayout } from "./browser-bridge";
import { preferredBrowserTabForActiveWorkspace, resolveTargetWorkspaceForSurface } from "./isolation";
import { findPaneById, findPaneByKind, paneSurfaceKey } from "./layout";
import type { PaneCommand } from "./multiplex-keys";
import type { WorkspaceStageContext } from "./stage-context";
import type { TimelineStore } from "./store.svelte";
import type { CanvasBoardOption, OutlinerThreadOption, PaneSurface, TaskTabSnapshot, WorkspaceLayout } from "./types";

const UTILITY_VIEWS: readonly string[] = ["issues", "providers", "extensions", "new"];

export function isUtilityView(view: string): boolean {
  return UTILITY_VIEWS.includes(view);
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

function surfaceFromRoute(deps: RouteFallbackDeps): PaneSurface | null {
  const { route } = deps;
  if (route.view === "thread") return threadSurfaceFromRoute(deps);
  if (route.view === "canvas") return deps.canvasBoardId ? { kind: "canvas", boardId: deps.canvasBoardId } : null;
  if (route.view === "outliner") {
    return deps.outlinerThreadId ? { kind: "outliner", threadId: deps.outlinerThreadId } : null;
  }
  if (route.view === "browser") return deps.activeTab ? { kind: "browser", tabUid: deps.activeTab.uid } : null;
  return null;
}

export function stageSurfaceIntent(
  layout: WorkspaceLayout | undefined,
  multiplexActive: boolean,
): AgentSurfaceIntent | null {
  if (!multiplexActive || !layout) return null;
  const surface = findPaneById(layout.root, layout.focusedPaneId)?.surface;
  if (surface?.kind === "agent") {
    return { kind: "thread", environmentId: surface.environmentId, threadId: surface.threadId };
  }
  if (surface?.kind === "outliner") return { kind: "outliner" };
  if (surface?.kind === "canvas") return { kind: "canvas" };
  return null;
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

const PANE_COMMAND_ACTIONS: Readonly<
  Record<PaneCommand, (timeline: TimelineStore, onFocusSidebar?: () => void) => void>
> = {
  "pane-split-right": (t) => t.splitFocused("row", { kind: "picker" }),
  "pane-split-down": (t) => t.splitFocused("col", { kind: "picker" }),
  "pane-close": (t) => {
    t.closeFocusedPane();
  },
  "pane-toggle-zoom": (t) => t.togglePaneZoom(),
  "pane-focus-left": (t, onFocusSidebar) => {
    if (!t.focusDirection("left")) onFocusSidebar?.();
  },
  "pane-focus-right": (t) => {
    t.focusDirection("right");
  },
  "pane-focus-up": (t) => {
    t.focusDirection("up");
  },
  "pane-focus-down": (t) => {
    t.focusDirection("down");
  },
  "pane-focus-prev": (t) => t.cyclePaneFocus(-1),
  "pane-focus-next": (t) => t.cyclePaneFocus(1),
  "focus-sidebar": (_t, onFocusSidebar) => {
    onFocusSidebar?.();
  },
};

function executePaneCommand(
  cmd: PaneCommand,
  timeline: TimelineStore,
  browserStore: BrowserStore,
  onFocusSidebar?: () => void,
): void {
  if (cmd === "focus-sidebar") {
    onFocusSidebar?.();
    return;
  }
  if (cmd === "pane-focus-left" && !timeline.focusDirection("left")) {
    onFocusSidebar?.();
    return;
  }
  PANE_COMMAND_ACTIONS[cmd](timeline, onFocusSidebar);
  const surface = timeline.focusedPane?.surface;
  if (surface?.kind === "browser") browserStore.selectTab(surface.tabUid);
}

export interface WorkspaceActionsDeps {
  readonly timeline: TimelineStore;
  readonly browserStore: BrowserStore;
  readonly slotRegistry: BrowserPaneSlotRegistry;
  readonly canvasPalette: CanvasPaletteBridge;
  readonly ensureStage: () => void;
  readonly resolveSurfaceTitle: (surface: PaneSurface) => string;
  readonly getDefaultOutlinerThreadId: () => string | null;
  readonly getDefaultCanvasBoardId: () => string | null;
  readonly onCanvasBoardSelected: (boardId: string) => void;
  readonly onFocusSidebar?: () => void;
}

export interface WorkspaceSurfaceActions {
  readonly openBrowserTab: (uid: string, split?: boolean, workspaceId?: string | null) => void;
  readonly openActiveBrowser: () => void;
  readonly openNewBrowserTab: (url?: string, targetPaneId?: string, split?: boolean) => void;
  readonly openUnassignedBrowserTab: (url?: string) => void;
  readonly reopenBrowserTab: () => void;
  readonly reopenClosedTabForTask: (taskId: string, snap: TaskTabSnapshot, split?: boolean) => void;
  readonly openOutlinerThread: (threadId: string, split?: boolean, workspaceId?: string | null) => void;
  readonly openAgentThread: (
    environmentId: string,
    threadId: string,
    split?: boolean,
    workspaceId?: string | null,
  ) => void;
  readonly openCanvasBoard: (boardId: string, split?: boolean, workspaceId?: string | null) => void;
  readonly openSurfaceIntent: (intent: AgentSurfaceIntent) => void;
  readonly splitWithSurface: (surface: PaneSurface) => void;
  readonly runPaneCommand: (cmd: PaneCommand) => void;
  readonly toggleOutlinerSplit: (fallbackThreadId: string | null) => void;
  readonly syncBrowserTabForSurface: (surface: PaneSurface) => void;
  readonly pruneSlots: () => void;
}

export interface NavTargetState {
  issues: AgentIssuesTarget | null;
  outlinerThread: { id: Id; seq: number } | null;
  canvasBoardId: string | undefined;
  extensionsSeq: number | null;
  draft: { readonly entryId: Id; readonly title: string; readonly text: string } | null;
}

export function emptyNavTargets(prev?: NavTargetState): NavTargetState {
  return {
    issues: null,
    outlinerThread: prev?.outlinerThread ?? null,
    canvasBoardId: prev?.canvasBoardId,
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
    if (target.threadId) {
      next.outlinerThread = { id: target.threadId, seq: nextSeq() };
      ws.openOutlinerThread(target.threadId);
    } else {
      ws.openSurfaceIntent({ kind: "outliner" });
    }
  } else if (target.kind === "canvas") {
    if (target.boardId) ws.openCanvasBoard(target.boardId);
    else ws.openSurfaceIntent({ kind: "canvas" });
  } else if (target.kind === "browser") {
    if (target.url) ws.openNewBrowserTab(target.url);
    else ws.openActiveBrowser();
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

function openTabIntoPane(
  deps: WorkspaceActionsDeps,
  url: string | undefined,
  targetPaneId: string | undefined,
  split = false,
): void {
  deps.ensureStage();
  const targetTaskId = deps.timeline.state.activeTaskId;
  void deps.browserStore.openTab(url).then((newUid) => {
    if (newUid === null) return;
    const surf: PaneSurface = { kind: "browser", tabUid: newUid };
    if (targetTaskId) deps.timeline.linkTab(targetTaskId, newUid);
    if (deps.timeline.state.activeTaskId !== targetTaskId) return;
    if (split) deps.timeline.openSurface(surf, "split-right");
    else if (targetPaneId) deps.timeline.replacePaneSurface(targetPaneId, surf);
    else deps.timeline.openSurface(surf);
  });
}

function openUnassignedTab(deps: WorkspaceActionsDeps, url: string | undefined): void {
  deps.timeline.expectNextTabUnassigned();
  void deps.browserStore.openTab(url).then((newUid) => {
    if (newUid === null || deps.timeline.state.activeTaskId !== null) return;
    deps.ensureStage();
    deps.timeline.openSurface({ kind: "browser", tabUid: newUid });
  });
}

function switchWorkspaceForSurface(
  deps: WorkspaceActionsDeps,
  surface: PaneSurface,
  split: boolean,
  workspaceId?: string | null,
): void {
  if (split) return;
  const decision = resolveTargetWorkspaceForSurface(deps.timeline.state, surface, workspaceId);
  if (decision.kind !== "switch") return;
  if (decision.taskId) deps.timeline.switchTask(decision.taskId);
  else deps.timeline.pauseTask();
  pruneSlotsForLayout(deps.timeline, deps.slotRegistry);
}

function openBrowserTabInStage(
  deps: WorkspaceActionsDeps,
  uid: string,
  split: boolean,
  workspaceId?: string | null,
): void {
  deps.ensureStage();
  const surf: PaneSurface = { kind: "browser", tabUid: uid };
  switchWorkspaceForSurface(deps, surf, split, workspaceId);
  linkSurfaceToTask(deps.timeline, surf, deps.resolveSurfaceTitle(surf));
  deps.timeline.openSurface(surf, split ? "split-right" : "focus-or-replace");
  deps.browserStore.selectTab(uid);
}

function openActiveBrowserInStage(deps: WorkspaceActionsDeps): void {
  const liveUids = deps.browserStore.snapshot.tabs.map((t) => t.uid);
  const uid = preferredBrowserTabForActiveWorkspace(
    deps.timeline.state,
    liveUids,
    deps.browserStore.snapshot.activeTabUid,
  );
  if (uid) openBrowserTabInStage(deps, uid, false);
  else openTabIntoPane(deps, undefined, undefined);
}

function reopenClosedSnapshot(deps: WorkspaceActionsDeps, taskId: string, snap: TaskTabSnapshot, split = false): void {
  if (!split && deps.timeline.state.activeTaskId !== taskId) {
    deps.timeline.switchTask(taskId);
    pruneSlotsForLayout(deps.timeline, deps.slotRegistry);
  }
  const targetId = split ? deps.timeline.state.activeTaskId : taskId;
  if (targetId) deps.timeline.expectReopenForTask(targetId, snap);
  openTabIntoPane(deps, snap.url, undefined, split);
}

async function reopenBrowserTabInStage(deps: WorkspaceActionsDeps): Promise<void> {
  deps.ensureStage();
  const reopened = await deps.browserStore.reopenTab();
  if (reopened !== null) return;
  const task = deps.timeline.activeTask;
  const snap = task?.closedTabs[0];
  if (task && snap) reopenClosedSnapshot(deps, task.id, snap, false);
}

function openSurfaceIntentInStage(
  deps: WorkspaceActionsDeps,
  intent: AgentSurfaceIntent,
  openers: {
    readonly openAgent: (envId: string, threadId: string) => void;
    readonly openOutliner: (threadId: string) => void;
    readonly openCanvas: (boardId: string) => void;
  },
): void {
  if (intent.kind === "thread") return openers.openAgent(intent.environmentId, intent.threadId);
  if (intent.kind === "outliner") {
    const tid = deps.getDefaultOutlinerThreadId();
    if (tid) openers.openOutliner(tid);
    else deps.ensureStage();
    return;
  }
  const bid = deps.getDefaultCanvasBoardId();
  if (bid) openers.openCanvas(bid);
  else deps.ensureStage();
}

function runStageAction(deps: WorkspaceActionsDeps, fn: () => void): void {
  deps.ensureStage();
  if (!deps.timeline.activeLayout) deps.timeline.openSurface({ kind: "picker" });
  fn();
  pruneSlotsForLayout(deps.timeline, deps.slotRegistry);
}

function splitSurfaceInStage(deps: WorkspaceActionsDeps, surface: PaneSurface): void {
  deps.ensureStage();
  if (!deps.timeline.activeLayout) deps.timeline.openSurface({ kind: "picker" });
  linkSurfaceToTask(deps.timeline, surface, deps.resolveSurfaceTitle(surface));
  deps.timeline.openSurface(surface, "split-right");
  if (surface.kind === "browser") deps.browserStore.selectTab(surface.tabUid);
  else pruneSlotsForLayout(deps.timeline, deps.slotRegistry);
}

function toggleOutlinerSplitPane(
  timeline: TimelineStore,
  fallbackId: string | null,
  openOutliner: (threadId: string, split: boolean) => void,
): void {
  const current = timeline.activeLayout;
  const existing = current ? findPaneByKind(current.root, "outliner") : null;
  if (existing && timeline.closePaneById(existing.id)) return;
  const threadId = timeline.preferredOutlinerThreadId(fallbackId);
  if (threadId) openOutliner(threadId, Boolean(current));
  else timeline.splitFocused("row", { kind: "picker" });
}

export function createWorkspaceSurfaceActions(deps: WorkspaceActionsDeps): WorkspaceSurfaceActions {
  const { timeline, browserStore, slotRegistry } = deps;
  const prune = (): void => pruneSlotsForLayout(timeline, slotRegistry);
  const associate = (surface: PaneSurface, title?: string): void =>
    linkSurfaceToTask(timeline, surface, title ?? deps.resolveSurfaceTitle(surface));
  const openNonBrowser = (surface: PaneSurface, split: boolean, workspaceId?: string | null): void => {
    deps.ensureStage();
    switchWorkspaceForSurface(deps, surface, split, workspaceId);
    associate(surface);
    timeline.openSurface(surface, split ? "split-right" : "focus-or-replace");
    prune();
  };
  const openOutlinerThread = (threadId: string, split = false, workspaceId?: string | null): void => {
    void outlinerStore.init().catch(() => undefined);
    openNonBrowser({ kind: "outliner", threadId }, split, workspaceId);
  };
  const openCanvasBoard = (boardId: string, split = false, workspaceId?: string | null): void => {
    deps.onCanvasBoardSelected(boardId);
    deps.canvasPalette.selectBoard(boardId);
    openNonBrowser({ kind: "canvas", boardId }, split, workspaceId);
  };
  const openAgentThread = (environmentId: string, threadId: string, split = false, workspaceId?: string | null): void =>
    openNonBrowser({ kind: "agent", environmentId, threadId }, split, workspaceId);
  const openers = { openAgent: openAgentThread, openOutliner: openOutlinerThread, openCanvas: openCanvasBoard };
  return {
    openBrowserTab: (uid, split = false, workspaceId) => openBrowserTabInStage(deps, uid, split, workspaceId),
    openActiveBrowser: () => openActiveBrowserInStage(deps),
    openNewBrowserTab: (url, targetPaneId, split = false) => openTabIntoPane(deps, url, targetPaneId, split),
    openUnassignedBrowserTab: (url) => openUnassignedTab(deps, url),
    reopenBrowserTab: () => void reopenBrowserTabInStage(deps),
    reopenClosedTabForTask: (taskId, snap, split = false) => reopenClosedSnapshot(deps, taskId, snap, split),
    openOutlinerThread,
    openAgentThread,
    openCanvasBoard,
    openSurfaceIntent: (intent) => openSurfaceIntentInStage(deps, intent, openers),
    splitWithSurface: (surface) => splitSurfaceInStage(deps, surface),
    runPaneCommand: (cmd) =>
      cmd === "focus-sidebar"
        ? deps.onFocusSidebar?.()
        : runStageAction(deps, () => executePaneCommand(cmd, timeline, browserStore, deps.onFocusSidebar)),
    toggleOutlinerSplit: (fallbackId) =>
      runStageAction(deps, () => toggleOutlinerSplitPane(timeline, fallbackId, openOutlinerThread)),
    syncBrowserTabForSurface: (surface) => {
      deps.ensureStage();
      prune();
      if (surface.kind === "browser") browserStore.selectTab(surface.tabUid);
    },
    pruneSlots: prune,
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
  readonly onNewBrowserTabForPane: (paneId: string, url?: string, split?: boolean) => void;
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
    onPickSurfaceForPane: (paneId, surface, title, split = false) => {
      linkSurfaceToTask(timeline, surface, title);
      if (split) timeline.openSurface(surface, "split-right");
      else timeline.replacePaneSurface(paneId, surface);
      pruneSlotsForLayout(timeline, deps.slotRegistry);
      if (surface.kind === "browser") {
        browserStore.selectTab(surface.tabUid);
      } else if (surface.kind === "canvas") {
        deps.onSelectCanvasBoard(surface.boardId);
      }
    },
    onLinkSurfaceToActiveTask: (surface, title) => linkSurfaceToTask(timeline, surface, title),
    onCreateOutlinerForPane: async (paneId, name) => {
      const targetTaskId = timeline.state.activeTaskId;
      await outlinerStore.init();
      const id = await createOutlinerThread(name);
      if (targetTaskId) timeline.linkOutlinerThread(targetTaskId, { threadId: id, title: name });
      if (timeline.state.activeTaskId === targetTaskId) {
        timeline.replacePaneSurface(paneId, { kind: "outliner", threadId: id });
      }
    },
    onCreateCanvasForPane: async (paneId, title) => {
      const targetTaskId = timeline.state.activeTaskId;
      const created = await canvasBoardsStore.createBoard(title);
      if (!created) return;
      if (targetTaskId) timeline.linkCanvasBoard(targetTaskId, { boardId: created.id, title: created.title });
      if (timeline.state.activeTaskId === targetTaskId) {
        timeline.replacePaneSurface(paneId, { kind: "canvas", boardId: created.id });
      }
    },
    onSplitDraggingChange: deps.onSplitDraggingChange,
  };
}
