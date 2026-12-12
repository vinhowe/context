import { renameAgentThread, type AgentTerminalSummary, type AgentThreadSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { CyclePhase } from "$shared/ipc";
import type { Id } from "$shared/model";
import { newThread as createOutlinerThread } from "../actions";
import { store as outlinerStore } from "../store.svelte";
import { renameThreadEntry } from "../thread-ops";
import { isBarePickerLayout } from "./isolation";
import { findPaneById } from "./layout";
import { TimelineMruController } from "./mru-controller.svelte";
import { createTimelinePaletteBridge, type TimelinePaletteBridge } from "./palette.svelte";
import type { TimelineStore } from "./store.svelte";
import { createWorkspaceTerminal, type TerminalLaunchTarget } from "./terminal-actions";
import {
  agentLinkKey,
  terminalLinkKey,
  type CanvasBoardOption,
  type MoveSurfaceRequest,
  type OutlinerThreadOption,
  type PaneSurface,
  type TaskClosedLink,
  type TimelineTask,
} from "./types";
import {
  agentWorkspaceKey,
  canvasWorkspaceKey,
  orderUnassignedWorkspaceItems,
  orderWorkspaceItems,
  outlinerWorkspaceKey,
  restoreTargetForTask,
  tabWorkspaceKey,
  type WorkspaceItem,
  type WorkspaceLookup,
} from "./workspace";

export interface ContextTimelineHostDeps {
  readonly timeline: TimelineStore;
  readonly getLiveTabs: () => readonly BrowserTabSummary[];
  readonly getAgentThreads: () => readonly AgentThreadSummary[];
  readonly getOutlinerThreads: () => readonly OutlinerThreadOption[];
  readonly getHiddenOutlinerThreads?: () => readonly OutlinerThreadOption[];
  readonly getCanvasBoards: () => readonly CanvasBoardOption[];
  readonly getTerminals: () => readonly AgentTerminalSummary[];
  readonly onToggleTaskBrowserSession?: (taskId: string) => void;
  readonly onClearTaskBrowserData?: (taskId: string) => Promise<boolean>;
  readonly openBrowserTab: (uid: string, split?: boolean) => void;
  readonly openRawBrowserTab: (url?: string) => void;
  readonly openUnassignedBrowserTab: (url?: string) => void;
  readonly openAgentThread: (environmentId: string, threadId: string, split?: boolean) => void;
  readonly openOutlinerThread: (threadId: Id, split?: boolean) => void;
  readonly openCanvasBoard: (boardId: string, split?: boolean) => void;
  readonly openTerminal: (
    ref: {
      readonly environmentId: string;
      readonly threadId: string;
      readonly terminalId: string;
      readonly cwd?: string;
    },
    split?: boolean,
    workspaceId?: string | null,
  ) => void;
  readonly createCanvasBoard: (title: string) => Promise<CanvasBoardOption | null>;
  readonly renameCanvasBoard: (boardId: string, title: string) => Promise<boolean>;
  readonly ensureStage: () => void;
  readonly syncBrowserTabForSurface: (surface: PaneSurface) => void;
  readonly pruneSlots: () => void;
}

export interface ContextTimelineHost {
  readonly mru: TimelineMruController;
  readonly overlayOpen: boolean;
  readonly palette: TimelinePaletteBridge;
  readonly stepTasks: (delta: -1 | 1) => boolean;
  readonly handleOptionCycle: (phase: CyclePhase, currentWorkspaceKey: string | null) => void;
  readonly createTaskAndOpen: (name: string) => TimelineTask | null;
  readonly switchTaskAndRestore: (taskId: string) => void;
  readonly pauseTaskAndRestore: () => void;
  readonly deleteTaskAndSync: (taskId: string) => void;
  readonly moveSurfaceAndSync: (req: MoveSurfaceRequest) => void;
  readonly unsplitGroupAndSync: (taskId: string, memberKey: string) => void;
  readonly focusSplitGroupAndSync: (taskId: string, groupKey: string) => void;
  readonly restoreClosedLinkAndSync: (taskId: string, item: TaskClosedLink, split?: boolean) => void;
  readonly promoteOutlinerTask: (thread: OutlinerThreadOption) => void;
  readonly createOutlinerForTask: (taskId: string, name: string) => Promise<void>;
  readonly createCanvasForTask: (taskId: string, title: string) => Promise<void>;
  readonly renameSurface: (surface: PaneSurface, title: string) => Promise<void>;
  readonly createTerminalForTask: (taskId: string, target?: TerminalLaunchTarget) => Promise<void>;
  readonly selectWorkspaceItem: (item: WorkspaceItem, split?: boolean) => void;
  readonly recordBrowserTabFocus: (uid: string) => void;
  readonly recordAgentFocus: (environmentId: string, threadId: string) => void;
  readonly recordOutlinerFocus: (threadId: string) => void;
  readonly recordCanvasFocus: (boardId: string) => void;
}

function buildLookup(deps: ContextTimelineHostDeps): WorkspaceLookup {
  return {
    liveTabsByUid: new Map(deps.getLiveTabs().map((t) => [t.uid, t])),
    agentsByKey: new Map(deps.getAgentThreads().map((a) => [agentLinkKey(a.environmentId, a.threadId), a])),
    outlinerById: new Map(deps.getOutlinerThreads().map((o) => [o.id, o])),
    canvasById: new Map(deps.getCanvasBoards().map((c) => [c.id, c])),
    terminalsByKey: new Map(
      deps.getTerminals().map((t) => [terminalLinkKey(t.environmentId, t.threadId, t.terminalId), t]),
    ),
  };
}

function applyWorkspaceItem(deps: ContextTimelineHostDeps, item: WorkspaceItem, split = false): void {
  if (item.kind === "tab") {
    deps.openBrowserTab(item.uid, split);
  } else if (item.kind === "closed-tab") {
    deps.timeline.expectOpenUrlForTask(item.taskId, item.url);
    deps.openRawBrowserTab(item.url);
  } else if (item.kind === "agent") {
    deps.openAgentThread(item.environmentId, item.threadId, split);
  } else if (item.kind === "canvas") {
    deps.openCanvasBoard(item.boardId, split);
  } else if (item.kind === "terminal") {
    deps.openTerminal(
      {
        environmentId: item.environmentId,
        threadId: item.threadId,
        terminalId: item.terminalId,
        ...(item.cwd ? { cwd: item.cwd } : {}),
      },
      split,
    );
  } else {
    deps.openOutlinerThread(item.threadId, split);
  }
}

function restoreUnassignedWorkspace(deps: ContextTimelineHostDeps): void {
  deps.ensureStage();
  const layout = deps.timeline.state.unassignedLayout;
  if (layout) {
    const focused = findPaneById(layout.root, layout.focusedPaneId);
    if (focused) deps.syncBrowserTabForSurface(focused.surface);
    else deps.pruneSlots();
    return;
  }
  const firstUnassigned = deps.timeline.unassignedTabs(deps.getLiveTabs())[0];
  deps.timeline.ensureActiveLayout(
    firstUnassigned ? { kind: "browser", tabUid: firstUnassigned.uid } : { kind: "picker" },
  );
  const focused = deps.timeline.focusedPane;
  if (focused) deps.syncBrowserTabForSurface(focused.surface);
  else deps.pruneSlots();
}

function restoreTaskWorkspace(deps: ContextTimelineHostDeps, taskId: string): void {
  deps.timeline.switchTask(taskId);
  deps.ensureStage();
  deps.pruneSlots();
  const task = deps.timeline.state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  if (task.layout && !isBarePickerLayout(task.layout)) {
    const focused = findPaneById(task.layout.root, task.layout.focusedPaneId);
    if (focused) deps.syncBrowserTabForSurface(focused.surface);
    return;
  }
  const target = restoreTargetForTask(task, buildLookup(deps));
  if (target) applyWorkspaceItem(deps, target);
  else {
    deps.timeline.ensureActiveLayout({ kind: "picker" });
    deps.pruneSlots();
  }
}

function promoteOutlinerNode(deps: ContextTimelineHostDeps, thread: OutlinerThreadOption): void {
  const task = deps.timeline.promoteOutlinerThread({ threadId: thread.id, title: thread.title }, true);
  deps.ensureStage();
  deps.pruneSlots();
  if (task.layout) {
    const focused = findPaneById(task.layout.root, task.layout.focusedPaneId);
    if (focused) deps.syncBrowserTabForSurface(focused.surface);
    return;
  }
  deps.openOutlinerThread(thread.id);
}

function createTaskWithStage(deps: ContextTimelineHostDeps, name: string): TimelineTask | null {
  const created = deps.timeline.createTask(name);
  if (!created) return null;
  deps.ensureStage();
  deps.pruneSlots();
  return created;
}

function deleteTaskWithSync(deps: ContextTimelineHostDeps, taskId: string): void {
  const wasActive = deps.timeline.state.activeTaskId;
  deps.timeline.deleteTask(taskId);
  if (wasActive !== deps.timeline.state.activeTaskId) restoreUnassignedWorkspace(deps);
  else deps.pruneSlots();
}

async function createOutlinerNote(deps: ContextTimelineHostDeps, taskId: string, name: string): Promise<void> {
  await outlinerStore.init();
  const id = await createOutlinerThread(name);
  deps.timeline.linkOutlinerThread(taskId, { threadId: id, title: name });
  deps.openOutlinerThread(id, true);
}

async function createCanvasForTaskId(deps: ContextTimelineHostDeps, taskId: string, title: string): Promise<void> {
  const created = await deps.createCanvasBoard(title);
  if (!created) return;
  deps.timeline.linkCanvasBoard(taskId, { boardId: created.id, title: created.title });
  deps.openCanvasBoard(created.id, true);
}

/** Single authoritative surface-rename propagator: writes back to the owning backend/store and syncs cached titles. */
async function renameSurfaceAtSource(
  deps: ContextTimelineHostDeps,
  surface: PaneSurface,
  title: string,
): Promise<void> {
  const trimmed = title.trim();
  if (surface.kind === "terminal") {
    deps.timeline.updateSurfaceTitle(surface, trimmed);
    return;
  }
  if (!trimmed) return;
  if (surface.kind === "agent") {
    deps.timeline.updateSurfaceTitle(surface, trimmed);
    await renameAgentThread(surface.environmentId, surface.threadId, trimmed).catch(() => undefined);
    return;
  }
  if (surface.kind === "outliner") {
    await outlinerStore.init();
    const entry = outlinerStore.model.get(surface.threadId);
    if (!entry) return;
    if (await renameThreadEntry(entry, trimmed)) {
      deps.timeline.updateSurfaceTitle(surface, trimmed);
    }
    return;
  }
  if (surface.kind === "canvas") {
    deps.timeline.updateSurfaceTitle(surface, trimmed);
    await deps.renameCanvasBoard(surface.boardId, trimmed);
  }
}

async function createTerminalForTaskId(
  deps: ContextTimelineHostDeps,
  taskId: string,
  target?: TerminalLaunchTarget,
): Promise<void> {
  const task = deps.timeline.state.tasks.find((t) => t.id === taskId) ?? null;
  const opened = await createWorkspaceTerminal({
    task,
    layout: task?.layout,
    target,
    agentThreads: deps.getAgentThreads(),
    terminals: deps.getTerminals(),
  });
  if (!opened) return;
  deps.timeline.linkTerminal(taskId, opened);
  deps.openTerminal(
    { environmentId: opened.environmentId, threadId: opened.threadId, terminalId: opened.terminalId, cwd: opened.cwd },
    true,
    taskId,
  );
}

/** Coordinates workspace restoration, multiplexer surface actions, and Cmd+T palette routing. */
export function createContextTimelineHost(deps: ContextTimelineHostDeps): ContextTimelineHost {
  const { timeline } = deps;
  const mru = new TimelineMruController();
  const createTaskAndOpen = (name: string): TimelineTask | null => createTaskWithStage(deps, name);
  const switchTaskAndRestore = (taskId: string): void => restoreTaskWorkspace(deps, taskId);
  const promoteOutlinerTask = (thread: OutlinerThreadOption): void => promoteOutlinerNode(deps, thread);

  const stepTasks = (delta: -1 | 1): boolean => mru.stepTasks(delta, timeline.tasksMru);

  const handleOptionCycle = (phase: CyclePhase, currentWorkspaceKey: string | null): void => {
    const active = timeline.activeTask;
    const items = active
      ? orderWorkspaceItems(active, buildLookup(deps), currentWorkspaceKey)
      : orderUnassignedWorkspaceItems(timeline.state, deps.getLiveTabs(), deps.getAgentThreads(), currentWorkspaceKey);
    mru.handleOptionWorkspaceCycle(phase, active, items, (item, split) => applyWorkspaceItem(deps, item, split));
  };

  const palette = createTimelinePaletteBridge({
    timeline,
    getOutlinerThreads: deps.getOutlinerThreads,
    ...(deps.getHiddenOutlinerThreads ? { getHiddenOutlinerThreads: deps.getHiddenOutlinerThreads } : {}),
    onCreateTask: createTaskAndOpen,
    onSwitchTask: switchTaskAndRestore,
    onPromoteOutlinerTask: promoteOutlinerTask,
    onOpenOutlinerNote: (threadId, split) => deps.openOutlinerThread(threadId, split),
    onOpenRawTab: deps.openRawBrowserTab,
    onOpenUnassignedTab: deps.openUnassignedBrowserTab,
    ...(deps.onToggleTaskBrowserSession ? { onToggleTaskBrowserSession: deps.onToggleTaskBrowserSession } : {}),
    ...(deps.onClearTaskBrowserData ? { onClearTaskBrowserData: deps.onClearTaskBrowserData } : {}),
  });

  return {
    mru,
    get overlayOpen() {
      return mru.taskOpen || mru.workspaceOpen;
    },
    palette,
    stepTasks,
    handleOptionCycle,
    createTaskAndOpen,
    switchTaskAndRestore,
    pauseTaskAndRestore: () => {
      timeline.pauseTask();
      restoreUnassignedWorkspace(deps);
    },
    deleteTaskAndSync: (taskId) => deleteTaskWithSync(deps, taskId),
    moveSurfaceAndSync: (req) => {
      timeline.moveSurfaceBetweenTasks(req);
      deps.pruneSlots();
    },
    unsplitGroupAndSync: (taskId, memberKey) => {
      timeline.unsplitGroup(taskId, memberKey);
      deps.pruneSlots();
    },
    focusSplitGroupAndSync: (taskId, groupKey) => {
      if (timeline.state.activeTaskId !== taskId) timeline.switchTask(taskId);
      timeline.focusSplitGroup(taskId, groupKey);
      deps.ensureStage();
      deps.pruneSlots();
      const focused = timeline.focusedPane;
      if (focused) deps.syncBrowserTabForSurface(focused.surface);
    },
    restoreClosedLinkAndSync: (taskId, item, split = false) => {
      if (!split && timeline.state.activeTaskId !== taskId) {
        timeline.switchTask(taskId);
        deps.pruneSlots();
      }
      const targetId = split ? (timeline.state.activeTaskId ?? taskId) : taskId;
      timeline.restoreClosedLink(targetId, item);
      if (item.kind === "agent") deps.openAgentThread(item.environmentId, item.threadId, split);
      else if (item.kind === "canvas") deps.openCanvasBoard(item.boardId, split);
      else deps.openOutlinerThread(item.threadId, split);
    },
    promoteOutlinerTask,
    createOutlinerForTask: (taskId, name) => createOutlinerNote(deps, taskId, name),
    createCanvasForTask: (taskId, title) => createCanvasForTaskId(deps, taskId, title),
    renameSurface: (surface, title) => renameSurfaceAtSource(deps, surface, title),
    createTerminalForTask: (taskId, target) => createTerminalForTaskId(deps, taskId, target),
    selectWorkspaceItem: (item, split = false) => applyWorkspaceItem(deps, item, split),
    recordBrowserTabFocus: (uid) => timeline.recordItemFocus(tabWorkspaceKey(uid)),
    recordAgentFocus: (environmentId, threadId) => timeline.recordItemFocus(agentWorkspaceKey(environmentId, threadId)),
    recordOutlinerFocus: (threadId) => timeline.recordItemFocus(outlinerWorkspaceKey(threadId), threadId),
    recordCanvasFocus: (boardId) => timeline.recordItemFocus(canvasWorkspaceKey(boardId)),
  };
}
