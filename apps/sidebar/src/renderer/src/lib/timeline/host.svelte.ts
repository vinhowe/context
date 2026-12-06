import type { AgentThreadSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { Id } from "$shared/model";
import { newThread as createOutlinerThread } from "../actions";
import { store as outlinerStore } from "../store.svelte";
import { TimelineMruController } from "./mru-controller.svelte";
import { createTimelinePaletteBridge, type TimelinePaletteBridge } from "./palette.svelte";
import type { TimelineStore } from "./store.svelte";
import { agentLinkKey, type OutlinerThreadOption } from "./types";
import {
  agentWorkspaceKey,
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
  readonly openBrowserTab: (id: number) => void;
  readonly openRawBrowserTab: (url?: string) => void;
  readonly openAgentThread: (environmentId: string, threadId: string) => void;
  readonly openDockThread: (threadId: Id) => void;
}

export interface ContextTimelineHost {
  readonly mru: TimelineMruController;
  readonly overlayOpen: boolean;
  readonly palette: TimelinePaletteBridge;
  readonly stepWorkspace: (delta: -1 | 1, currentWorkspaceKey: string | null) => boolean;
  readonly switchTaskAndRestore: (taskId: string) => void;
  readonly promoteOutlinerTask: (thread: OutlinerThreadOption) => void;
  readonly createOutlinerForTask: (taskId: string, name: string) => Promise<void>;
  readonly selectWorkspaceItem: (item: WorkspaceItem) => void;
  readonly recordBrowserTabFocus: (id: number) => void;
  readonly recordAgentFocus: (environmentId: string, threadId: string) => void;
  readonly recordOutlinerFocus: (threadId: string) => void;
}

function buildLookup(deps: ContextTimelineHostDeps): WorkspaceLookup {
  return {
    liveTabsByUid: new Map(deps.getLiveTabs().map((t) => [t.uid, t])),
    agentsByKey: new Map(deps.getAgentThreads().map((a) => [agentLinkKey(a.environmentId, a.threadId), a])),
    outlinerById: new Map(deps.getOutlinerThreads().map((o) => [o.id, o])),
  };
}

function applyWorkspaceItem(deps: ContextTimelineHostDeps, item: WorkspaceItem): void {
  if (item.kind === "tab") {
    deps.openBrowserTab(item.tabId);
    deps.timeline.recordItemFocus(item.key);
  } else if (item.kind === "closed-tab") {
    deps.timeline.expectOpenUrlForTask(item.taskId, item.url);
    deps.openRawBrowserTab(item.url);
  } else if (item.kind === "agent") {
    deps.openAgentThread(item.environmentId, item.threadId);
    deps.timeline.recordItemFocus(item.key);
  } else {
    deps.openDockThread(item.threadId);
    deps.timeline.recordItemFocus(item.key, item.threadId);
  }
}

/** Coordinates task workspace restoration, lazy outliner creation, and Cmd+T palette routing. */
export function createContextTimelineHost(deps: ContextTimelineHostDeps): ContextTimelineHost {
  const { timeline } = deps;
  const mru = new TimelineMruController();
  const selectWorkspaceItem = (item: WorkspaceItem): void => applyWorkspaceItem(deps, item);

  const stepWorkspace = (delta: -1 | 1, currentWorkspaceKey: string | null): boolean => {
    const active = timeline.activeTask;
    const items = active
      ? orderWorkspaceItems(active, buildLookup(deps), currentWorkspaceKey)
      : orderUnassignedWorkspaceItems(timeline.state, deps.getLiveTabs(), deps.getAgentThreads(), currentWorkspaceKey);
    return mru.stepWorkspace(delta, active, items);
  };

  const switchTaskAndRestore = (taskId: string): void => {
    timeline.switchTask(taskId);
    const task = timeline.state.tasks.find((t) => t.id === taskId);
    if (!task) return;
    const target = restoreTargetForTask(task, buildLookup(deps));
    if (target) selectWorkspaceItem(target);
    const outlinerId = task.lastOutlinerThreadId ?? task.outlinerThreads[0]?.threadId;
    if (outlinerId && timeline.dockOpen) deps.openDockThread(outlinerId);
  };

  const promoteOutlinerTask = (thread: OutlinerThreadOption): void => {
    const task = timeline.promoteOutlinerThread({ threadId: thread.id, title: thread.title }, true);
    deps.openDockThread(thread.id);
    const target = restoreTargetForTask(task, buildLookup(deps));
    if (target && target.kind !== "outliner") selectWorkspaceItem(target);
  };

  const createOutlinerForTask = async (taskId: string, name: string): Promise<void> => {
    await outlinerStore.init();
    const id = await createOutlinerThread(name);
    timeline.toggleOutlinerThread(taskId, { threadId: id, title: name });
    deps.openDockThread(id);
    timeline.recordItemFocus(outlinerWorkspaceKey(id), id);
  };

  const palette = createTimelinePaletteBridge({
    timeline,
    getOutlinerThreads: deps.getOutlinerThreads,
    onSwitchTask: switchTaskAndRestore,
    onPromoteOutlinerTask: promoteOutlinerTask,
    onOpenOutlinerNote: (threadId) => deps.openDockThread(threadId),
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
    selectWorkspaceItem,
    recordBrowserTabFocus: (id) => {
      const tab = deps.getLiveTabs().find((t) => t.id === id);
      if (tab) timeline.recordItemFocus(tabWorkspaceKey(tab.uid));
    },
    recordAgentFocus: (environmentId, threadId) => timeline.recordItemFocus(agentWorkspaceKey(environmentId, threadId)),
    recordOutlinerFocus: (threadId) => timeline.recordItemFocus(outlinerWorkspaceKey(threadId), threadId),
  };
}
