import type { AgentTerminalSummary, AgentThreadSummary } from "@context/agents";
import type { CanvasHostConfig } from "@context/canvas-web/host";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import { newThread as createOutlinerThread } from "../actions";
import type { BrowserStore } from "../browser/browser.svelte";
import type { BrowserPaneSlotRegistry } from "../browser/pane-slots";
import type { CanvasBoardsStore } from "../canvas-boards.svelte";
import type { CanvasPaletteBridge } from "../canvas-palette-provider";
import { store as outlinerStore } from "../store.svelte";
import { pruneSlotsForLayout } from "./browser-bridge";
import type { TimelineStore } from "./store.svelte";
import { createWorkspaceTerminal, type TerminalLaunchTarget } from "./terminal-actions";
import { resolveDisplayTitle } from "./titles";
import {
  agentLinkKey,
  terminalLinkKey,
  type CanvasBoardOption,
  type OutlinerThreadOption,
  type PaneSurface,
  type TimelineTask,
} from "./types";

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

export interface SurfaceTitleLists {
  readonly liveTabs: readonly BrowserTabSummary[];
  readonly agentThreads: readonly AgentThreadSummary[];
  readonly canvasBoards: readonly CanvasBoardOption[];
  readonly outlinerThreads: readonly OutlinerThreadOption[];
  readonly terminals?: readonly AgentTerminalSummary[];
}

function findAgentInfo(
  list: readonly AgentThreadSummary[],
  environmentId: string,
  threadId: string,
): AgentThreadSummary | null {
  return list.find((a) => a.environmentId === environmentId && a.threadId === threadId) ?? null;
}

function findTerminalInfo(
  list: readonly AgentTerminalSummary[] | undefined,
  surface: Extract<PaneSurface, { kind: "terminal" }>,
): AgentTerminalSummary | null {
  if (!list) return null;
  const key = terminalLinkKey(surface.environmentId, surface.threadId, surface.terminalId);
  return list.find((t) => terminalLinkKey(t.environmentId, t.threadId, t.terminalId) === key) ?? null;
}

export function resolveSurfaceTitleFromLists(surface: PaneSurface, lists: SurfaceTitleLists): string {
  if (surface.kind === "browser") {
    return describeBrowser(lists.liveTabs.find((t) => t.uid === surface.tabUid) ?? null).title;
  }
  if (surface.kind === "agent") {
    return describeAgent(findAgentInfo(lists.agentThreads, surface.environmentId, surface.threadId)).title;
  }
  if (surface.kind === "canvas") {
    return resolveDisplayTitle(lists.canvasBoards.find((b) => b.id === surface.boardId)?.title, undefined, "Board");
  }
  if (surface.kind === "outliner") {
    return resolveDisplayTitle(lists.outlinerThreads.find((o) => o.id === surface.threadId)?.title, undefined, "Note");
  }
  if (surface.kind === "terminal") {
    return describeTerminal(surface, findTerminalInfo(lists.terminals, surface)).title;
  }
  return "";
}

export function isSurfaceLinkedToTask(task: TimelineTask, surface: PaneSurface): boolean {
  if (surface.kind === "browser") return task.tabUids.includes(surface.tabUid);
  if (surface.kind === "agent") {
    const key = agentLinkKey(surface.environmentId, surface.threadId);
    return task.agentThreads.some((a) => agentLinkKey(a.environmentId, a.threadId) === key);
  }
  if (surface.kind === "canvas") return task.canvasBoards.some((c) => c.boardId === surface.boardId);
  if (surface.kind === "outliner") return task.outlinerThreads.some((o) => o.threadId === surface.threadId);
  if (surface.kind === "terminal") {
    const key = terminalLinkKey(surface.environmentId, surface.threadId, surface.terminalId);
    return (task.terminals ?? []).some((t) => terminalLinkKey(t.environmentId, t.threadId, t.terminalId) === key);
  }
  return true;
}

