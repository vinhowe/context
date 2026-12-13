// Unified reactive workspace multiplexer & timeline controller provided via Svelte context.
// Replaces the layered host / multiplex-controller / stage-context / context-bridges / mru-controller
// callback-bag wrappers with a single cohesive owner for ContextWindowApp and all timeline/stage UI.
import { sidebar } from "$lib/ipc";
import { getContext, setContext, tick } from "svelte";
import {
  archiveAgentThread,
  closeTerminalSession,
  renameAgentThread,
  unarchiveAgentThread,
  type AgentIssuesTarget,
  type AgentSidebarMachineSummary,
  type AgentStatusRollup,
  type AgentSurfaceIntent,
  type AgentTerminalSummary,
  type AgentThreadSummary,
} from "@context/agents";
import type { CanvasHostConfig, LiveAppFrameBridge } from "@context/canvas-web/host";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { BuildInfo, ContextOpenTarget, CyclePhase } from "$shared/ipc";
import type { Id } from "$shared/model";
import { newThread as createOutlinerThread } from "../actions";
import type { BrowserStore } from "../browser/browser.svelte";
import type { BrowserPaneSlotRegistry } from "../browser/pane-slots";
import type { CanvasBoardsStore } from "../canvas-boards.svelte";
import type { CanvasPaletteBridge } from "../canvas-palette-provider";
import { isAddressable } from "../outlinepath";
import { plainTitleOf, UNMASKED } from "../refchips";
import { store as outlinerStore } from "../store.svelte";
import { renameThreadEntry } from "../thread-ops";
import { pruneSlotsForLayout } from "./browser-bridge";
import {
  isBarePickerLayout,
  preferredBrowserTabForActiveWorkspace,
  resolveTargetWorkspaceForSurface,
} from "./isolation";
import { findPaneById, findPaneByKind, paneSurfaceKey } from "./layout";
import { matchMultiplexKey, type PaneCommand } from "./multiplex-keys";
import { createTimelinePaletteBridge, type TimelinePaletteBridge } from "./palette.svelte";
import { PaneFocusRegistry } from "./pane-focus";
import { partitionForTask } from "./privacy";
import type { TimelineStore } from "./store.svelte";
import {
  closeSurfacesBatch,
  concreteSurfaceToLinkRef,
  describeConcreteSurface,
  openSurfacesBatch,
  type SurfaceAdapterHost,
  type SurfaceCloseTarget,
  type SurfaceLookupContext,
  type SurfaceOpenOptions,
} from "./surface-adapters";
import { createWorkspaceTerminal, type TerminalLaunchTarget } from "./terminal-actions";
import { buildLiveTitleMap, resolveDisplayTitle } from "./titles";
import {
  agentLinkKey,
  taskHasSurface,
  terminalLinkKey,
  type CanvasBoardOption,
  type ConcretePaneSurface,
  type MoveSurfaceRequest,
  type OutlinerThreadOption,
  type PaneSurface,
  type PlaceTaskItemRequest,
  type StageDropRequest,
  type TaskClosedLink,
  type TaskLinkRef,
  type TaskTabSnapshot,
  type TimelineTask,
  type WorkspaceLayout,
} from "./types";
import {
  orderUnassignedWorkspaceItems,
  orderWorkspaceItems,
  restoreTargetForTask,
  type WorkspaceItem,
  type WorkspaceLookup,
} from "./workspace";

const WORKSPACE_CTX = Symbol("context-workspace-controller");

export function setWorkspaceController(ctrl: WorkspaceController): WorkspaceController {
  return setContext(WORKSPACE_CTX, ctrl);
}

export function useWorkspaceController(): WorkspaceController {
  return getContext<WorkspaceController>(WORKSPACE_CTX);
}

// ── Pure surface & navigation helpers ────────────────────────────────────────

const UTILITY_VIEWS: readonly string[] = ["issues", "providers", "extensions", "new"];

export function isUtilityView(view: string): boolean {
  return UTILITY_VIEWS.includes(view);
}

export interface PaneMeta {
  readonly icon: "globe" | "bot" | "pen" | "list-tree" | "terminal" | "layout-grid";
  readonly title: string;
  readonly subtitle: string;
}

interface PaneInfoLookup {
  readonly browserTab: BrowserTabSummary | null;
  readonly agentInfo: AgentThreadSummary | null;
  readonly canvasInfo: CanvasBoardOption | null;
  readonly outlinerInfo: OutlinerThreadOption | null;
  readonly terminalInfo?: AgentTerminalSummary | null;
}

function describeBrowser(tab: BrowserTabSummary | null): PaneMeta {
  const title = tab && tab.title.length > 0 ? tab.title : tab && tab.url.length > 0 ? tab.url : "Browser";
  return { icon: "globe", title, subtitle: tab?.url ?? "" };
}

function describeAgent(info: AgentThreadSummary | null): PaneMeta {
  const subtitle = info ? `${info.projectName}, ${info.machineLabel}` : "";
  return { icon: "bot", title: resolveDisplayTitle(info?.title, undefined, "New thread"), subtitle };
}

function describeTerminal(
  surface: Extract<PaneSurface, { kind: "terminal" }>,
  info: AgentTerminalSummary | null | undefined,
): PaneMeta {
  const title = resolveDisplayTitle(info?.title, undefined, "Terminal");
  const cwd = info?.cwd ?? surface.cwd ?? "";
  const shortCwd = cwd.replace(/^\/(?:Users|home)\/[^/]+/, "~");
  const subtitle = info ? `${info.machineLabel}${shortCwd ? `, ${shortCwd}` : ""}` : shortCwd || "Terminal";
  return { icon: "terminal", title, subtitle };
}

export function describePaneSurface(surface: PaneSurface, info: PaneInfoLookup): PaneMeta {
  if (surface.kind === "browser") return describeBrowser(info.browserTab);
  if (surface.kind === "agent") return describeAgent(info.agentInfo);
  if (surface.kind === "canvas") {
    return { icon: "pen", title: resolveDisplayTitle(info.canvasInfo?.title, undefined, "Board"), subtitle: "Canvas" };
  }
  if (surface.kind === "outliner") {
    return {
      icon: "list-tree",
      title: resolveDisplayTitle(info.outlinerInfo?.title, undefined, "Note"),
      subtitle: "Outliner",
    };
  }
  if (surface.kind === "terminal") return describeTerminal(surface, info.terminalInfo);
  return { icon: "layout-grid", title: "Pick a surface", subtitle: "" };
}

export function isSurfaceLinkedToTask(task: TimelineTask, surface: PaneSurface): boolean {
  return taskHasSurface(task, surface);
}

