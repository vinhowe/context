import type { AgentThreadSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { Model } from "$shared/model";
import { syncTaskPrivacyFromModel, type TaskPartitionUpdate } from "./privacy";
import { linkSurfaceRef, updateTaskInState } from "./surface-links";
import {
  buildTaskCardEntries,
  isTabAllowedInActiveWorkspace,
  resolveClosedTabReplacement,
  sanitizeTimelineState,
} from "./isolation";
import {
  cycleFocus,
  findPaneById,
  findPaneByKind,
  focusNeighbor,
  focusPane,
  listLeaves,
  moveOrInsertInLayout,
  paneSurfaceKey,
  replaceClosedBrowserTab,
  setPaneSurface,
  setSplitRatio,
  singlePaneLayout,
  splitPane,
  syncBrowserTabInLayout,
  toggleZoom,
} from "./layout";
import {
  closePaneAndSyncGroups,
  fallbackLayoutForTask,
  openSurfaceChromeStyle,
  reconcileClosedBrowserPanes,
  reconcileTaskClosedBrowserLayout,
  replacePaneAndSyncGroups,
  upsertSplitGroup,
} from "./splits";
import {
  closeSharedTabInTask,
  closeTaskLink,
  createTask,
  createTaskRelative,
  deleteTask,
  dismissClosedItem,
  EMPTY_TIMELINE,
  findTaskByOutlinerThread,
  focusSplitGroupInState,
  joinTaskItemWithAboveInState,
  linkAgentThread,
  linkCanvasBoard,
  linkOutlinerThread,
  linkTab,
  linkTerminal,
  moveSurfaceBetweenTasks,
  pauseTask,
  placeTaskItemInState,
  promoteOutlinerToTask,
  reconcileLiveAgentThreads,
  reconcileLiveTabs,
  recordTaskItemFocus,
  removeClosedTab,
  removeTaskItemFromSplitInState,
  removeTaskItemHard,
  renameSplitGroupInState,
  renameTask,
  reorderTaskItemInState,
  reorderTasksInState,
  restoreClosedLink,
  setTaskLayout,
  setUnassignedLayout,
  stepTaskItemInState,
  switchTask,
  tasksForAgent,
  tasksForCanvas,
  tasksForOutliner,
  tasksForTab,
  tasksForTerminal,
  toggleAgentThread,
  toggleCanvasBoard,
  toggleOutlinerThread,
  toggleTabTask,
  toggleTerminal,
  unassignedTabs,
  unlinkTab,
  unsplitTaskGroupInState,
  updateSurfaceTitleInState,
} from "./model";
import {
  loadSidebarMode,
  loadTimelineState,
  saveSidebarMode,
  saveTimelineState,
  type ContextSidebarMode,
} from "./parse";
import { buildSampleDay } from "./seed";
import { orderTasksMru } from "./workspace";
import {
  taskLinkSurface,
  type LeafPaneNode,
  type LiveTabRef,
  type MoveSurfaceRequest,
  type OutlinerThreadOption,
  type PaneAxis,
  type PaneDirection,
  type PaneSurface,
  type PlaceTaskItemRequest,
  type ReorderTaskItemRequest,
  type StageDropRequest,
  type TaskAgentLink,
  type TaskBrowserSessionMode,
  type TaskCanvasLink,
  type TaskCardEntry,
  type TaskClosedItem,
  type TaskClosedLink,
  type TaskLinkRef,
  type TaskOutlinerLink,
  type TaskTabSnapshot,
  type TaskTerminalLink,
  type TimelineState,
  type TimelineTask,
  type WorkspaceLayout,
} from "./types";

/** Reactive store for workspace tasks, linked surfaces, and per-workspace binary split layouts. */
export class TimelineStore {
  state = $state<TimelineState>(loadTimelineState());
  now = $state<number>(Date.now());
  sidebarMode = $state<ContextSidebarMode>(loadSidebarMode());

  private initializedTabs = false;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal tab-diff bookkeeping mutated inside syncLiveTabs; reactive would loop
  private previousTabsByUid = new Map<string, LiveTabRef>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal reopen queue mutated inside syncLiveTabs; reactive would loop
  private pendingReopenByUrl = new Map<string, string[]>();
  private skipNextAutoCapture = 0;
  private undoStack: TimelineState[] = [];
  private redoStack: TimelineState[] = [];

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

  get taskCards(): readonly TaskCardEntry[] {
    return buildTaskCardEntries(this.state, this.now);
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

  private commit(next: TimelineState, recordUndo = false): void {
    const clean = sanitizeTimelineState(next);
    if (clean === this.state) return;
    if (recordUndo) {
      this.undoStack = [...this.undoStack.slice(-49), this.state];
      this.redoStack = [];
    }
    this.state = clean;
    saveTimelineState(clean);
  }

  undo(): boolean {
    const prev = this.undoStack.at(-1);
    if (!prev) return false;
    this.undoStack = this.undoStack.slice(0, -1);
    this.redoStack = [...this.redoStack.slice(-49), this.state];
    this.state = sanitizeTimelineState(prev);
    saveTimelineState(this.state);
    return true;
  }

  redo(): boolean {
    const next = this.redoStack.at(-1);
    if (!next) return false;
    this.redoStack = this.redoStack.slice(0, -1);
    this.undoStack = [...this.undoStack.slice(-49), this.state];
    this.state = sanitizeTimelineState(next);
    saveTimelineState(this.state);
    return true;
  }

  private commitActiveLayout(layout: WorkspaceLayout | undefined, splitGroups?: readonly WorkspaceLayout[]): void {
    const activeId = this.state.activeTaskId;
    this.commit(
      activeId ? setTaskLayout(this.state, activeId, layout, splitGroups) : setUnassignedLayout(this.state, layout),
    );
  }

  setSidebarMode(mode: ContextSidebarMode): void {
    if (this.sidebarMode === mode) return;
    this.sidebarMode = mode;
    saveSidebarMode(this.sidebarMode);
  }

  /** Toggle whether `taskId`'s browser tabs run in an isolated persistent partition or the shared session. */
  setTaskBrowserSession(taskId: string, mode: TaskBrowserSessionMode): void {
    this.commit(
      updateTaskInState(this.state, taskId, (task) =>
        task.browserSession === mode ? task : { ...task, browserSession: mode },
      ),
      true,
    );
  }

  /** Sync cached `private` / `privateLabel` / fail-closed `browserSession` fields from Outliner's Model. */
  syncPrivacyFromModel(model: Model, opts?: { readonly allowClear?: boolean }): readonly TaskPartitionUpdate[] {
    const res = syncTaskPrivacyFromModel(this.state, model, opts);
    if (res.state !== this.state) this.commit(res.state);
    return res.partitionUpdates;
  }

  openSurface(
    surface: PaneSurface,
    mode: "focus-or-replace" | "split-right" | "split-down" = "focus-or-replace",
  ): void {
    const groups = this.activeTask?.splitGroups ?? [];
    const next = openSurfaceChromeStyle(this.activeLayout, groups, surface, mode);
    this.commitActiveLayout(next.layout, this.activeTask ? next.splitGroups : undefined);
    const key = paneSurfaceKey(surface);
    if (key) {
      this.recordItemFocus(key, surface.kind === "outliner" ? surface.threadId : undefined);
    }
  }

  ensureActiveLayout(fallback: PaneSurface | WorkspaceLayout): void {
    if (this.activeLayout) return;
    this.commitActiveLayout("root" in fallback ? fallback : singlePaneLayout(fallback));
  }

  isTabAllowedInActiveWorkspace(tabUid: string): boolean {
    return isTabAllowedInActiveWorkspace(this.state, tabUid);
  }

  syncBrowserActiveTab(tabUid: string): void {
    const current = this.activeLayout;
    if (!current || !isTabAllowedInActiveWorkspace(this.state, tabUid)) return;
    const next = syncBrowserTabInLayout(current, tabUid);
    if (next === current) return;
    this.commitActiveLayout(next);
    this.recordItemFocus(`tab:${tabUid}`);
  }

  handleBrowserTabClosed(closedUid: string, nextUid: string | null): void {
    const current = this.activeLayout;
    if (!current) return;
    const closedLeaf = listLeaves(current.root).find(
      (l) => l.surface.kind === "browser" && l.surface.tabUid === closedUid,
    );
    if (closedLeaf && listLeaves(current.root).length > 1) {
      this.closePaneById(closedLeaf.id);
      return;
    }
    if (closedLeaf && this.activeTask) {
      // Always prefer the task's most recently used item/split (matching Option+Tab), or picker if empty.
      this.commitActiveLayout(fallbackLayoutForTask(this.activeTask, `tab:${closedUid}`));
      return;
    }
    const safeNext = resolveClosedTabReplacement(this.state, nextUid);
    const next = replaceClosedBrowserTab(current, closedUid, safeNext);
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
    const groups = this.activeTask?.splitGroups ?? [];
    const next = replacePaneAndSyncGroups(this.activeLayout, groups, paneId, surface);
    this.commitActiveLayout(next.layout, this.activeTask ? next.splitGroups : undefined);
    const key = paneSurfaceKey(surface);
    if (key) this.recordItemFocus(key, surface.kind === "outliner" ? surface.threadId : undefined);
  }

  closePaneById(paneId: string): boolean {
    const current = this.activeLayout;
    if (!current) return false;
    const groups = this.activeTask?.splitGroups ?? [];
    const next = closePaneAndSyncGroups(current, groups, paneId);
    if (!next) return false;
    this.commitActiveLayout(next.layout, this.activeTask ? next.splitGroups : undefined);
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

  focusDirection(dir: PaneDirection): boolean {
    const current = this.activeLayout;
    if (!current) return false;
    const next = focusNeighbor(current, dir);
    if (next === current) return false;
    this.focusPaneById(next.focusedPaneId);
    return true;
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
    const next = setSplitRatio(current, splitId, ratio);
    const groups = this.activeTask ? upsertSplitGroup(this.activeTask.splitGroups ?? [], next) : undefined;
    this.commitActiveLayout(next, groups);
  }

  preferredOutlinerThreadId(fallback: string | null): string | null {
    const task = this.activeTask;
    if (!task) return fallback;
    return task.lastOutlinerThreadId ?? task.outlinerThreads[0]?.threadId ?? fallback;
  }

  createTask(name: string): TimelineTask | null {
    const res = createTask(this.state, name, Date.now());
    if (!res) return null;
    this.now = Date.now();
    this.commit(res.state);
    return res.task;
  }

  createTaskRelative(anchorTaskId: string, name: string, position: "before" | "after"): TimelineTask | null {
    const now = Date.now();
    const res = createTaskRelative(this.state, anchorTaskId, name, position, now);
    if (!res) return null;
    this.now = now;
    this.commit(res.state, true);
    return res.task;
  }

  renameTask(taskId: string, name: string): void {
    this.commit(renameTask(this.state, taskId, name), true);
  }
  deleteTask(taskId: string): void {
    this.commit(deleteTask(this.state, taskId, Date.now()), true);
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

  toggleTerminal(taskId: string, link: TaskTerminalLink): void {
    this.commit(toggleTerminal(this.state, taskId, link));
  }

  linkTerminal(taskId: string, link: TaskTerminalLink): void {
    this.commit(linkTerminal(this.state, taskId, link));
  }

  moveSurfaceBetweenTasks(req: MoveSurfaceRequest): void {
    this.commit(moveSurfaceBetweenTasks(this.state, req), true);
  }

  unsplitGroup(taskId: string, memberKey: string): void {
    this.commit(unsplitTaskGroupInState(this.state, taskId, memberKey), true);
  }

  reorderTaskItem(req: ReorderTaskItemRequest): void {
    this.commit(reorderTaskItemInState(this.state, req), true);
  }

  placeTaskItem(req: PlaceTaskItemRequest): void {
    this.commit(placeTaskItemInState(this.state, req), true);
  }

  dropSurfaceOnStagePane(req: StageDropRequest): boolean {
    const current = this.activeLayout;
    if (!current) return false;
    const activeTaskId = this.state.activeTaskId;
    if (activeTaskId) {
      this.commit(linkSurfaceRef(this.state, activeTaskId, req.item));
    }
    const surface = taskLinkSurface(req.item);
    const refreshed = this.activeLayout;
    let next: WorkspaceLayout;
    if (req.zone === "center") {
      const key = paneSurfaceKey(surface);
      const existing = key ? listLeaves(refreshed.root).find((l) => paneSurfaceKey(l.surface) === key) : null;
      next = existing ? focusPane(refreshed, existing.id) : setPaneSurface(refreshed, req.paneId, surface);
    } else {
      const axis: PaneAxis = req.zone === "left" || req.zone === "right" ? "row" : "col";
      const side: "before" | "after" = req.zone === "left" || req.zone === "top" ? "before" : "after";
      next = moveOrInsertInLayout(refreshed, surface, req.paneId, axis, side);
    }
    const groups = this.activeTask ? upsertSplitGroup(this.activeTask.splitGroups ?? [], next) : undefined;
    this.commitActiveLayout(next, groups);
    const key = paneSurfaceKey(surface);
    if (key) this.recordItemFocus(key, surface.kind === "outliner" ? surface.threadId : undefined);
    return true;
  }

  joinTaskItemWithAbove(taskId: string, itemKey: string, liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>): void {
    this.commit(joinTaskItemWithAboveInState(this.state, taskId, itemKey, liveTabsByUid), true);
  }

  removeTaskItemFromSplit(taskId: string, itemKey: string, place: "before" | "after" = "after"): void {
    this.commit(removeTaskItemFromSplitInState(this.state, taskId, itemKey, place), true);
  }

  renameSplitGroup(taskId: string, groupKey: string, label: string): void {
    this.commit(renameSplitGroupInState(this.state, taskId, groupKey, label), true);
  }

  updateSurfaceTitle(surface: PaneSurface, title: string): void {
    this.commit(updateSurfaceTitleInState(this.state, surface, title));
  }

  focusSplitGroup(taskId: string, groupKey: string): void {
    this.commit(focusSplitGroupInState(this.state, taskId, groupKey));
  }

  reorderTasks(taskId: string, delta: -1 | 1): void {
    this.commit(reorderTasksInState(this.state, taskId, delta, this.now), true);
  }

  stepTaskItem(
    taskId: string,
    targetKey: string,
    delta: -1 | 1,
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
    asSplitMember: boolean,
  ): string {
    const res = stepTaskItemInState(this.state, taskId, targetKey, delta, liveTabsByUid, asSplitMember, this.now);
    this.commit(res.state, true);
    return res.nextTaskId;
  }

  closeTaskLink(taskId: string, item: Exclude<TaskLinkRef, { kind: "browser" | "terminal" }>): void {
    this.commit(closeTaskLink(this.state, taskId, item, Date.now()), true);
  }

  closeSharedTabInTask(taskId: string, tab: LiveTabRef): void {
    this.commit(closeSharedTabInTask(this.state, taskId, tab, Date.now()), true);
  }

  restoreClosedLink(taskId: string, item: TaskClosedLink): void {
    this.commit(restoreClosedLink(this.state, taskId, item), true);
  }

  dismissClosedItem(taskId: string, item: TaskClosedItem): void {
    this.commit(dismissClosedItem(this.state, taskId, item), true);
  }

  removeTaskItemHard(taskId: string, item: TaskLinkRef, allTasks = false, tabUrl?: string): void {
    this.commit(removeTaskItemHard(this.state, taskId, item, allTasks, tabUrl), true);
  }

  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal per-machine thread-diff snapshot mutated inside syncLiveAgentThreads; reactive would loop
  private seenAgentThreadsByEnv = new Map<string, Set<string>>();

  captureNewAgentThread(link: TaskAgentLink): void {
    if (!this.state.activeTaskId) return;
    this.commit(linkAgentThread(this.state, this.state.activeTaskId, link));
  }

  syncLiveAgentThreads(threads: readonly AgentThreadSummary[], connectedEnvIds?: readonly string[]): void {
    const next = reconcileLiveAgentThreads(this.state, {
      liveThreads: threads,
      connectedEnvIds,
      seenByEnv: this.seenAgentThreadsByEnv,
      now: Date.now(),
    });
    if (next !== this.state) this.commit(next, true);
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
      const reconciled = reconcileTaskClosedBrowserLayout(task, liveUids);
      if (reconciled) next = setTaskLayout(next, task.id, reconciled.layout, reconciled.splitGroups);
    }
    if (next.unassignedLayout) {
      const firstUnassigned = unassignedTabs(
        next,
        [...liveUids].map((uid) => ({ uid })),
      )[0];
      const pruned = reconcileClosedBrowserPanes(next.unassignedLayout, liveUids, () =>
        firstUnassigned ? { kind: "browser", tabUid: firstUnassigned.uid } : { kind: "picker" },
      );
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

  tasksForTerminal(environmentId: string, threadId: string, terminalId: string): readonly TimelineTask[] {
    return tasksForTerminal(this.state, environmentId, threadId, terminalId);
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