export interface WorkspaceStageContext {
  readonly timeline: TimelineStore;
  readonly browserStore: BrowserStore;
  readonly slotRegistry: BrowserPaneSlotRegistry;
  readonly canvasPalette: CanvasPaletteBridge;
  readonly getAgentThreads: () => readonly AgentThreadSummary[];
  readonly getCanvasBoards: () => readonly CanvasBoardOption[];
  readonly getOutlinerThreads: () => readonly OutlinerThreadOption[];
  readonly getTerminals: () => readonly AgentTerminalSummary[];
  readonly getPickerLiveTabs?: () => readonly BrowserTabSummary[];
  readonly getPickerAgentThreads?: () => readonly AgentThreadSummary[];
  readonly getPickerCanvasBoards?: () => readonly CanvasBoardOption[];
  readonly getPickerTerminals?: () => readonly AgentTerminalSummary[];
  readonly getCanvasHostConfig: (boardId: string) => CanvasHostConfig;
  readonly isStoreReady: () => boolean;
  readonly getPrimaryCanvasPaneId: () => string | null;
  readonly getPrimaryOutlinerPaneId: () => string | null;
  readonly onOpenExtensions: () => void;
  readonly onNewBrowserTabForPane: (paneId: string, url?: string, split?: boolean) => void;
  readonly onPickSurfaceForPane: (paneId: string, surface: PaneSurface, title: string, split?: boolean) => void;
  readonly onLinkSurfaceToActiveTask: (surface: PaneSurface, title: string) => void;
  readonly onCreateOutlinerForPane: (paneId: string, name: string) => Promise<void>;
  readonly onCreateCanvasForPane: (paneId: string, title: string) => Promise<void>;
  readonly onCreateTerminalForPane: (paneId: string, target?: TerminalLaunchTarget) => Promise<void>;
  readonly onOpenTerminalUrl: (url: string) => void;
  readonly onSplitDraggingChange: (dragging: boolean) => void;
  readonly onOutlinerSecretChange?: (secret: boolean) => void;
  readonly onToggleTaskBrowserSession?: (taskId: string) => void;
  readonly onClearTaskBrowserData?: (taskId: string) => Promise<boolean>;
}

export function linkSurfaceToActiveTask(timeline: TimelineStore, surface: PaneSurface, title: string): void {
  const taskId = timeline.state.activeTaskId;
  if (!taskId) return;
  if (surface.kind === "browser") timeline.linkTab(taskId, surface.tabUid);
  else if (surface.kind === "agent") {
    timeline.linkAgentThread(taskId, { environmentId: surface.environmentId, threadId: surface.threadId, title });
  } else if (surface.kind === "canvas") {
    timeline.linkCanvasBoard(taskId, { boardId: surface.boardId, title });
  } else if (surface.kind === "outliner") {
    timeline.linkOutlinerThread(taskId, { threadId: surface.threadId, title });
  } else if (surface.kind === "terminal") {
    timeline.linkTerminal(taskId, {
      environmentId: surface.environmentId,
      threadId: surface.threadId,
      terminalId: surface.terminalId,
      ...(surface.cwd ? { cwd: surface.cwd } : {}),
      title,
    });
  }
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
  readonly getTerminals: () => readonly AgentTerminalSummary[];
  readonly getPickerLiveTabs?: () => readonly BrowserTabSummary[];
  readonly getPickerAgentThreads?: () => readonly AgentThreadSummary[];
  readonly getPickerCanvasBoards?: () => readonly CanvasBoardOption[];
  readonly getPickerTerminals?: () => readonly AgentTerminalSummary[];
  readonly getCanvasHostConfig: (boardId: string) => CanvasHostConfig;
  readonly isStoreReady: () => boolean;
  readonly getPrimaryCanvasPaneId: () => string | null;
  readonly getPrimaryOutlinerPaneId: () => string | null;
  readonly onSelectCanvasBoard: (boardId: string) => void;
  readonly onOpenExtensions: () => void;
  readonly onNewBrowserTabForPane: (paneId: string, url?: string, split?: boolean) => void;
  readonly onOpenTerminalUrl: (url: string) => void;
  readonly onSplitDraggingChange: (dragging: boolean) => void;
  readonly onOutlinerSecretChange?: (secret: boolean) => void;
  readonly onToggleTaskBrowserSession?: (taskId: string) => void;
  readonly onClearTaskBrowserData?: (taskId: string) => Promise<boolean>;
}

