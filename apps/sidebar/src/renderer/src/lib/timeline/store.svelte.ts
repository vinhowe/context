import type { AgentThreadSummary } from "@context/agents";
import {
  closePane,
  cycleFocus,
  findPaneById,
  findPaneByKind,
  focusNeighbor,
  focusPane,
  listLeaves,
  openSurfaceInLayout,
  paneSurfaceKey,
  pruneDeadBrowserTabs,
  replaceClosedBrowserTab,
  setPaneSurface,
  setSplitRatio,
  singlePaneLayout,
  splitPane,
  syncBrowserTabInLayout,
  toggleZoom,
} from "./layout";
import {
  buildSessionFeed,
  createTask,
  deleteSession,
  deleteTask,
  EMPTY_TIMELINE,
  findTaskByOutlinerThread,
  linkAgentThread,
  linkCanvasBoard,
  linkOutlinerThread,
  linkTab,
  moveSurfaceBetweenTasks,
  parseTimelineState,
  pauseTask,
  promoteOutlinerToTask,
  reconcileLiveTabs,
  recordTaskItemFocus,
  removeClosedTab,
  renameTask,
  setTaskLayout,
  setUnassignedLayout,
  switchTask,
  tasksForAgent,
  tasksForCanvas,
  tasksForOutliner,
  tasksForTab,
  toggleAgentThread,
  toggleCanvasBoard,
  toggleOutlinerThread,
  toggleTabTask,
  unassignedTabs,
  unlinkTab,
} from "./model";
import { buildSampleDay } from "./seed";
import { orderTasksMru } from "./workspace";
import type {
  LeafPaneNode,
  LiveTabRef,
  MoveSurfaceRequest,
  OutlinerThreadOption,
  PaneAxis,
  PaneDirection,
  PaneSurface,
  SessionFeedEntry,
  TaskAgentLink,
  TaskCanvasLink,
  TaskOutlinerLink,
  TaskTabSnapshot,
  TimelineState,
  TimelineTask,
  WorkspaceLayout,
} from "./types";

const STATE_STORAGE_KEY = "context-task-timeline:v1";
const UI_STORAGE_KEY = "context-task-timeline:ui";

export type ContextSidebarMode = "timeline" | "all";

interface UiPrefs {
  readonly sidebarMode: ContextSidebarMode;
}

const DEFAULT_UI_PREFS: UiPrefs = { sidebarMode: "timeline" };

function loadState(): TimelineState {
  try {
    const raw = localStorage.getItem(STATE_STORAGE_KEY);
    return raw ? parseTimelineState(JSON.parse(raw) as unknown) : EMPTY_TIMELINE;
  } catch {
    return EMPTY_TIMELINE;
  }
}