export interface RouteFallbackDeps {
  readonly route: {
    readonly view: string;
    readonly environmentId?: string | null | undefined;
    readonly threadId?: string | null | undefined;
  };
  readonly localEnvironmentId?: string | null | undefined;
  readonly activeTab: BrowserTabSummary | null;
  readonly canvasBoardId: string | null;
  readonly outlinerThreadId: string | null;
}

function surfaceFromRoute(deps: RouteFallbackDeps): PaneSurface | null {
  const { route } = deps;
  if (route.view === "thread") {
    const env = route.environmentId ?? deps.localEnvironmentId ?? null;
    return route.threadId && env ? { kind: "agent", environmentId: env, threadId: route.threadId } : null;
  }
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

export function applyContextOpenTarget(
  prev: NavTargetState,
  target: ContextOpenTarget,
  nextSeq: () => number,
  ctrl: WorkspaceController,
): NavTargetState {
  const next = emptyNavTargets(prev);
  if (target.kind === "thread") {
    ctrl.openAgentThread(target.environmentId, target.threadId);
  } else if (target.kind === "draft") {
    next.draft = { entryId: target.entryId, title: target.title, text: target.text };
  } else if (target.kind === "issues") {
    next.issues = {
      ...(target.tab ? { tab: target.tab } : {}),
      ...(target.issueId ? { issueId: target.issueId } : {}),
    };
  } else if (target.kind === "outliner") {
    if (target.threadId) {
      next.outlinerThread = { id: target.threadId, seq: nextSeq() };
      ctrl.openOutlinerThread(target.threadId);
    } else {
      ctrl.openSurfaceIntent({ kind: "outliner" });
    }
  } else if (target.kind === "canvas") {
    if (target.boardId) ctrl.openCanvasBoard(target.boardId);
    else ctrl.openSurfaceIntent({ kind: "canvas" });
  } else if (target.kind === "browser") {
    if (target.url) ctrl.openNewBrowserTab(target.url);
    else ctrl.openActiveBrowser();
  } else if (target.kind === "extensions") {
    next.extensionsSeq = nextSeq();
  }
  return next;
}

// ── Host bridges (formerly context-bridges.ts) ───────────────────────────────

export function attachContextWindowListeners(opts: {
  readonly isMac: boolean;
  readonly isOverlayOpen: () => boolean;
  readonly onPaneCommand: (cmd: PaneCommand) => void;
  readonly onResize: () => void;
}): () => void {
  const onKeydown = (event: KeyboardEvent): void => {
    if (opts.isOverlayOpen()) return;
    const cmd = matchMultiplexKey(event, opts.isMac);
    if (!cmd) return;
    event.preventDefault();
    event.stopPropagation();
    opts.onPaneCommand(cmd);
  };
  window.addEventListener("resize", opts.onResize);
  window.addEventListener("keydown", onKeydown, true);
  return () => {
    window.removeEventListener("resize", opts.onResize);
    window.removeEventListener("keydown", onKeydown, true);
  };
}

function parseEntryMs(raw: string): number {
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function updatedAtMsOf(
  model: typeof outlinerStore.model,
  entry: { readonly createdAt: string; readonly members: Iterable<Id> },
): number {
  let updatedAtMs = parseEntryMs(entry.createdAt);
  for (const memberId of entry.members) {
    const member = model.entries.get(memberId);
    if (!member) continue;
    const ms = parseEntryMs(member.createdAt);
    if (ms > updatedAtMs) updatedAtMs = ms;
  }
  return updatedAtMs;
}

export function listVisibleOutlinerThreads(
  store: typeof outlinerStore,
  unlockedRoots?: readonly Id[],
): readonly OutlinerThreadOption[] {
  if (!store.ready) return [];
  const { model } = store;
  const hidden = model.privacy.scope(model);
  const unlocked = unlockedRoots?.length ? model.privacy.scopeOf(model, unlockedRoots) : null;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral read-only filter mask
  const activeMask = unlocked?.size ? new Set([...hidden].filter((id) => !unlocked.has(id))) : hidden;
  return model
    .threads()
    .filter((t) => !activeMask.has(t.id) && t.state !== "resolved" && isAddressable(model, t))
    .map((t) => ({ id: t.id, title: plainTitleOf(model, t, activeMask), updatedAtMs: updatedAtMsOf(model, t) }));
}

export function listHiddenOutlinerThreads(
  store: typeof outlinerStore,
  unlockedRoots?: readonly Id[],
): readonly OutlinerThreadOption[] {
  if (!store.ready) return [];
  const { model } = store;
  const hidden = model.privacy.scope(model);
  if (hidden.size === 0) return [];
  const unlocked = unlockedRoots?.length ? model.privacy.scopeOf(model, unlockedRoots) : null;
  return model
    .threads()
    .filter((t) => hidden.has(t.id) && !unlocked?.has(t.id) && t.state !== "resolved" && isAddressable(model, t))
    .map((t) => ({ id: t.id, title: plainTitleOf(model, t, UNMASKED), updatedAtMs: updatedAtMsOf(model, t) }));
}

export function mergePendingUpdate(
  prev: BuildInfo | null,
  pending: {
    readonly commit?: string;
    readonly sha: string;
    readonly subject?: string;
    readonly builtAt?: string;
  } | null,
): BuildInfo {
  return {
    runningSha: prev?.runningSha ?? null,
    stagedSha: pending ? (pending.commit ?? pending.sha) : null,
    ...(pending ? { subject: pending.subject, builtAt: pending.builtAt } : {}),
  };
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
    syncFrames: (specs) => sidebar.canvasFramesSync([...specs]),
    onFrameVideo: (cb) => sidebar.onCanvasFrameVideo(cb),
    onFrameStatus: (cb) => sidebar.onCanvasFrameStatus(cb),
    sendInput: (frameId, event) => sidebar.canvasFramesInput(frameId, event),
    reload: (frameId) => sidebar.canvasFramesReload(frameId),
    captureSnapshot: (frameId) => sidebar.canvasFramesSnapshot(frameId),
    inspectDesign: (frameId) => sidebar.canvasFramesInspect(frameId),
    disposeAll: () => sidebar.canvasFramesDispose(),
  };
}

export function createCanvasHostConfig(opts: {
  readonly canvasServer: string | null;
  readonly boardId?: string | undefined;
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

// ── MRU controller (Ctrl+Tab across tasks, Option+Tab within workspace) ──────

function stepWrap(index: number, delta: number, length: number): number {
  return length <= 0 ? 0 : (index + delta + length) % length;
}

function listMoveDelta(event: KeyboardEvent): -1 | 0 | 1 {
  const key = event.key.toLowerCase();
  if (event.key === "ArrowDown" || key === "j" || (event.ctrlKey && key === "n")) return 1;
  if (event.key === "ArrowUp" || key === "k" || (event.ctrlKey && key === "p")) return -1;
  return 0;
}

class TimelineMruController {
  taskOpen = $state(false);
  taskList = $state<readonly TimelineTask[]>([]);
  taskIndex = $state(0);

  workspaceOpen = $state(false);
  workspaceTask = $state<TimelineTask | null>(null);
  workspaceItems = $state<readonly WorkspaceItem[]>([]);
  workspaceIndex = $state(0);

  get open(): boolean {
    return this.taskOpen || this.workspaceOpen;
  }

  stepTasks(delta: -1 | 1, tasksMru: readonly TimelineTask[]): boolean {
    this.closeWorkspace();
    if (!this.taskOpen) {
      this.taskOpen = true;
      this.taskList = tasksMru;
      this.taskIndex = tasksMru.length > 1 ? stepWrap(0, delta, tasksMru.length) : 0;
      return true;
    }
    this.taskIndex = this.taskList.length > 0 ? stepWrap(this.taskIndex, delta, this.taskList.length) : 0;
    return true;
  }

  stepTaskIndex(delta: -1 | 1): void {
    if (!this.taskOpen || this.taskList.length === 0) return;
    this.taskIndex = stepWrap(this.taskIndex, delta, this.taskList.length);
  }

  handleControlTaskCycle(
    phase: CyclePhase,
    tasksMru: readonly TimelineTask[],
    onCommitTask: (task: TimelineTask) => void,
  ): void {
    if (phase.phase === "start") {
      this.closeWorkspace();
      this.taskOpen = true;
      this.taskList = tasksMru;
      this.taskIndex = tasksMru.length > 1 ? stepWrap(0, phase.delta, tasksMru.length) : 0;
      return;
    }
    if (phase.phase === "step") {
      if (!this.taskOpen) return;
      this.taskIndex = this.taskList.length > 0 ? stepWrap(this.taskIndex, phase.delta, this.taskList.length) : 0;
      return;
    }
    if (phase.phase === "commit") {
      this.commitTask(onCommitTask);
      return;
    }
    this.closeTasks();
  }

  commitTask(onCommit: (t: TimelineTask) => void, explicit?: TimelineTask): void {
    const chosen = explicit ?? this.taskList[this.taskIndex];
    this.closeTasks();
    if (chosen) onCommit(chosen);
  }

  closeTasks(): void {
    this.taskOpen = false;
    this.taskList = [];
    this.taskIndex = 0;
  }

  stepWorkspaceIndex(delta: -1 | 1): void {
    if (!this.workspaceOpen || this.workspaceItems.length === 0) return;
    this.workspaceIndex = stepWrap(this.workspaceIndex, delta, this.workspaceItems.length);
  }

  handleOptionWorkspaceCycle(
    phase: CyclePhase,
    task: TimelineTask | null,
    items: readonly WorkspaceItem[],
    onCommitItem: (item: WorkspaceItem, split?: boolean) => void,
  ): void {
    if (phase.phase === "start") {
      this.closeTasks();
      this.workspaceOpen = true;
      this.workspaceTask = task;
      this.workspaceItems = items;
      this.workspaceIndex = items.length > 1 ? stepWrap(0, phase.delta, items.length) : 0;
      return;
    }
    if (phase.phase === "step") {
      if (!this.workspaceOpen) return;
      this.workspaceIndex =
        this.workspaceItems.length > 0 ? stepWrap(this.workspaceIndex, phase.delta, this.workspaceItems.length) : 0;
      return;
    }
    if (phase.phase === "commit") {
      this.commitWorkspace(onCommitItem);
      return;
    }
    this.closeWorkspace();
  }

  commitWorkspace(
    onCommit: (item: WorkspaceItem, split?: boolean) => void,
    explicit?: WorkspaceItem,
    split = false,
  ): void {
    const chosen = explicit ?? this.workspaceItems[this.workspaceIndex];
    this.closeWorkspace();
    if (chosen) onCommit(chosen, split);
  }

  closeWorkspace(): void {
    this.workspaceOpen = false;
    this.workspaceTask = null;
    this.workspaceItems = [];
    this.workspaceIndex = 0;
  }

  handleKeyDown(
    event: KeyboardEvent,
    onCommitTask: (task: TimelineTask) => void,
    onCommitItem: (item: WorkspaceItem, split?: boolean) => void,
  ): boolean {
    if (!this.open) return false;
    if (event.key === "Escape" || (event.ctrlKey && event.key.toLowerCase() === "c")) {
      this.closeTasks();
      this.closeWorkspace();
      return true;
    }
    if (event.key === "Enter") {
      if (this.taskOpen) this.commitTask(onCommitTask);
      else this.commitWorkspace(onCommitItem, undefined, event.shiftKey);
      return true;
    }
    const delta = listMoveDelta(event);
    if (delta === 0) return false;
    if (this.taskOpen) this.taskIndex = stepWrap(this.taskIndex, delta, this.taskList.length);
    else this.workspaceIndex = stepWrap(this.workspaceIndex, delta, this.workspaceItems.length);
    return true;
  }

  handleKeyUp(event: KeyboardEvent, onCommitTask: (task: TimelineTask) => void): boolean {
    if (!this.taskOpen || event.key !== "Control") return false;
    this.commitTask(onCommitTask);
    return true;
  }
}

// ── Unified WorkspaceController ──────────────────────────────────────────────

export interface WorkspaceControllerDeps {
  readonly timeline: TimelineStore;
  readonly browserStore: BrowserStore;
  readonly slotRegistry: BrowserPaneSlotRegistry;
  readonly canvasPalette: CanvasPaletteBridge;
  readonly canvasBoardsStore: CanvasBoardsStore;
  readonly liveFramesBridge: LiveAppFrameBridge;
  readonly getLiveTabs: () => readonly BrowserTabSummary[];
  readonly getAgentThreads: () => readonly AgentThreadSummary[];
  readonly getTaskAgentRollups: () => ReadonlyMap<string, AgentStatusRollup>;
  readonly getAgentSections: () => readonly AgentSidebarMachineSummary[];
  readonly getCanvasBoards: () => readonly CanvasBoardOption[];
  readonly getOutlinerThreads: () => readonly OutlinerThreadOption[];
  readonly getHiddenOutlinerThreads: () => readonly OutlinerThreadOption[];
  readonly getTerminals: () => readonly AgentTerminalSummary[];
  readonly getFocusedSurfaceKey: () => string | null;
  readonly getVisibleSurfaceKeys: () => ReadonlySet<string>;
  readonly getExtensionsRouteActive: () => boolean;
  readonly getSidebarFocusSeq: () => number;
  readonly getPrimaryCanvasPaneId: () => string | null;
  readonly getPrimaryOutlinerPaneId: () => string | null;
  readonly getStoreReady: () => boolean;
  readonly getCanvasServer: () => string | null;
  readonly getDefaultOutlinerThreadId: () => string | null;
  readonly getDefaultCanvasBoardId: () => string | null;
  readonly ensureStage: () => void;
  readonly onSelectCanvasBoard: (boardId: string) => void;
  readonly onOpenExtensions: () => void;
  readonly onOpenMachineSettings: (environmentId: string) => void;
  readonly onDismissAgentNotification: (key: string) => void;
  readonly onFocusSidebar: () => void;
  readonly onFocusAgentPane: (paneEl: HTMLElement | null) => void;
  readonly onOutlinerSecretChange: (secret: boolean) => void;
  readonly onToggleTaskBrowserSession: (taskId: string) => void;
  readonly onClearTaskBrowserData: (taskId: string) => Promise<boolean>;
}

const PANE_COMMANDS: Readonly<Record<PaneCommand, (t: TimelineStore, focusSidebar: () => void) => void>> = {
  "pane-split-right": (t) => t.splitFocused("row", { kind: "picker" }),
  "pane-split-down": (t) => t.splitFocused("col", { kind: "picker" }),
  "pane-close": (t) => {
    t.closeFocusedPane();
  },
  "pane-toggle-zoom": (t) => t.togglePaneZoom(),
  "pane-focus-left": (t, focusSidebar) => {
    if (!t.focusDirection("left")) focusSidebar();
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
  "focus-sidebar": (_t, focusSidebar) => focusSidebar(),
};

export class WorkspaceController {
  readonly timeline: TimelineStore;
  readonly browserStore: BrowserStore;
  readonly slotRegistry: BrowserPaneSlotRegistry;
  readonly canvasPalette: CanvasPaletteBridge;
  readonly canvasBoardsStore: CanvasBoardsStore;
  readonly paneFocus = new PaneFocusRegistry();
  readonly mru = new TimelineMruController();
  readonly palette: TimelinePaletteBridge;
  private readonly deps: WorkspaceControllerDeps;
  private focusReqSeq = 0;

  constructor(deps: WorkspaceControllerDeps) {
    this.deps = deps;
    this.timeline = deps.timeline;
    this.browserStore = deps.browserStore;
    this.slotRegistry = deps.slotRegistry;
    this.canvasPalette = deps.canvasPalette;
    this.canvasBoardsStore = deps.canvasBoardsStore;
    this.palette = createTimelinePaletteBridge({
      timeline: this.timeline,
      getOutlinerThreads: deps.getOutlinerThreads,
      getHiddenOutlinerThreads: deps.getHiddenOutlinerThreads,
      onCreateTask: (name) => this.createTaskAndOpen(name),
      onSwitchTask: (taskId) => this.switchTaskAndRestore(taskId),
      onPromoteOutlinerTask: (thread) => this.promoteOutlinerTask(thread),
      onOpenOutlinerNote: (threadId, split) => this.openOutlinerThread(threadId, split),
      onOpenRawTab: (url) => this.openNewBrowserTab(url),
      onOpenUnassignedTab: (url) => this.openUnassignedBrowserTab(url),
      onToggleTaskBrowserSession: deps.onToggleTaskBrowserSession,
      onClearTaskBrowserData: deps.onClearTaskBrowserData,
    });
  }

  // ── Reactive views ─────────────────────────────────────────────────────────

  get liveTabs(): readonly BrowserTabSummary[] {
    return this.deps.getLiveTabs();
  }
  get agentThreads(): readonly AgentThreadSummary[] {
    return this.deps.getAgentThreads();
  }
  get taskAgentRollups(): ReadonlyMap<string, AgentStatusRollup> {
    return this.deps.getTaskAgentRollups();
  }
  get agentSections(): readonly AgentSidebarMachineSummary[] {
    return this.deps.getAgentSections();
  }
  get canvasBoards(): readonly CanvasBoardOption[] {
    return this.deps.getCanvasBoards();
  }
  get outlinerThreads(): readonly OutlinerThreadOption[] {
    return this.deps.getOutlinerThreads();
  }
  get hiddenOutlinerThreads(): readonly OutlinerThreadOption[] {
    return this.deps.getHiddenOutlinerThreads();
  }
  get terminals(): readonly AgentTerminalSummary[] {
    return this.deps.getTerminals();
  }
  get focusedSurfaceKey(): string | null {
    return this.deps.getFocusedSurfaceKey();
  }
  get visibleSurfaceKeys(): ReadonlySet<string> {
    return this.deps.getVisibleSurfaceKeys();
  }
  get extensionsRouteActive(): boolean {
    return this.deps.getExtensionsRouteActive();
  }
  get sidebarFocusSeq(): number {
    return this.deps.getSidebarFocusSeq();
  }
  get primaryCanvasPaneId(): string | null {
    return this.deps.getPrimaryCanvasPaneId();
  }
  get primaryOutlinerPaneId(): string | null {
    return this.deps.getPrimaryOutlinerPaneId();
  }
  get storeReady(): boolean {
    return this.deps.getStoreReady();
  }
  get overlayOpen(): boolean {
    return this.mru.open;
  }

  get liveTitlesByKey(): ReadonlyMap<string, string> {
    return buildLiveTitleMap({
      agentThreads: this.agentThreads,
      outlinerThreads: this.outlinerThreads,
      canvasBoards: this.canvasBoards,
      terminals: this.terminals,
    });
  }

  canvasHostConfig(boardId?: string): CanvasHostConfig {
    return createCanvasHostConfig({
      canvasServer: this.deps.getCanvasServer(),
      boardId,
      liveFrames: this.deps.liveFramesBridge,
      paletteHost: this.canvasPalette.host,
    });
  }

  // ── Surface resolution & linking ───────────────────────────────────────────

  get surfaceLookup(): SurfaceLookupContext {
    return {
      liveTabs: this.liveTabs,
      agentThreads: this.agentThreads,
      canvasBoards: this.canvasBoards,
      outlinerThreads: this.outlinerThreads,
      terminals: this.terminals,
    };
  }

  private surfaceHost(): SurfaceAdapterHost {
    return {
      lookup: this.surfaceLookup,
      activeTaskId: this.timeline.state.activeTaskId,
      countTasksForSurface: (surface) => this.timeline.tasksForSurface(surface).length,
      openBrowserTab: this.openBrowserTab,
      openAgentThread: this.openAgentThread,
      openCanvasBoard: this.openCanvasBoard,
      openOutlinerThread: this.openOutlinerThread,
      openTerminal: this.openTerminal,
      openSurfacesAsSplit: this.openSurfacesAsSplit,
      removeTaskItemsBatch: (targets, mode) => this.timeline.removeTaskItemsBatch(targets, mode),
      closeBrowserTab: this.closeTab,
      archiveAgent: this.archiveAgent,
      unarchiveAgent: this.unarchiveAgent,
      closeTerminal: (ref) => {
        void closeTerminalSession(ref.environmentId, {
          threadId: ref.threadId,
          terminalId: ref.terminalId,
        }).catch(() => undefined);
      },
      renameSurface: this.renameSurface,
      pruneSlots: this.pruneSlots,
    };
  }

  resolveSurfaceTitle(surface: PaneSurface): string {
    if (surface.kind === "picker") return "";
    return describeConcreteSurface(surface, this.surfaceLookup).title;
  }

  surfaceToLinkRef(surface: ConcretePaneSurface): TaskLinkRef {
    return concreteSurfaceToLinkRef(surface, this.surfaceLookup);
  }

  openSurfacesAsSplit = (surfaces: readonly ConcretePaneSurface[], workspaceId?: string | null): void => {
    if (surfaces.length === 0) return;
    this.deps.ensureStage();
    if (workspaceId !== undefined && workspaceId !== this.timeline.state.activeTaskId) {
      if (workspaceId) this.timeline.switchTask(workspaceId);
      else this.timeline.pauseTask();
    }
    const activeTaskId = this.timeline.state.activeTaskId;
    const ctx = this.surfaceLookup;
    for (const surface of surfaces) {
      if (activeTaskId) this.timeline.linkSurface(activeTaskId, concreteSurfaceToLinkRef(surface, ctx));
      if (surface.kind === "agent")
        this.deps.onDismissAgentNotification(`${surface.environmentId}/${surface.threadId}`);
      else if (surface.kind === "canvas") {
        this.deps.onSelectCanvasBoard(surface.boardId);
        this.canvasPalette.selectBoard(surface.boardId);
      } else if (surface.kind === "outliner") {
        void outlinerStore.init().catch(() => undefined);
      }
    }
    this.timeline.openSurfacesInSplit(surfaces);
    this.pruneSlots();
    const focused = this.timeline.focusedPane?.surface;
    if (focused?.kind === "browser") this.browserStore.selectTab(focused.tabUid);
    this.focusActivePane({ defer: true });
  };

  openSurfaces = (surfaces: readonly ConcretePaneSurface[], opts: SurfaceOpenOptions = {}): void => {
    openSurfacesBatch(surfaces, opts, this.surfaceHost());
  };

  closeSurfaces = (targets: readonly SurfaceCloseTarget[], mode: "soft" | "hard"): void => {
    closeSurfacesBatch(targets, mode, this.surfaceHost());
  };

  moveSurfacesBatchAndSync = (reqs: readonly MoveSurfaceRequest[]): void => {
    this.timeline.moveSurfacesBatch(reqs);
    this.pruneSlots();
  };

  linkSurfaceToActiveTask(surface: PaneSurface, title: string): void {
    const taskId = this.timeline.state.activeTaskId;
    if (!taskId || surface.kind === "picker") return;
    if (surface.kind === "browser") this.timeline.linkSurface(taskId, surface);
    else this.timeline.linkSurface(taskId, { ...surface, title });
  }

  pruneSlots = (): void => {
    pruneSlotsForLayout(this.timeline, this.slotRegistry);
  };

  private switchWorkspaceForSurface(surface: PaneSurface, split: boolean, workspaceId?: string | null): void {
    if (split) return;
    const decision = resolveTargetWorkspaceForSurface(this.timeline.state, surface, workspaceId);
    if (decision.kind !== "switch") return;
    if (decision.taskId) this.timeline.switchTask(decision.taskId);
    else this.timeline.pauseTask();
    this.pruneSlots();
  }

  private openNonBrowser(surface: PaneSurface, split: boolean, workspaceId?: string | null): void {
    this.deps.ensureStage();
    this.switchWorkspaceForSurface(surface, split, workspaceId);
    this.linkSurfaceToActiveTask(surface, this.resolveSurfaceTitle(surface));
    this.timeline.openSurface(surface, split ? "split-right" : "focus-or-replace");
    this.pruneSlots();
    this.focusActivePane({ defer: true });
  }

  // ── Opening & navigating surfaces ──────────────────────────────────────────

  openBrowserTab = (uid: string, split = false, workspaceId?: string | null): void => {
    this.deps.ensureStage();
    const surf: PaneSurface = { kind: "browser", tabUid: uid };
    this.switchWorkspaceForSurface(surf, split, workspaceId);
    this.linkSurfaceToActiveTask(surf, this.resolveSurfaceTitle(surf));
    this.timeline.openSurface(surf, split ? "split-right" : "focus-or-replace");
    this.browserStore.selectTab(uid);
    this.focusActivePane({ defer: true });
  };

  openActiveBrowser = (): void => {
    const liveUids = this.browserStore.snapshot.tabs.map((t) => t.uid);
    const uid = preferredBrowserTabForActiveWorkspace(
      this.timeline.state,
      liveUids,
      this.browserStore.snapshot.activeTabUid,
    );
    if (uid) this.openBrowserTab(uid, false);
    else this.openNewBrowserTab();
  };

  openNewBrowserTab = (url?: string, targetPaneId?: string, split = false): void => {
    this.deps.ensureStage();
    const targetTask = this.timeline.activeTask;
    const targetTaskId = targetTask?.id ?? null;
    const partition = partitionForTask(targetTask);
    void this.browserStore.openTab(url, partition).then((newUid) => {
      if (newUid === null) return;
      const surf: PaneSurface = { kind: "browser", tabUid: newUid };
      if (targetTaskId) this.timeline.linkSurface(targetTaskId, surf);
      if (this.timeline.state.activeTaskId !== targetTaskId) return;
      if (split) this.timeline.openSurface(surf, "split-right");
      else if (targetPaneId) this.timeline.replacePaneSurface(targetPaneId, surf);
      else this.timeline.openSurface(surf);
    });
  };

  openUnassignedBrowserTab = (url?: string): void => {
    this.timeline.expectNextTabUnassigned();
    void this.browserStore.openTab(url).then((newUid) => {
      if (newUid === null || this.timeline.state.activeTaskId !== null) return;
      this.deps.ensureStage();
      this.timeline.openSurface({ kind: "browser", tabUid: newUid });
    });
  };

  reopenBrowserTab = (): void => {
    void this.reopenBrowserTabAsync();
  };

  private async reopenBrowserTabAsync(): Promise<void> {
    this.deps.ensureStage();
    const reopened = await this.browserStore.reopenTab();
    if (reopened !== null) return;
    const task = this.timeline.activeTask;
    const snap = task?.closedTabs[0];
    if (task && snap) this.reopenClosedTabForTask(task.id, snap, false);
  }

  reopenClosedTabForTask = (taskId: string, snap: TaskTabSnapshot, split = false): void => {
    if (!split && this.timeline.state.activeTaskId !== taskId) {
      this.timeline.switchTask(taskId);
      this.pruneSlots();
    }
    const targetId = split ? this.timeline.state.activeTaskId : taskId;
    if (targetId) this.timeline.expectOpenUrlForTask(targetId, snap.url);
    this.openNewBrowserTab(snap.url, undefined, split);
  };

  closeTab = (uid: string): void => {
    this.browserStore.closeTab(uid);
  };

  openOutlinerThread = (threadId: string, split = false, workspaceId?: string | null): void => {
    void outlinerStore.init().catch(() => undefined);
    this.openNonBrowser({ kind: "outliner", threadId }, split, workspaceId);
  };

  openCanvasBoard = (boardId: string, split = false, workspaceId?: string | null): void => {
    this.deps.onSelectCanvasBoard(boardId);
    this.canvasPalette.selectBoard(boardId);
    this.openNonBrowser({ kind: "canvas", boardId }, split, workspaceId);
  };

  openAgentThread = (environmentId: string, threadId: string, split = false, workspaceId?: string | null): void => {
    this.deps.onDismissAgentNotification(`${environmentId}/${threadId}`);
    this.openNonBrowser({ kind: "agent", environmentId, threadId }, split, workspaceId);
  };

  openTerminal = (
    ref: {
      readonly environmentId: string;
      readonly threadId: string;
      readonly terminalId: string;
      readonly cwd?: string;
    },
    split = false,
    workspaceId?: string | null,
  ): void => {
    this.openNonBrowser({ kind: "terminal", ...ref }, split, workspaceId);
  };

  openSurfaceIntent = (intent: AgentSurfaceIntent): void => {
    if (intent.kind === "thread") return this.openAgentThread(intent.environmentId, intent.threadId);
    if (intent.kind === "outliner") {
      const tid = this.deps.getDefaultOutlinerThreadId();
      if (tid) this.openOutlinerThread(tid);
      else this.deps.ensureStage();
      return;
    }
    const bid = this.deps.getDefaultCanvasBoardId();
    if (bid) this.openCanvasBoard(bid);
    else this.deps.ensureStage();
  };

  splitWithSurface = (surface: PaneSurface): void => {
    this.deps.ensureStage();
    if (!this.timeline.activeLayout) this.timeline.openSurface({ kind: "picker" });
    this.linkSurfaceToActiveTask(surface, this.resolveSurfaceTitle(surface));
    this.timeline.openSurface(surface, "split-right");
    if (surface.kind === "browser") this.browserStore.selectTab(surface.tabUid);
    else this.pruneSlots();
  };

  pickSurfaceForPane = (paneId: string, surface: PaneSurface, title: string, split = false): void => {
    this.linkSurfaceToActiveTask(surface, title);
    if (split) this.timeline.openSurface(surface, "split-right");
    else this.timeline.replacePaneSurface(paneId, surface);
    this.pruneSlots();
    if (surface.kind === "browser") this.browserStore.selectTab(surface.tabUid);
    else if (surface.kind === "canvas") {
      this.deps.onSelectCanvasBoard(surface.boardId);
      this.canvasPalette.selectBoard(surface.boardId);
    }
    this.focusActivePane({ defer: true });
  };

  // ── Pane commands, focus & splits ──────────────────────────────────────────

  cancelPendingFocus = (): void => {
    this.focusReqSeq += 1;
    this.paneFocus.cancelPending();
  };

  private focusSidebar = (): void => {
    this.cancelPendingFocus();
    this.deps.onFocusSidebar();
  };

  focusActivePane = (opts?: { readonly defer?: boolean }): void => {
    const paneId = this.timeline.focusedPane?.id ?? null;
    const seq = ++this.focusReqSeq;
    if (!paneId) {
      this.paneFocus.cancelPending();
      return;
    }
    if (!opts?.defer) {
      this.paneFocus.focus(paneId);
      return;
    }
    void tick().then(() => {
      if (seq !== this.focusReqSeq) return;
      if (this.timeline.focusedPane?.id === paneId) {
        this.paneFocus.focus(paneId);
      }
    });
  };

  private runStageAction(fn: () => void): void {
    this.deps.ensureStage();
    if (!this.timeline.activeLayout) this.timeline.openSurface({ kind: "picker" });
    fn();
    this.pruneSlots();
  }

  runPaneCommand = (cmd: PaneCommand): void => {
    if (cmd === "focus-sidebar") {
      this.focusSidebar();
      return;
    }
    this.runStageAction(() => {
      if (cmd === "pane-focus-left" && !this.timeline.focusDirection("left")) {
        this.focusSidebar();
        return;
      }
      const prevPaneId = this.timeline.focusedPane?.id ?? null;
      PANE_COMMANDS[cmd](this.timeline, this.focusSidebar);
      const nextPane = this.timeline.focusedPane;
      if (!nextPane) return;
      if (nextPane.surface.kind === "browser") this.browserStore.selectTab(nextPane.surface.tabUid);
      const needsMount =
        cmd === "pane-split-right" ||
        cmd === "pane-split-down" ||
        cmd === "pane-toggle-zoom" ||
        (cmd === "pane-close" && !this.paneFocus.has(nextPane.id));
      if (needsMount || nextPane.id !== prevPaneId) {
        this.focusActivePane({ defer: needsMount });
      }
    });
  };

  toggleOutlinerSplit = (fallbackId: string | null): void => {
    this.runStageAction(() => {
      const current = this.timeline.activeLayout;
      const existing = current ? findPaneByKind(current.root, "outliner") : null;
      if (existing && this.timeline.closePaneById(existing.id)) {
        this.focusActivePane();
        return;
      }
      const threadId = this.timeline.preferredOutlinerThreadId(fallbackId);
      if (threadId) this.openOutlinerThread(threadId, Boolean(current));
      else {
        this.timeline.splitFocused("row", { kind: "picker" });
        this.focusActivePane({ defer: true });
      }
    });
  };

  syncBrowserTabForSurface = (surface: PaneSurface): void => {
    this.deps.ensureStage();
    this.pruneSlots();
    if (surface.kind === "browser") this.browserStore.selectTab(surface.tabUid);
    this.focusActivePane({ defer: true });
  };

  // ── Creating & mutating surfaces ───────────────────────────────────────────

  private placeInPane(paneId: string, targetTaskId: string | null, surface: PaneSurface, title: string): void {
    if (targetTaskId && surface.kind !== "picker") {
      this.timeline.linkSurface(targetTaskId, surface.kind === "browser" ? surface : { ...surface, title });
    }
    if (this.timeline.state.activeTaskId === targetTaskId) this.timeline.replacePaneSurface(paneId, surface);
  }

  createOutlinerForTask = async (taskId: string, name: string): Promise<void> => {
    await outlinerStore.init();
    const id = await createOutlinerThread(name);
    this.timeline.linkSurface(taskId, { kind: "outliner", threadId: id, title: name });
    this.openOutlinerThread(id, true);
  };

  createOutlinerForPane = async (paneId: string, name: string): Promise<void> => {
    const targetTaskId = this.timeline.state.activeTaskId;
    await outlinerStore.init();
    const id = await createOutlinerThread(name);
    this.placeInPane(paneId, targetTaskId, { kind: "outliner", threadId: id }, name);
  };

  createCanvasForTask = async (taskId: string, title: string): Promise<void> => {
    const created = await this.canvasBoardsStore.createBoard(title);
    if (!created) return;
    this.timeline.linkSurface(taskId, { kind: "canvas", boardId: created.id, title: created.title });
    this.openCanvasBoard(created.id, true);
  };

  createCanvasForPane = async (paneId: string, title: string): Promise<void> => {
    const targetTaskId = this.timeline.state.activeTaskId;
    const created = await this.canvasBoardsStore.createBoard(title);
    if (created) this.placeInPane(paneId, targetTaskId, { kind: "canvas", boardId: created.id }, created.title);
  };

  createNewTerminal = async (opts?: {
    readonly target?: TerminalLaunchTarget;
    readonly environmentId?: string;
    readonly split?: boolean;
  }): Promise<void> => {
    const task = this.timeline.activeTask;
    const opened = await createWorkspaceTerminal({
      task,
      layout: this.timeline.activeLayout,
      target: opts?.target,
      environmentId: opts?.environmentId,
      agentThreads: this.agentThreads,
      terminals: this.terminals,
    });
    if (!opened) return;
    this.openTerminal(
      {
        environmentId: opened.environmentId,
        threadId: opened.threadId,
        terminalId: opened.terminalId,
        cwd: opened.cwd,
      },
      opts?.split ?? false,
      task?.id ?? null,
    );
  };

  createTerminalForTask = async (taskId: string, target?: TerminalLaunchTarget): Promise<void> => {
    const task = this.timeline.state.tasks.find((t) => t.id === taskId) ?? null;
    const opened = await createWorkspaceTerminal({
      task,
      layout: task?.layout,
      target,
      agentThreads: this.agentThreads,
      terminals: this.terminals,
    });
    if (!opened) return;
    this.timeline.linkSurface(taskId, { kind: "terminal", ...opened });
    this.openTerminal(
      {
        environmentId: opened.environmentId,
        threadId: opened.threadId,
        terminalId: opened.terminalId,
        cwd: opened.cwd,
      },
      true,
      taskId,
    );
  };

  createTerminalForPane = async (paneId: string, target?: TerminalLaunchTarget): Promise<void> => {
    const targetTaskId = this.timeline.state.activeTaskId;
    const opened = await createWorkspaceTerminal({
      task: this.timeline.activeTask,
      layout: this.timeline.activeLayout,
      paneId,
      target,
      agentThreads: this.agentThreads,
      terminals: this.terminals,
    });
    if (!opened) return;
    this.placeInPane(
      paneId,
      targetTaskId,
      {
        kind: "terminal",
        environmentId: opened.environmentId,
        threadId: opened.threadId,
        terminalId: opened.terminalId,
        cwd: opened.cwd,
      },
      opened.title,
    );
  };

  renameSurface = async (surface: PaneSurface, title: string): Promise<void> => {
    const trimmed = title.trim();
    if (surface.kind === "terminal") {
      this.timeline.updateSurfaceTitle(surface, trimmed);
      return;
    }
    if (!trimmed) return;
    if (surface.kind === "agent") {
      this.timeline.updateSurfaceTitle(surface, trimmed);
      await renameAgentThread(surface.environmentId, surface.threadId, trimmed).catch(() => undefined);
    } else if (surface.kind === "outliner") {
      await outlinerStore.init();
      const entry = outlinerStore.model.get(surface.threadId);
      if (entry && (await renameThreadEntry(entry, trimmed))) {
        this.timeline.updateSurfaceTitle(surface, trimmed);
      }
    } else if (surface.kind === "canvas") {
      this.timeline.updateSurfaceTitle(surface, trimmed);
      await this.canvasBoardsStore.renameBoard(surface.boardId, trimmed);
    }
  };

  archiveAgent = (environmentId: string, threadId: string): void => {
    void archiveAgentThread(environmentId, threadId).catch(() => undefined);
  };

  handleArchivedAgentPane = (paneId: string, environmentId: string, threadId: string, title: string): void => {
    const activeTask = this.timeline.activeTask;
    if (activeTask) {
      this.timeline.removeTaskItemHard(activeTask.id, { kind: "agent", environmentId, threadId, title }, true);
    }
    const stillOpen = this.timeline.activeLayout ? findPaneById(this.timeline.activeLayout.root, paneId) : null;
    if (
      stillOpen?.surface.kind === "agent" &&
      stillOpen.surface.environmentId === environmentId &&
      stillOpen.surface.threadId === threadId
    ) {
      if (!this.timeline.closePaneById(paneId)) {
        this.timeline.replacePaneSurface(paneId, { kind: "picker" });
      }
    }
    this.pruneSlots();
  };

  unarchiveAgent = (environmentId: string, threadId: string): void => {
    void unarchiveAgentThread(environmentId, threadId).catch(() => undefined);
  };

  closeTerminal = (terminal: AgentTerminalSummary): void => {
    void closeTerminalSession(terminal.environmentId, {
      threadId: terminal.threadId,
      terminalId: terminal.terminalId,
    }).catch(() => undefined);
  };

  // ── Tasks, restoration & MRU ───────────────────────────────────────────────

  private buildLookup(): WorkspaceLookup {
    /* eslint-disable svelte/prefer-svelte-reactivity -- ephemeral snapshot maps for one-shot lookup */
    return {
      liveTabsByUid: new Map(this.liveTabs.map((t) => [t.uid, t])),
      agentsByKey: new Map(this.agentThreads.map((a) => [agentLinkKey(a.environmentId, a.threadId), a])),
      outlinerById: new Map(this.outlinerThreads.map((o) => [o.id, o])),
      canvasById: new Map(this.canvasBoards.map((c) => [c.id, c])),
      terminalsByKey: new Map(
        this.terminals.map((t) => [terminalLinkKey(t.environmentId, t.threadId, t.terminalId), t]),
      ),
    };
    /* eslint-enable svelte/prefer-svelte-reactivity */
  }

  selectWorkspaceItem = (item: WorkspaceItem, split = false): void => {
    if (item.kind === "tab") this.openBrowserTab(item.uid, split);
    else if (item.kind === "closed-tab") {
      this.timeline.expectOpenUrlForTask(item.taskId, item.url);
      this.openNewBrowserTab(item.url);
    } else if (item.kind === "agent") this.openAgentThread(item.environmentId, item.threadId, split);
    else if (item.kind === "canvas") this.openCanvasBoard(item.boardId, split);
    else if (item.kind === "terminal") {
      this.openTerminal(
        {
          environmentId: item.environmentId,
          threadId: item.threadId,
          terminalId: item.terminalId,
          ...(item.cwd ? { cwd: item.cwd } : {}),
        },
        split,
      );
    } else this.openOutlinerThread(item.threadId, split);
  };

  private restoreUnassignedWorkspace(): void {
    this.deps.ensureStage();
    const layout = this.timeline.state.unassignedLayout;
    if (layout) {
      const focused = findPaneById(layout.root, layout.focusedPaneId);
      if (focused) this.syncBrowserTabForSurface(focused.surface);
      else this.pruneSlots();
      return;
    }
    const firstUnassigned = this.timeline.unassignedTabs(this.liveTabs)[0];
    this.timeline.ensureActiveLayout(
      firstUnassigned ? { kind: "browser", tabUid: firstUnassigned.uid } : { kind: "picker" },
    );
    const focused = this.timeline.focusedPane;
    if (focused) this.syncBrowserTabForSurface(focused.surface);
    else this.pruneSlots();
  }

  createTaskAndOpen = (name: string): TimelineTask | null => {
    const created = this.timeline.createTask(name);
    if (!created) return null;
    this.deps.ensureStage();
    this.pruneSlots();
    return created;
  };

  switchTaskAndRestore = (taskId: string): void => {
    this.timeline.switchTask(taskId);
    this.deps.ensureStage();
    this.pruneSlots();
    const task = this.timeline.state.tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (task.layout && !isBarePickerLayout(task.layout)) {
      const focused = findPaneById(task.layout.root, task.layout.focusedPaneId);
      if (focused) this.syncBrowserTabForSurface(focused.surface);
      return;
    }
    const target = restoreTargetForTask(task, this.buildLookup());
    if (target) this.selectWorkspaceItem(target);
    else {
      this.timeline.ensureActiveLayout({ kind: "picker" });
      this.pruneSlots();
    }
  };

  pauseTaskAndRestore = (): void => {
    this.timeline.pauseTask();
    this.restoreUnassignedWorkspace();
  };

  deleteTaskAndSync = (taskId: string): void => {
    const wasActive = this.timeline.state.activeTaskId;
    this.timeline.deleteTask(taskId);
    if (wasActive !== this.timeline.state.activeTaskId) this.restoreUnassignedWorkspace();
    else this.pruneSlots();
  };

  promoteOutlinerTask = (thread: OutlinerThreadOption): void => {
    const task = this.timeline.promoteOutlinerThread({ threadId: thread.id, title: thread.title }, true);
    this.deps.ensureStage();
    this.pruneSlots();
    if (task.layout) {
      const focused = findPaneById(task.layout.root, task.layout.focusedPaneId);
      if (focused) this.syncBrowserTabForSurface(focused.surface);
      return;
    }
    this.openOutlinerThread(thread.id);
  };

  moveSurfaceAndSync = (req: MoveSurfaceRequest): void => {
    this.timeline.moveSurfaceBetweenTasks(req);
    this.pruneSlots();
  };

  placeTaskItemAndSync = (req: PlaceTaskItemRequest): void => {
    this.timeline.placeTaskItem(req);
    this.pruneSlots();
  };

  dropSurfaceOnStagePane = (req: StageDropRequest): boolean => {
    if (!this.timeline.dropSurfaceOnStagePane(req)) return false;
    if (req.item.kind === "browser") this.browserStore.selectTab(req.item.tabUid);
    this.pruneSlots();
    return true;
  };

  unsplitGroupAndSync = (taskId: string, memberKey: string): void => {
    this.timeline.unsplitGroup(taskId, memberKey);
    this.pruneSlots();
  };

  focusSplitGroupAndSync = (taskId: string, groupKey: string): void => {
    if (this.timeline.state.activeTaskId !== taskId) this.timeline.switchTask(taskId);
    this.timeline.focusSplitGroup(taskId, groupKey);
    this.deps.ensureStage();
    this.pruneSlots();
    const focused = this.timeline.focusedPane;
    if (focused) this.syncBrowserTabForSurface(focused.surface);
  };

  restoreClosedLinkAndSync = (taskId: string, item: TaskClosedLink, split = false): void => {
    if (!split && this.timeline.state.activeTaskId !== taskId) {
      this.timeline.switchTask(taskId);
      this.pruneSlots();
    }
    const targetId = split ? (this.timeline.state.activeTaskId ?? taskId) : taskId;
    this.timeline.restoreClosedLink(targetId, item);
    if (item.kind === "agent") this.openAgentThread(item.environmentId, item.threadId, split);
    else if (item.kind === "canvas") this.openCanvasBoard(item.boardId, split);
    else this.openOutlinerThread(item.threadId, split);
  };

  stepTasks = (delta: -1 | 1): boolean => this.mru.stepTasks(delta, this.timeline.tasksMru);

  handleControlCycle = (phase: CyclePhase, onCommitTask?: (task: TimelineTask) => void): void => {
    this.mru.handleControlTaskCycle(
      phase,
      this.timeline.tasksMru,
      onCommitTask ?? ((t) => this.switchTaskAndRestore(t.id)),
    );
  };

  handleOptionCycle = (phase: CyclePhase, onCommitItem?: (item: WorkspaceItem, split?: boolean) => void): void => {
    const active = this.timeline.activeTask;
    const currentKey = this.focusedSurfaceKey;
    const items = active
      ? orderWorkspaceItems(active, this.buildLookup(), currentKey)
      : orderUnassignedWorkspaceItems(this.timeline.state, this.liveTabs, this.agentThreads, currentKey);
    this.mru.handleOptionWorkspaceCycle(phase, active, items, onCommitItem ?? this.selectWorkspaceItem);
  };

  // ── Shell delegations ──────────────────────────────────────────────────────

  openExtensions = (): void => this.deps.onOpenExtensions();
  openMachineSettings = (envId: string): void => this.deps.onOpenMachineSettings(envId);
  focusAgentPane = (paneEl: HTMLElement | null): void => this.deps.onFocusAgentPane(paneEl);
  returnFocusToStage = (): void => this.focusActivePane();
  setOutlinerSecret = (secret: boolean): void => this.deps.onOutlinerSecretChange(secret);
  toggleTaskBrowserSession = (taskId: string): void => this.deps.onToggleTaskBrowserSession(taskId);
  clearTaskBrowserData = (taskId: string): Promise<boolean> => this.deps.onClearTaskBrowserData(taskId);
}
