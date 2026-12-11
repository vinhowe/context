import type { AgentThreadSummary } from "@context/agents";
import type { CanvasHostConfig } from "@context/canvas-web/host";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { BrowserStore } from "../browser/browser.svelte";
import type { BrowserPaneSlotRegistry } from "../browser/pane-slots";
import type { CanvasPaletteBridge } from "../canvas-palette-provider";
import type { TimelineStore } from "./store.svelte";
import {
  agentLinkKey,
  type CanvasBoardOption,
  type OutlinerThreadOption,
  type PaneSurface,
  type TimelineTask,
} from "./types";

export interface PaneMeta {
  readonly icon: "globe" | "bot" | "pen" | "list-tree" | "layout-grid";
  readonly title: string;
  readonly subtitle: string;
}

interface PaneInfoLookup {
  readonly browserTab: BrowserTabSummary | null;
  readonly agentInfo: AgentThreadSummary | null;
  readonly canvasInfo: CanvasBoardOption | null;
  readonly outlinerInfo: OutlinerThreadOption | null;
}

function describeBrowser(tab: BrowserTabSummary | null): PaneMeta {
  const title = tab && tab.title.length > 0 ? tab.title : tab && tab.url.length > 0 ? tab.url : "Browser";
  return { icon: "globe", title, subtitle: tab?.url ?? "" };
}

function describeAgent(threadId: string, info: AgentThreadSummary | null): PaneMeta {
  const subtitle = info ? `${info.projectName}, ${info.machineLabel}` : "";
  return { icon: "bot", title: info?.title ?? threadId, subtitle };
}

export function describePaneSurface(surface: PaneSurface, info: PaneInfoLookup): PaneMeta {
  if (surface.kind === "browser") return describeBrowser(info.browserTab);
  if (surface.kind === "agent") return describeAgent(surface.threadId, info.agentInfo);
  if (surface.kind === "canvas") {
    return { icon: "pen", title: info.canvasInfo?.title ?? surface.boardId, subtitle: "Canvas" };
  }
  if (surface.kind === "outliner") {
    return { icon: "list-tree", title: info.outlinerInfo?.title ?? surface.threadId, subtitle: "Outliner" };
  }
  return { icon: "layout-grid", title: "Pick a surface", subtitle: "" };
}

export interface SurfaceTitleLists {
  readonly liveTabs: readonly BrowserTabSummary[];
  readonly agentThreads: readonly AgentThreadSummary[];
  readonly canvasBoards: readonly CanvasBoardOption[];
  readonly outlinerThreads: readonly OutlinerThreadOption[];
}

function findAgentInfo(
  list: readonly AgentThreadSummary[],
  environmentId: string,
  threadId: string,
): AgentThreadSummary | null {
  return list.find((a) => a.environmentId === environmentId && a.threadId === threadId) ?? null;
}

export function resolveSurfaceTitleFromLists(surface: PaneSurface, lists: SurfaceTitleLists): string {
  if (surface.kind === "browser") {
    return describeBrowser(lists.liveTabs.find((t) => t.uid === surface.tabUid) ?? null).title;
  }
  if (surface.kind === "agent") {
    return describeAgent(surface.threadId, findAgentInfo(lists.agentThreads, surface.environmentId, surface.threadId))
      .title;
  }
  if (surface.kind === "canvas")
    return lists.canvasBoards.find((b) => b.id === surface.boardId)?.title ?? surface.boardId;
  if (surface.kind === "outliner")
    return lists.outlinerThreads.find((o) => o.id === surface.threadId)?.title ?? surface.threadId;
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
  readonly getCanvasHostConfig: (boardId: string) => CanvasHostConfig;
  readonly isStoreReady: () => boolean;
  readonly getPrimaryCanvasPaneId: () => string | null;
  readonly getPrimaryOutlinerPaneId: () => string | null;
  readonly onOpenExtensions: () => void;
  readonly onNewBrowserTabForPane: (paneId: string, url?: string, split?: boolean) => void;
  readonly onReopenBrowserTab: () => void;
  readonly onCloseBrowserTab: (uid: string) => void;
  readonly onPickSurfaceForPane: (paneId: string, surface: PaneSurface, title: string, split?: boolean) => void;
  readonly onLinkSurfaceToActiveTask: (surface: PaneSurface, title: string) => void;
  readonly onCreateOutlinerForPane: (paneId: string, name: string) => Promise<void>;
  readonly onCreateCanvasForPane: (paneId: string, title: string) => Promise<void>;
  readonly onSplitDraggingChange: (dragging: boolean) => void;
}
