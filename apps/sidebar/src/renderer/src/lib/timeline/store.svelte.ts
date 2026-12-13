import type { AgentThreadSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { Model } from "$shared/model";
import { syncTaskPrivacyFromModel, type TaskPartitionUpdate } from "./privacy";
import { updateTaskInState } from "./surface-links";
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
  buildMultiSurfaceSplitLayout,
  closePaneAndSyncGroups,
  fallbackLayoutForTask,
  openSurfaceChromeStyle,
  reconcileClosedBrowserPanes,
  reconcileTaskClosedBrowserLayout,
  replacePaneAndSyncGroups,
  upsertSplitGroup,
} from "./splits";
import * as model from "./model";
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
  taskOutlinerLinks,
  type ConcretePaneSurface,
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
  type TaskAgentDefaults,
  type TaskAgentLink,
  type TaskBrowserSessionMode,
  type TaskCardEntry,
  type TaskClosedItem,
  type TaskClosedLink,
  type TaskLinkRef,
  type TaskOutlinerLink,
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

  private stepHistory(direction: "undo" | "redo"): boolean {
    const source = direction === "undo" ? this.undoStack : this.redoStack;
    const target = source.at(-1);
    if (!target) return false;
    const popped = source.slice(0, -1);
    const pushed = [...(direction === "undo" ? this.redoStack : this.undoStack).slice(-49), this.state];
    this.undoStack = direction === "undo" ? popped : pushed;
    this.redoStack = direction === "undo" ? pushed : popped;
    this.state = sanitizeTimelineState(target);
    saveTimelineState(this.state);
    return true;
  }

  undo(): boolean {
    return this.stepHistory("undo");
  }

  redo(): boolean {
    return this.stepHistory("redo");
  }

  private commitActiveLayout(layout: WorkspaceLayout | undefined, splitGroups?: readonly WorkspaceLayout[]): void {
    const activeId = this.state.activeTaskId;
    this.commit(
      activeId
        ? model.setTaskLayout(this.state, activeId, layout, splitGroups)
        : model.setUnassignedLayout(this.state, layout),
    );
  }

  private recordFocusedSurface(surface: PaneSurface | undefined): void {
    if (!surface) return;
    const key = paneSurfaceKey(surface);
    if (key) this.recordItemFocus(key, surface.kind === "outliner" ? surface.threadId : undefined);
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

  /** Remember the most recently committed `gn` agent launch defaults on `taskId`. */
  setTaskAgentDefaults(taskId: string, defaults: TaskAgentDefaults): void {
    this.commit(
      updateTaskInState(this.state, taskId, (task) => ({ ...task, agentDefaults: defaults })),
      true,
    );
  }

  /** Sync cached `private` / `privateLabel` / fail-closed `browserSession` fields from Outliner's Model. */
  syncPrivacyFromModel(modelRef: Model, opts?: { readonly allowClear?: boolean }): readonly TaskPartitionUpdate[] {
    const res = syncTaskPrivacyFromModel(this.state, modelRef, opts);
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
    this.recordFocusedSurface(surface);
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
    this.commitActiveLayout(current ? splitPane(current, paneId, axis, surface) : singlePaneLayout(surface));
  }

  replacePaneSurface(paneId: string, surface: PaneSurface): void {
    const groups = this.activeTask?.splitGroups ?? [];
    const next = replacePaneAndSyncGroups(this.activeLayout, groups, paneId, surface);
    this.commitActiveLayout(next.layout, this.activeTask ? next.splitGroups : undefined);
    this.recordFocusedSurface(surface);
  }

  closePaneById(paneId: string): boolean {
    const current = this.activeLayout;
    if (!current) return false;
    const next = closePaneAndSyncGroups(current, this.activeTask?.splitGroups ?? [], paneId);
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
    this.recordFocusedSurface(findPaneById(next.root, next.focusedPaneId)?.surface);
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
    if (this.activeLayout) this.commitActiveLayout(toggleZoom(this.activeLayout, paneId));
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
    return task ? (task.lastOutlinerThreadId ?? taskOutlinerLinks(task)[0]?.threadId ?? fallback) : fallback;
  }

  createTask(name: string): TimelineTask | null {
    const now = Date.now();
    const res = model.createTask(this.state, name, now);
    if (!res) return null;
    this.now = now;
    this.commit(res.state);
    return res.task;
  }

  createTaskRelative(anchorTaskId: string, name: string, position: "before" | "after"): TimelineTask | null {
    const now = Date.now();
    const res = model.createTaskRelative(this.state, anchorTaskId, name, position, now);
    if (!res) return null;
    this.now = now;
    this.commit(res.state, true);
    return res.task;
  }

  renameTask(taskId: string, name: string): void {
    this.commit(model.renameTask(this.state, taskId, name), true);
  }

  deleteTask(taskId: string): void {
    this.commit(model.deleteTask(this.state, taskId, Date.now()), true);
  }

  switchTask(taskId: string): void {
    const now = Date.now();
    this.now = now;
    this.commit(model.switchTask(this.state, taskId, now));
  }

  pauseTask(): void {
    const now = Date.now();
    this.now = now;
    this.commit(model.pauseTask(this.state, now));
  }

  promoteOutlinerThread(link: TaskOutlinerLink, activate = true): TimelineTask {
    const now = Date.now();
    this.now = now;
    const res = model.promoteOutlinerToTask(this.state, link, now, activate);
    this.commit(res.state);
    return res.task;
  }

  recordItemFocus(itemKey: string, outlinerThreadId?: string): void {
    if (!this.state.activeTaskId) return;
    this.commit(model.recordTaskItemFocus(this.state, this.state.activeTaskId, itemKey, outlinerThreadId));
  }

  expectNextTabUnassigned(): void {
    this.skipNextAutoCapture += 1;
  }

  expectOpenUrlForTask(taskId: string, url: string): void {
    const existing = this.pendingReopenByUrl.get(url) ?? [];
    if (!existing.includes(taskId)) this.pendingReopenByUrl.set(url, [...existing, taskId]);
  }

  linkSurface(taskId: string, item: TaskLinkRef): void {
    this.commit(model.linkSurfaceRef(this.state, taskId, item));
  }

  toggleSurface(taskId: string, item: TaskLinkRef): void {
    this.commit(model.toggleSurfaceRef(this.state, taskId, item));
  }

  tasksForSurface(surface: PaneSurface): readonly TimelineTask[] {
    return model.tasksForSurface(this.state, surface);
  }

  captureNewAgentThread(link: TaskAgentLink): void {
    if (this.state.activeTaskId) this.linkSurface(this.state.activeTaskId, { kind: "agent", ...link });
  }

  moveSurfaceBetweenTasks(req: MoveSurfaceRequest): void {
    this.commit(model.moveSurfaceBetweenTasks(this.state, req), true);
  }

  moveSurfacesBatch(reqs: readonly MoveSurfaceRequest[]): void {
    if (reqs.length === 0) return;
    this.commit(model.moveSurfacesBatch(this.state, reqs), true);
  }

  toggleSurfacesInTaskBatch(taskId: string, items: readonly TaskLinkRef[]): void {
    if (items.length === 0) return;
    this.commit(model.toggleSurfacesInTaskBatch(this.state, taskId, items), true);
  }

  openSurfacesInSplit(surfaces: readonly ConcretePaneSurface[]): void {
    const built = buildMultiSurfaceSplitLayout(surfaces, this.activeTask?.splitGroups ?? []);
    if (!built) return;
    this.commitActiveLayout(built.layout, this.activeTask ? built.splitGroups : undefined);
    const focused = findPaneById(built.layout.root, built.layout.focusedPaneId);
    if (focused) this.recordFocusedSurface(focused.surface);
  }

  unsplitGroup(taskId: string, memberKey: string): void {
    this.commit(model.unsplitTaskGroupInState(this.state, taskId, memberKey), true);
  }

  reorderTaskItem(req: ReorderTaskItemRequest): void {
    this.commit(model.reorderTaskItemInState(this.state, req), true);
  }

  placeTaskItem(req: PlaceTaskItemRequest): void {
    this.commit(model.placeTaskItemInState(this.state, req), true);
  }

  dropSurfaceOnStagePane(req: StageDropRequest): boolean {
    const current = this.activeLayout;
    if (!current) return false;
    const activeTaskId = this.state.activeTaskId;
    if (activeTaskId) this.linkSurface(activeTaskId, req.item);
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
    this.recordFocusedSurface(surface);
    return true;
  }

  joinTaskItemWithAbove(taskId: string, itemKey: string, liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>): void {
    this.commit(model.joinTaskItemWithAboveInState(this.state, taskId, itemKey, liveTabsByUid), true);
  }

  groupTaskItemsIntoSplit(
    taskId: string,
    itemKeys: readonly string[],
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
  ): void {
    if (itemKeys.length === 0) return;
    this.commit(model.groupTaskItemsIntoSplitInState(this.state, taskId, itemKeys, liveTabsByUid), true);
  }

  removeTaskItemFromSplit(taskId: string, itemKey: string, place: "before" | "after" = "after"): void {
    this.commit(model.removeTaskItemFromSplitInState(this.state, taskId, itemKey, place), true);
  }

  outdentTaskItems(taskId: string, itemKeys: readonly string[]): void {
    if (itemKeys.length === 0) return;
    this.commit(model.outdentTaskItemsInState(this.state, taskId, itemKeys), true);
  }

  stepTaskItemsBlock(
    taskId: string,
    itemKeys: readonly string[],
    delta: -1 | 1,
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
  ): void {
    if (itemKeys.length === 0) return;
    this.commit(model.stepTaskItemsBlockInState(this.state, taskId, itemKeys, delta, liveTabsByUid), true);
  }

  renameSplitGroup(taskId: string, groupKey: string, label: string): void {
    this.commit(model.renameSplitGroupInState(this.state, taskId, groupKey, label), true);
  }

  updateSurfaceTitle(surface: PaneSurface, title: string): void {
    this.commit(model.updateSurfaceTitleInState(this.state, surface, title));
  }

  focusSplitGroup(taskId: string, groupKey: string): void {
    this.commit(model.focusSplitGroupInState(this.state, taskId, groupKey));
  }

  reorderTasks(taskId: string, delta: -1 | 1): void {
    this.commit(model.reorderTasksInState(this.state, taskId, delta, this.now), true);
  }

  stepTaskItem(
    taskId: string,
    targetKey: string,
    delta: -1 | 1,
    liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
    asSplitMember: boolean,
  ): string {
    const res = model.stepTaskItemInState(this.state, taskId, targetKey, delta, liveTabsByUid, asSplitMember, this.now);
    this.commit(res.state, true);
    return res.nextTaskId;
  }

  closeTaskLink(taskId: string, item: Exclude<TaskLinkRef, { kind: "browser" | "terminal" }>): void {
    this.commit(model.closeTaskLink(this.state, taskId, item, Date.now()), true);
  }

  closeSharedTabInTask(taskId: string, tab: LiveTabRef): void {
    this.commit(model.closeSharedTabInTask(this.state, taskId, tab, Date.now()), true);
  }

  restoreClosedLink(taskId: string, item: TaskClosedLink): void {
    this.commit(model.restoreClosedLink(this.state, taskId, item), true);
  }

  dismissClosedItem(taskId: string, item: TaskClosedItem): void {
    this.commit(model.dismissClosedItem(this.state, taskId, item), true);
  }

  removeTaskItemHard(taskId: string, item: TaskLinkRef, allTasks = false, tabUrl?: string): void {
    this.commit(model.removeTaskItemHard(this.state, taskId, item, allTasks, tabUrl), true);
  }

  removeTaskItemsBatch(targets: readonly model.BatchRemoveTaskItemTarget[], mode: "soft" | "hard"): void {
    if (targets.length === 0) return;
    this.commit(model.removeTaskItemsBatch(this.state, targets, mode, Date.now()), true);
  }

  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- internal per-machine thread-diff snapshot mutated inside syncLiveAgentThreads; reactive would loop
  private seenAgentThreadsByEnv = new Map<string, Set<string>>();

  syncLiveAgentThreads(
    threads: readonly AgentThreadSummary[],
    connectedEnvIds?: readonly string[],
    unlistedKeys?: ReadonlySet<string>,
  ): void {
    const next = model.reconcileLiveAgentThreads(this.state, {
      liveThreads: threads,
      connectedEnvIds,
      unlistedKeys,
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
    const reconciled = model.reconcileLiveTabs(baseState, {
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
      if (reconciled) next = model.setTaskLayout(next, task.id, reconciled.layout, reconciled.splitGroups);
    }
    if (next.unassignedLayout) {
      const firstUnassigned = model.unassignedTabs(
        next,
        [...liveUids].map((uid) => ({ uid })),
      )[0];
      const pruned = reconcileClosedBrowserPanes(next.unassignedLayout, liveUids, () =>
        firstUnassigned ? { kind: "browser", tabUid: firstUnassigned.uid } : { kind: "picker" },
      );
      if (pruned !== next.unassignedLayout) next = model.setUnassignedLayout(next, pruned);
    }
    return next;
  }

  unassignedTabs<T extends { readonly uid: string }>(tabs: readonly T[]): readonly T[] {
    return model.unassignedTabs(this.state, tabs);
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
    this.commit(model.EMPTY_TIMELINE);
  }
}
