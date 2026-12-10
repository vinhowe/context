import type { AgentThreadSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { Id } from "$shared/model";
import { newThread as createOutlinerThread } from "../actions";
import { store as outlinerStore } from "../store.svelte";
import { findPaneById } from "./layout";
import { TimelineMruController } from "./mru-controller.svelte";
import { createTimelinePaletteBridge, type TimelinePaletteBridge } from "./palette.svelte";
import type { TimelineStore } from "./store.svelte";
import { agentLinkKey, type CanvasBoardOption, type OutlinerThreadOption, type PaneSurface } from "./types";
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
  readonly getCanvasBoards: () => readonly CanvasBoardOption[];
  readonly openBrowserTab: (id: number, split?: boolean) => void;
  readonly openRawBrowserTab: (url?: string) => void;
  readonly openAgentThread: (environmentId: string, threadId: string, split?: boolean) => void;
  readonly openOutlinerThread: (threadId: Id, split?: boolean) => void;
  readonly openCanvasBoard: (boardId: string, split?: boolean) => void;
  readonly createCanvasBoard: (title: string) => Promise<CanvasBoardOption | null>;
  readonly ensureStage: () => void;
  readonly syncBrowserTabForSurface: (surface: PaneSurface) => void;
}

export interface ContextTimelineHost {
  readonly mru: TimelineMruController;
  readonly overlayOpen: boolean;
  readonly palette: TimelinePaletteBridge;
  readonly stepWorkspace: (delta: -1 | 1, currentWorkspaceKey: string | null) => boolean;
  readonly switchTaskAndRestore: (taskId: string) => void;
  readonly promoteOutlinerTask: (thread: OutlinerThreadOption) => void;
  readonly createOutlinerForTask: (taskId: string, name: string) => Promise<void>;
  readonly createCanvasForTask: (taskId: string, title: string) => Promise<void>;
  readonly selectWorkspaceItem: (item: WorkspaceItem) => void;
  readonly recordBrowserTabFocus: (id: number) => void;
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
  };
}

function applyWorkspaceItem(deps: ContextTimelineHostDeps, item: WorkspaceItem): void {
  if (item.kind === "tab") {
    deps.openBrowserTab(item.tabId);
  } else if (item.kind === "closed-tab") {
    deps.timeline.expectOpenUrlForTask(item.taskId, item.url);
    deps.openRawBrowserTab(item.url);
  } else if (item.kind === "agent") {
    deps.openAgentThread(item.environmentId, item.threadId);
  } else if (item.kind === "canvas") {
    deps.openCanvasBoard(item.boardId);
  } else {
    deps.openOutlinerThread(item.threadId);
  }
}

function restoreTaskWorkspace(deps: ContextTimelineHostDeps, taskId: string): void {
  deps.timeline.switchTask(taskId);
  deps.ensureStage();
  const task = deps.timeline.state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  if (task.layout) {
    const focused = findPaneById(task.layout.root, task.layout.focusedPaneId);
    if (focused) deps.syncBrowserTabForSurface(focused.surface);
    return;
  }
  const target = restoreTargetForTask(task, buildLookup(deps));
  if (target) applyWorkspaceItem(deps, target);
  else deps.timeline.openSurface({ kind: "picker" });
}

function promoteOutlinerNode(deps: ContextTimelineHostDeps, thread: OutlinerThreadOption): void {
  const task = deps.timeline.promoteOutlinerThread({ threadId: thread.id, title: thread.title }, true);
  if (task.layout) {
    const focused = findPaneById(task.layout.root, task.layout.focusedPaneId);
    if (focused) deps.syncBrowserTabForSurface(focused.surface);
    return;
  }
  deps.openOutlinerThread(thread.id);
}

/** Coordinates workspace restoration, multiplexer surface actions, and Cmd+T palette routing. */
export function createContextTimelineHost(deps: ContextTimelineHostDeps): ContextTimelineHost {
  const { timeline } = deps;
  const mru = new TimelineMruController();
  const selectWorkspaceItem = (item: WorkspaceItem): void => applyWorkspaceItem(deps, item);
  const switchTaskAndRestore = (taskId: string): void => restoreTaskWorkspace(deps, taskId);
  const promoteOutlinerTask = (thread: OutlinerThreadOption): void => promoteOutlinerNode(deps, thread);

  const stepWorkspace = (delta: -1 | 1, currentWorkspaceKey: string | null): boolean => {
    const active = timeline.activeTask;
    const items = active
      ? orderWorkspaceItems(active, buildLookup(deps), currentWorkspaceKey)
      : orderUnassignedWorkspaceItems(timeline.state, deps.getLiveTabs(), deps.getAgentThreads(), currentWorkspaceKey);
    return mru.stepWorkspace(delta, active, items);
  };

  const createOutlinerForTask = async (taskId: string, name: string): Promise<void> => {
    await outlinerStore.init();
    const id = await createOutlinerThread(name);
    timeline.linkOutlinerThread(taskId, { threadId: id, title: name });
    deps.openOutlinerThread(id, true);
  };

  const createCanvasForTask = async (taskId: string, title: string): Promise<void> => {
    const created = await deps.createCanvasBoard(title);
    if (!created) return;
    timeline.linkCanvasBoard(taskId, { boardId: created.id, title: created.title });
    deps.openCanvasBoard(created.id, true);
  };

  const palette = createTimelinePaletteBridge({
    timeline,
    getOutlinerThreads: deps.getOutlinerThreads,
    onSwitchTask: switchTaskAndRestore,
    onPromoteOutlinerTask: promoteOutlinerTask,
    onOpenOutlinerNote: (threadId) => deps.openOutlinerThread(threadId),
    onOpenRawTab: deps.openRawBrowserTab,
  });

  return {
    mru,
    get overlayOpen() {
      return mru.taskOpen || mru.workspaceOpen;
    },
    palette,
    stepWorkspace,
    switchTaskAndRestore,
    promoteOutlinerTask,
    createOutlinerForTask,
    createCanvasForTask,
    selectWorkspaceItem,
    recordBrowserTabFocus: (id) => {
      const tab = deps.getLiveTabs().find((t) => t.id === id);
      if (tab) timeline.recordItemFocus(tabWorkspaceKey(tab.uid));
    },
    recordAgentFocus: (environmentId, threadId) => timeline.recordItemFocus(agentWorkspaceKey(environmentId, threadId)),
    recordOutlinerFocus: (threadId) => timeline.recordItemFocus(outlinerWorkspaceKey(threadId), threadId),
    recordCanvasFocus: (boardId) => timeline.recordItemFocus(canvasWorkspaceKey(boardId)),
  };
}