function saveState(state: TimelineState): void {
  try {
    localStorage.setItem(STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

function loadUiPrefs(): UiPrefs {
  try {
    const raw = localStorage.getItem(UI_STORAGE_KEY);
    if (!raw) return DEFAULT_UI_PREFS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return { sidebarMode: parsed.sidebarMode === "all" ? "all" : "timeline" };
  } catch {
    return DEFAULT_UI_PREFS;
  }
}

function saveUiPrefs(prefs: UiPrefs): void {
  try {
    localStorage.setItem(UI_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

/** Reactive store for workspace tasks, linked surfaces, and per-workspace binary split layouts. */
export class TimelineStore {
  state = $state<TimelineState>(loadState());
  now = $state<number>(Date.now());
  sidebarMode = $state<ContextSidebarMode>(loadUiPrefs().sidebarMode);

  private initializedTabs = false;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal tab-diff bookkeeping mutated inside syncLiveTabs; reactive would loop
  private previousTabsByUid = new Map<string, LiveTabRef>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal reopen queue mutated inside syncLiveTabs; reactive would loop
  private pendingReopenByUrl = new Map<string, string[]>();
  private skipNextAutoCapture = 0;

  get activeTask(): TimelineTask | null {
    const id = this.state.activeTaskId;
    return id ? (this.state.tasks.find((t) => t.id === id) ?? null) : null;
  }

  get activeLayout(): WorkspaceLayout | undefined {
    return this.activeTask ? this.activeTask.layout : this.state.unassignedLayout;
  }

  get activeLeaves(): readonly LeafPaneNode[] {
    const layout = this.activeLayout;
    return layout ? listLeaves(layout.root) : [];
  }

  get focusedPane(): LeafPaneNode | null {
    const layout = this.activeLayout;
    return layout ? findPaneById(layout.root, layout.focusedPaneId) : null;
  }

  get isMultiPane(): boolean {
    return this.activeLeaves.length > 1;
  }

  get hasOutlinerPane(): boolean {
    const layout = this.activeLayout;
    return layout ? findPaneByKind(layout.root, "outliner") !== null : false;
  }

  get feed(): readonly SessionFeedEntry[] {
    return buildSessionFeed(this.state, this.now);
  }

  get tasksMru(): readonly TimelineTask[] {
    return orderTasksMru(this.state);
  }

  startClock(): () => void {
    this.now = Date.now();
    const timer = setInterval(() => {
      this.now = Date.now();
    }, 30_000);
    return () => clearInterval(timer);
  }

  private commit(next: TimelineState): void {
    if (next === this.state) return;
    this.state = next;
    saveState(next);
  }

  private commitActiveLayout(layout: WorkspaceLayout | undefined): void {
    const activeId = this.state.activeTaskId;
    this.commit(activeId ? setTaskLayout(this.state, activeId, layout) : setUnassignedLayout(this.state, layout));
  }

  setSidebarMode(mode: ContextSidebarMode): void {
    if (this.sidebarMode === mode) return;
    this.sidebarMode = mode;
    saveUiPrefs({ sidebarMode: this.sidebarMode });
  }

  openSurface(
    surface: PaneSurface,
    mode: "focus-or-replace" | "split-right" | "split-down" = "focus-or-replace",
  ): void {
    const next = openSurfaceInLayout(this.activeLayout, surface, mode);
    this.commitActiveLayout(next);
    const key = paneSurfaceKey(surface);
    if (key) {
      this.recordItemFocus(key, surface.kind === "outliner" ? surface.threadId : undefined);
    }
  }

  ensureActiveLayout(fallback: PaneSurface): void {
    if (this.activeLayout) return;
    this.commitActiveLayout(singlePaneLayout(fallback));
  }

  syncBrowserActiveTab(tabUid: string): void {
    const current = this.activeLayout;
    if (!current) return;
    const next = syncBrowserTabInLayout(current, tabUid);
    if (next === current) return;
    this.commitActiveLayout(next);
    this.recordItemFocus(`tab:${tabUid}`);
  }

  handleBrowserTabClosed(closedUid: string, nextUid: string | null): void {
    const current = this.activeLayout;
    if (!current) return;
    const next = replaceClosedBrowserTab(current, closedUid, nextUid);
    if (next !== current) this.commitActiveLayout(next);
  }

  splitFocused(axis: PaneAxis, surface: PaneSurface = { kind: "picker" }): void {
    const current = this.activeLayout ?? singlePaneLayout({ kind: "picker" });
    this.commitActiveLayout(splitPane(current, current.focusedPaneId, axis, surface));
  }

  splitPaneById(paneId: string, axis: PaneAxis, surface: PaneSurface = { kind: "picker" }): void {
    const current = this.activeLayout;
    if (!current) {
      this.commitActiveLayout(singlePaneLayout(surface));
      return;
    }
    this.commitActiveLayout(splitPane(current, paneId, axis, surface));
  }

  replacePaneSurface(paneId: string, surface: PaneSurface): void {
    const current = this.activeLayout;
    if (!current) {
      this.commitActiveLayout(singlePaneLayout(surface));
      return;
    }
    this.commitActiveLayout(setPaneSurface(current, paneId, surface));
    const key = paneSurfaceKey(surface);
    if (key) this.recordItemFocus(key, surface.kind === "outliner" ? surface.threadId : undefined);
  }

  closePaneById(paneId: string): boolean {
    const current = this.activeLayout;
    if (!current) return false;
    const next = closePane(current, paneId);
    if (!next) return false;
    this.commitActiveLayout(next);
    return true;
  }

  closeFocusedPane(): boolean {
    const current = this.activeLayout;
    return current ? this.closePaneById(current.focusedPaneId) : false;
  }

  focusPaneById(paneId: string): void {
    const current = this.activeLayout;
    if (!current) return;
    const next = focusPane(current, paneId);
    if (next === current) return;
    this.commitActiveLayout(next);
    const leaf = findPaneById(next.root, next.focusedPaneId);
    const key = leaf ? paneSurfaceKey(leaf.surface) : null;
    if (key) this.recordItemFocus(key, leaf?.surface.kind === "outliner" ? leaf.surface.threadId : undefined);
  }

  focusDirection(dir: PaneDirection): void {
    const current = this.activeLayout;
    if (!current) return;
    const next = focusNeighbor(current, dir);
    if (next !== current) this.focusPaneById(next.focusedPaneId);
  }

  cyclePaneFocus(delta: -1 | 1): void {
    const current = this.activeLayout;
    if (!current) return;
    const next = cycleFocus(current, delta);
    if (next !== current) this.focusPaneById(next.focusedPaneId);
  }

  togglePaneZoom(paneId?: string): void {
    const current = this.activeLayout;
    if (!current) return;
    this.commitActiveLayout(toggleZoom(current, paneId));
  }

  resizeSplit(splitId: string, ratio: number): void {
    const current = this.activeLayout;
    if (!current) return;
    this.commitActiveLayout(setSplitRatio(current, splitId, ratio));
  }

  private preferredOutlinerThreadId(fallback: string | null): string | null {
    const task = this.activeTask;
    if (!task) return fallback;
    return task.lastOutlinerThreadId ?? task.outlinerThreads[0]?.threadId ?? fallback;
  }

  toggleOutlinerSplit(defaultThreadId: string | null): void {
    const current = this.activeLayout;
    const existing = current ? findPaneByKind(current.root, "outliner") : null;
    if (existing && this.closePaneById(existing.id)) return;
    const threadId = this.preferredOutlinerThreadId(defaultThreadId);
    if (!threadId) {
      this.splitFocused("row", { kind: "picker" });
      return;
    }
    this.openSurface({ kind: "outliner", threadId }, current ? "split-right" : "focus-or-replace");
  }

  createTask(name: string): TimelineTask | null {
    const res = createTask(this.state, name, Date.now());
    if (!res) return null;
    this.now = Date.now();
    this.commit(res.state);
    return res.task;
  }

  renameTask(taskId: string, name: string): void {
    this.commit(renameTask(this.state, taskId, name));
  }
  deleteTask(taskId: string): void {
    this.commit(deleteTask(this.state, taskId, Date.now()));
  }
  deleteSession(sessionId: string): void {
    this.commit(deleteSession(this.state, sessionId, Date.now()));
  }
  switchTask(taskId: string): void {
    const now = Date.now();
    this.now = now;
    this.commit(switchTask(this.state, taskId, now));
  }

  promoteOutlinerThread(link: TaskOutlinerLink, activate = true): TimelineTask {
    const now = Date.now();
    this.now = now;
    const res = promoteOutlinerToTask(this.state, link, now, activate);
    this.commit(res.state);
    return res.task;
  }

  taskForOutliner(threadId: string): TimelineTask | null {
    return findTaskByOutlinerThread(this.state, threadId);
  }

  recordItemFocus(itemKey: string, outlinerThreadId?: string): void {
    if (!this.state.activeTaskId) return;
    this.commit(recordTaskItemFocus(this.state, this.state.activeTaskId, itemKey, outlinerThreadId));
  }

  expectNextTabUnassigned(): void {
    this.skipNextAutoCapture += 1;
  }

  expectOpenUrlForTask(taskId: string, url: string): void {
    const existing = this.pendingReopenByUrl.get(url) ?? [];
    if (!existing.includes(taskId)) this.pendingReopenByUrl.set(url, [...existing, taskId]);
  }

  pauseTask(): void {
    const now = Date.now();
    this.now = now;
    this.commit(pauseTask(this.state, now));
  }

  linkTab(taskId: string, uid: string): void {
    this.commit(linkTab(this.state, taskId, uid));
  }

  unlinkTab(taskId: string, uid: string): void {
    this.commit(unlinkTab(this.state, taskId, uid));
  }

  toggleTabTask(taskId: string, uid: string): void {
    this.commit(toggleTabTask(this.state, taskId, uid));
  }

  removeClosedTab(taskId: string, url: string): void {
    this.commit(removeClosedTab(this.state, taskId, url));
  }

  expectReopenForTask(taskId: string, snapshot: TaskTabSnapshot): void {
    const existing = this.pendingReopenByUrl.get(snapshot.url) ?? [];
    if (!existing.includes(taskId)) this.pendingReopenByUrl.set(snapshot.url, [...existing, taskId]);
  }

  toggleOutlinerThread(taskId: string, link: TaskOutlinerLink): void {
    this.commit(toggleOutlinerThread(this.state, taskId, link));
  }

  linkOutlinerThread(taskId: string, link: TaskOutlinerLink): void {
    this.commit(linkOutlinerThread(this.state, taskId, link));
  }

  toggleAgentThread(taskId: string, link: TaskAgentLink): void {
    this.commit(toggleAgentThread(this.state, taskId, link));
  }

  linkAgentThread(taskId: string, link: TaskAgentLink): void {
    this.commit(linkAgentThread(this.state, taskId, link));
  }

  toggleCanvasBoard(taskId: string, link: TaskCanvasLink): void {
    this.commit(toggleCanvasBoard(this.state, taskId, link));
  }

  linkCanvasBoard(taskId: string, link: TaskCanvasLink): void {
    this.commit(linkCanvasBoard(this.state, taskId, link));
  }

  moveSurfaceBetweenTasks(req: MoveSurfaceRequest): void {
    this.commit(moveSurfaceBetweenTasks(this.state, req));
  }

  captureNewAgentThread(link: TaskAgentLink): void {
    if (!this.state.activeTaskId) return;
    this.commit(linkAgentThread(this.state, this.state.activeTaskId, link));
  }

  syncLiveTabs(tabs: readonly LiveTabRef[]): void {
    if (!this.initializedTabs) {
      this.initializedTabs = true;
      // eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal tab-diff snapshot
      this.previousTabsByUid = new Map(tabs.map((t) => [t.uid, t]));
      return;
    }
    const now = Date.now();
    const hasNew = tabs.some((t) => !this.previousTabsByUid.has(t.uid));
    const suppressCapture = hasNew && this.skipNextAutoCapture > 0;
    if (suppressCapture) this.skipNextAutoCapture -= 1;
    const baseState = suppressCapture ? { ...this.state, activeTaskId: null } : this.state;
    const reconciled = reconcileLiveTabs(baseState, {
      liveTabs: tabs,
      previousByUid: this.previousTabsByUid,
      now,
      pendingReopenByUrl: this.pendingReopenByUrl,
    });
    let next = suppressCapture ? { ...reconciled, activeTaskId: this.state.activeTaskId } : reconciled;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral lookup set inside syncLiveTabs
    const liveUids = new Set(tabs.map((t) => t.uid));
    next = this.pruneClosedTabLayouts(next, liveUids);
    for (const tab of tabs) {
      if (!this.previousTabsByUid.has(tab.uid)) this.pendingReopenByUrl.delete(tab.url);
    }
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal tab-diff snapshot
    this.previousTabsByUid = new Map(tabs.map((t) => [t.uid, t]));
    this.commit(next);
  }

  private pruneClosedTabLayouts(state: TimelineState, liveUids: ReadonlySet<string>): TimelineState {
    let next = state;
    for (const task of state.tasks) {
      if (!task.layout) continue;
      const pruned = pruneDeadBrowserTabs(task.layout, liveUids);
      if (pruned !== task.layout) next = setTaskLayout(next, task.id, pruned);
    }
    if (next.unassignedLayout) {
      const pruned = pruneDeadBrowserTabs(next.unassignedLayout, liveUids);
      if (pruned !== next.unassignedLayout) next = setUnassignedLayout(next, pruned);
    }
    return next;
  }

  tasksForTab(uid: string): readonly TimelineTask[] {
    return tasksForTab(this.state, uid);
  }

  tasksForOutliner(threadId: string): readonly TimelineTask[] {
    return tasksForOutliner(this.state, threadId);
  }

  tasksForAgent(environmentId: string, threadId: string): readonly TimelineTask[] {
    return tasksForAgent(this.state, environmentId, threadId);
  }

  tasksForCanvas(boardId: string): readonly TimelineTask[] {
    return tasksForCanvas(this.state, boardId);
  }

  unassignedTabs<T extends { readonly uid: string }>(tabs: readonly T[]): readonly T[] {
    return unassignedTabs(this.state, tabs);
  }

  seedSample(
    liveTabs: readonly LiveTabRef[],
    outlinerThreads: readonly OutlinerThreadOption[],
    agentThreads: readonly AgentThreadSummary[],
  ): void {
    const now = Date.now();
    this.now = now;
    this.commit(buildSampleDay(now, liveTabs, outlinerThreads, agentThreads));
  }

  clearAll(): void {
    this.commit(EMPTY_TIMELINE);
  }
}
