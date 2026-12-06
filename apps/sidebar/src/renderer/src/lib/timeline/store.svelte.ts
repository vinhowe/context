import type { AgentThreadSummary } from "@context/agents";
import { SvelteMap } from "svelte/reactivity";
import {
  buildSessionFeed,
  createTask,
  deleteTask,
  EMPTY_TIMELINE,
  findTaskByOutlinerThread,
  linkAgentThread,
  linkTab,
  parseTimelineState,
  pauseTask,
  promoteOutlinerToTask,
  reconcileLiveTabs,
  recordTaskItemFocus,
  removeClosedTab,
  renameTask,
  switchTask,
  tasksForAgent,
  tasksForOutliner,
  tasksForTab,
  toggleAgentThread,
  toggleOutlinerThread,
  toggleTabTask,
  unassignedTabs,
  unlinkTab,
} from "./model";
import { buildSampleDay } from "./seed";
import { orderTasksMru } from "./workspace";
import type {
  LiveTabRef,
  OutlinerThreadOption,
  SessionFeedEntry,
  TaskAgentLink,
  TaskOutlinerLink,
  TaskTabSnapshot,
  TimelineState,
  TimelineTask,
} from "./types";

const STATE_STORAGE_KEY = "context-task-timeline:v1";
const UI_STORAGE_KEY = "context-task-timeline:ui";
const DEFAULT_DOCK_WIDTH = 340;
const MIN_DOCK_WIDTH = 260;
const MAX_DOCK_WIDTH = 560;

export type ContextSidebarMode = "timeline" | "all";

interface UiPrefs {
  readonly sidebarMode: ContextSidebarMode;
  readonly dockOpen: boolean;
  readonly dockWidth: number;
}

const DEFAULT_UI_PREFS: UiPrefs = {
  sidebarMode: "timeline",
  dockOpen: false,
  dockWidth: DEFAULT_DOCK_WIDTH,
};

function clampDockWidth(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return DEFAULT_DOCK_WIDTH;
  return Math.max(MIN_DOCK_WIDTH, Math.min(MAX_DOCK_WIDTH, Math.round(width)));
}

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
    return {
      sidebarMode: parsed.sidebarMode === "all" ? "all" : "timeline",
      dockOpen: parsed.dockOpen === true,
      dockWidth: typeof parsed.dockWidth === "number" ? clampDockWidth(parsed.dockWidth) : DEFAULT_DOCK_WIDTH,
    };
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

/** Reactive disposable store for the Task Timeline spike and Outliner side pane. */
export class TimelineStore {
  state = $state<TimelineState>(loadState());
  now = $state<number>(Date.now());
  sidebarMode = $state<ContextSidebarMode>(loadUiPrefs().sidebarMode);
  dockOpen = $state<boolean>(loadUiPrefs().dockOpen);
  dockWidth = $state<number>(loadUiPrefs().dockWidth);
  dockThreadId = $state<string | null>(null);

  private initializedTabs = false;
  private previousTabsByUid = new SvelteMap<string, LiveTabRef>();
  private pendingReopenByUrl = new SvelteMap<string, string[]>();
  private skipNextAutoCapture = 0;

  get activeTask(): TimelineTask | null {
    const id = this.state.activeTaskId;
    return id ? (this.state.tasks.find((t) => t.id === id) ?? null) : null;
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

  private persistUi(): void {
    saveUiPrefs({ sidebarMode: this.sidebarMode, dockOpen: this.dockOpen, dockWidth: this.dockWidth });
  }

  setSidebarMode(mode: ContextSidebarMode): void {
    if (this.sidebarMode === mode) return;
    this.sidebarMode = mode;
    this.persistUi();
  }

  setDockOpen(open: boolean): void {
    if (this.dockOpen === open) return;
    this.dockOpen = open;
    this.persistUi();
  }

  toggleDock(): void {
    this.setDockOpen(!this.dockOpen);
  }

  setDockWidth(width: number): void {
    const clamped = clampDockWidth(width);
    if (this.dockWidth === clamped) return;
    this.dockWidth = clamped;
    this.persistUi();
  }

  openOutlinerThreadInDock(threadId: string): void {
    this.dockThreadId = threadId;
    this.setDockOpen(true);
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

  switchTask(taskId: string): void {
    const now = Date.now();
    this.now = now;
    this.commit(switchTask(this.state, taskId, now));
    const task = this.state.tasks.find((t) => t.id === taskId);
    const preferredOutliner = task?.lastOutlinerThreadId ?? task?.outlinerThreads[0]?.threadId;
    if (this.dockOpen && preferredOutliner) {
      this.dockThreadId = preferredOutliner;
    }
  }

  promoteOutlinerThread(link: TaskOutlinerLink, activate = true): TimelineTask {
    const now = Date.now();
    this.now = now;
    const res = promoteOutlinerToTask(this.state, link, now, activate);
    this.commit(res.state);
    if (activate && this.dockOpen) this.dockThreadId = link.threadId;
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

  toggleAgentThread(taskId: string, link: TaskAgentLink): void {
    this.commit(toggleAgentThread(this.state, taskId, link));
  }

  captureNewAgentThread(link: TaskAgentLink): void {
    if (!this.state.activeTaskId) return;
    this.commit(linkAgentThread(this.state, this.state.activeTaskId, link));
  }

  syncLiveTabs(tabs: readonly LiveTabRef[]): void {
    if (!this.initializedTabs) {
      this.initializedTabs = true;
      this.previousTabsByUid = new SvelteMap(tabs.map((t) => [t.uid, t]));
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
    const next = suppressCapture ? { ...reconciled, activeTaskId: this.state.activeTaskId } : reconciled;
    for (const tab of tabs) {
      if (!this.previousTabsByUid.has(tab.uid)) this.pendingReopenByUrl.delete(tab.url);
    }
    this.previousTabsByUid = new SvelteMap(tabs.map((t) => [t.uid, t]));
    this.commit(next);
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
    const firstOutliner = this.activeTask?.outlinerThreads[0];
    if (firstOutliner) this.dockThreadId = firstOutliner.threadId;
  }

  clearAll(): void {
    this.commit(EMPTY_TIMELINE);
    this.dockThreadId = null;
  }
}