async function createOutlinerInPane(timeline: TimelineStore, paneId: string, name: string): Promise<void> {
  const targetTaskId = timeline.state.activeTaskId;
  await outlinerStore.init();
  const id = await createOutlinerThread(name);
  if (targetTaskId) timeline.linkOutlinerThread(targetTaskId, { threadId: id, title: name });
  if (timeline.state.activeTaskId === targetTaskId) {
    timeline.replacePaneSurface(paneId, { kind: "outliner", threadId: id });
  }
}

async function createCanvasInPane(
  timeline: TimelineStore,
  canvasBoardsStore: CanvasBoardsStore,
  paneId: string,
  title: string,
): Promise<void> {
  const targetTaskId = timeline.state.activeTaskId;
  const created = await canvasBoardsStore.createBoard(title);
  if (!created) return;
  if (targetTaskId) timeline.linkCanvasBoard(targetTaskId, { boardId: created.id, title: created.title });
  if (timeline.state.activeTaskId === targetTaskId) {
    timeline.replacePaneSurface(paneId, { kind: "canvas", boardId: created.id });
  }
}

async function createTerminalInPane(
  deps: StageContextDeps,
  paneId: string,
  target?: TerminalLaunchTarget,
): Promise<void> {
  const { timeline } = deps;
  const targetTaskId = timeline.state.activeTaskId;
  const opened = await createWorkspaceTerminal({
    task: timeline.activeTask,
    layout: timeline.activeLayout,
    paneId,
    target,
    agentThreads: deps.getAgentThreads(),
    terminals: deps.getTerminals(),
  });
  if (!opened) return;
  if (targetTaskId) timeline.linkTerminal(targetTaskId, opened);
  if (timeline.state.activeTaskId === targetTaskId) {
    timeline.replacePaneSurface(paneId, {
      kind: "terminal",
      environmentId: opened.environmentId,
      threadId: opened.threadId,
      terminalId: opened.terminalId,
      cwd: opened.cwd,
    });
  }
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
    getTerminals: deps.getTerminals,
    ...(deps.getPickerLiveTabs ? { getPickerLiveTabs: deps.getPickerLiveTabs } : {}),
    ...(deps.getPickerAgentThreads ? { getPickerAgentThreads: deps.getPickerAgentThreads } : {}),
    ...(deps.getPickerCanvasBoards ? { getPickerCanvasBoards: deps.getPickerCanvasBoards } : {}),
    ...(deps.getPickerTerminals ? { getPickerTerminals: deps.getPickerTerminals } : {}),
    getCanvasHostConfig: deps.getCanvasHostConfig,
    isStoreReady: deps.isStoreReady,
    getPrimaryCanvasPaneId: deps.getPrimaryCanvasPaneId,
    getPrimaryOutlinerPaneId: deps.getPrimaryOutlinerPaneId,
    onOpenExtensions: deps.onOpenExtensions,
    onNewBrowserTabForPane: deps.onNewBrowserTabForPane,
    onOpenTerminalUrl: deps.onOpenTerminalUrl,
    onPickSurfaceForPane: (paneId, surface, title, split = false) => {
      linkSurfaceToActiveTask(timeline, surface, title);
      if (split) timeline.openSurface(surface, "split-right");
      else timeline.replacePaneSurface(paneId, surface);
      pruneSlotsForLayout(timeline, deps.slotRegistry);
      if (surface.kind === "browser") browserStore.selectTab(surface.tabUid);
      else if (surface.kind === "canvas") deps.onSelectCanvasBoard(surface.boardId);
    },
    onLinkSurfaceToActiveTask: (surface, title) => linkSurfaceToActiveTask(timeline, surface, title),
    onCreateOutlinerForPane: (paneId, name) => createOutlinerInPane(timeline, paneId, name),
    onCreateCanvasForPane: (paneId, title) => createCanvasInPane(timeline, canvasBoardsStore, paneId, title),
    onCreateTerminalForPane: (paneId, target) => createTerminalInPane(deps, paneId, target),
    onSplitDraggingChange: deps.onSplitDraggingChange,
    ...(deps.onOutlinerSecretChange ? { onOutlinerSecretChange: deps.onOutlinerSecretChange } : {}),
    ...(deps.onToggleTaskBrowserSession ? { onToggleTaskBrowserSession: deps.onToggleTaskBrowserSession } : {}),
    ...(deps.onClearTaskBrowserData ? { onClearTaskBrowserData: deps.onClearTaskBrowserData } : {}),
  };
}
