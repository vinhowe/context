// Flat-projected outliner tree model for the Context "All" sidebar view:
// - Sections (depth 0): tabs, agents (machines -> projects -> threads), terminals, in-play canvas, in-play notes
// - Machines, projects, and threads sorted by recency; projects stay expanded unless manually collapsed
// - Per-project thread preview cap (6, keeping pinned/running/open visible) with inline "N more" / "show less"
// - In-play window (open in stage, linked to any task, or updated within 24h) for unbounded Canvas & Notes stores
import type {
  AgentSidebarMachineSummary,
  AgentSidebarProjectSummary,
  AgentSidebarThreadSummary,
  AgentTerminalSummary,
} from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { CanvasBoardOption, OutlinerThreadOption, TimelineTask } from "./types";
import {
  agentWorkspaceKey,
  canvasWorkspaceKey,
  outlinerWorkspaceKey,
  tabWorkspaceKey,
  terminalWorkspaceKey,
} from "./workspace";

export const AGENT_PROJECT_PREVIEW_COUNT = 6;
const IN_PLAY_PREVIEW_COUNT = 6;
export const IN_PLAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const ALL_COLLAPSED_STORAGE_KEY = "context:all-sidebar:collapsed:v1";

export type AllSectionKind = "tabs" | "agents" | "terminals" | "canvas" | "notes";

export type AllSidebarRow =
  | {
      readonly kind: "section";
      readonly id: string;
      readonly depth: 0;
      readonly section: AllSectionKind;
      readonly count: number;
      readonly expanded: boolean;
      readonly hasChildren: boolean;
    }
  | {
      readonly kind: "tab";
      readonly id: string;
      readonly depth: 1;
      readonly parentId: string;
      readonly tab: BrowserTabSummary;
      readonly surfaceKey: string;
    }
  | {
      readonly kind: "agent-machine";
      readonly id: string;
      readonly depth: 1;
      readonly parentId: string;
      readonly machine: AgentSidebarMachineSummary;
      readonly expanded: boolean;
      readonly threadCount: number;
      readonly hasChildren: boolean;
    }
  | {
      readonly kind: "agent-project";
      readonly id: string;
      readonly depth: 2;
      readonly parentId: string;
      readonly project: AgentSidebarProjectSummary;
      readonly expanded: boolean;
      readonly hasChildren: boolean;
    }
  | {
      readonly kind: "agent-thread";
      readonly id: string;
      readonly depth: 3 | 4;
      readonly parentId: string;
      readonly thread: AgentSidebarThreadSummary;
      readonly surfaceKey: string;
    }
  | {
      readonly kind: "agent-more";
      readonly id: string;
      readonly depth: 3;
      readonly parentId: string;
      readonly projectKey: string;
      readonly hiddenCount: number;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "agent-archived-toggle";
      readonly id: string;
      readonly depth: 3;
      readonly parentId: string;
      readonly projectKey: string;
      readonly count: number;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "terminal";
      readonly id: string;
      readonly depth: 1;
      readonly parentId: string;
      readonly terminal: AgentTerminalSummary;
      readonly surfaceKey: string;
    }
  | {
      readonly kind: "canvas";
      readonly id: string;
      readonly depth: 1;
      readonly parentId: string;
      readonly board: CanvasBoardOption;
      readonly surfaceKey: string;
    }
  | {
      readonly kind: "outliner";
      readonly id: string;
      readonly depth: 1;
      readonly parentId: string;
      readonly thread: OutlinerThreadOption;
      readonly surfaceKey: string;
    }
  | {
      readonly kind: "section-more";
      readonly id: string;
      readonly depth: 1;
      readonly parentId: string;
      readonly section: "canvas" | "notes";
      readonly hiddenCount: number;
      readonly expanded: boolean;
    };

export const allSectionRowId = (section: AllSectionKind): string => `all:sec:${section}`;
export const allMachineRowId = (environmentId: string): string => `all:machine:${environmentId}`;
export const allProjectRowId = (projectKey: string): string => `all:project:${projectKey}`;
export const allThreadRowId = (environmentId: string, threadId: string): string =>
  `all:thread:${environmentId}/${threadId}`;
export const allProjectMoreRowId = (projectKey: string): string => `all:more:${projectKey}`;
const allProjectArchivedRowId = (projectKey: string): string => `all:archived:${projectKey}`;
const allTabRowId = (tabUid: string): string => `all:tab:${tabUid}`;
const allTerminalRowId = (key: string): string => `all:terminal:${key}`;
const allCanvasRowId = (boardId: string): string => `all:canvas:${boardId}`;
const allOutlinerRowId = (threadId: string): string => `all:outliner:${threadId}`;
const allSectionMoreRowId = (section: "canvas" | "notes"): string => `all:sec-more:${section}`;

function isActiveAgentStatus(status: string): boolean {
  return (
    status === "working" ||
    status === "preparing" ||
    status === "waiting" ||
    status === "input" ||
    status === "approval" ||
    status === "request" ||
    status === "done" ||
    status === "failed" ||
    status === "plan_ready" ||
    status === "limited" ||
    status === "running" ||
    status === "starting" ||
    status === "queued"
  );
}

/**
 * Compute visible active threads for a project under the preview cap.
 * Always retains pinned threads, active/waiting threads, and any currently visible stage threads
 * without reordering the recency-sorted list.
 */
export function selectProjectPreviewThreads(
  threads: readonly AgentSidebarThreadSummary[],
  visibleSurfaceKeys: ReadonlySet<string>,
  expanded: boolean,
  limit = AGENT_PROJECT_PREVIEW_COUNT,
): {
  readonly visible: readonly AgentSidebarThreadSummary[];
  readonly hiddenCount: number;
  readonly canCollapse: boolean;
} {
  const defaultIndices = new Set<number>();
  for (let i = 0; i < threads.length; i++) {
    const t = threads[i];
    if (!t) continue;
    if (
      i < limit ||
      t.pinned ||
      isActiveAgentStatus(t.status) ||
      visibleSurfaceKeys.has(agentWorkspaceKey(t.environmentId, t.threadId))
    ) {
      defaultIndices.add(i);
    }
  }
  const hiddenByDefault = threads.length - defaultIndices.size;
  if (expanded || hiddenByDefault <= 0) {
    return {
      visible: threads,
      hiddenCount: 0,
      canCollapse: expanded && hiddenByDefault > 0,
    };
  }
  const visible = threads.filter((_t, i) => defaultIndices.has(i));
  return {
    visible,
    hiddenCount: hiddenByDefault,
    canCollapse: false,
  };
}

export interface InPlayFilterOptions {
  readonly now: number;
  readonly visibleSurfaceKeys: ReadonlySet<string>;
  readonly taskLinkedIds: ReadonlySet<string>;
  readonly surfaceKeyOf: (id: string) => string;
  readonly windowMs?: number;
}

/** Filter and sort unbounded document stores (Canvas boards, Outliner threads) to those currently in play. */
export function selectInPlayItems<
  T extends { readonly id: string; readonly title: string; readonly updatedAtMs?: number },
>(items: readonly T[], opts: InPlayFilterOptions): readonly T[] {
  const windowMs = opts.windowMs ?? IN_PLAY_WINDOW_MS;
  const entries: {
    readonly item: T;
    readonly open: boolean;
    readonly linked: boolean;
    readonly updatedAtMs: number;
  }[] = [];
  for (const item of items) {
    const open = opts.visibleSurfaceKeys.has(opts.surfaceKeyOf(item.id));
    const linked = opts.taskLinkedIds.has(item.id);
    const updatedAtMs = item.updatedAtMs ?? 0;
    const recent = updatedAtMs > 0 && opts.now - updatedAtMs <= windowMs;
    if (!open && !linked && !recent) continue;
    entries.push({ item, open, linked, updatedAtMs });
  }
  entries.sort((a, b) => {
    if (a.open !== b.open) return a.open ? -1 : 1;
    if (a.linked !== b.linked) return a.linked ? -1 : 1;
    if (b.updatedAtMs !== a.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
    return a.item.title.localeCompare(b.item.title);
  });
  return entries.map((e) => e.item);
}

export interface AllSidebarProjectionInput {
  readonly liveTabs: readonly BrowserTabSummary[];
  readonly agentSections: readonly AgentSidebarMachineSummary[];
  readonly terminals: readonly AgentTerminalSummary[];
  readonly canvasBoards: readonly CanvasBoardOption[];
  readonly outlinerThreads: readonly OutlinerThreadOption[];
  readonly tasks: readonly TimelineTask[];
  readonly visibleSurfaceKeys: ReadonlySet<string>;
  readonly now: number;
  readonly collapsedNodes: ReadonlySet<string>;
  readonly expandedMoreProjects: ReadonlySet<string>;
  readonly expandedArchivedProjects: ReadonlySet<string>;
  readonly expandedMoreSections: ReadonlySet<"canvas" | "notes">;
}

/** Project visible rows for the All sidebar in screen order so rendering and vim nav share one source of truth. */
export function buildAllSidebarRows(input: AllSidebarProjectionInput): readonly AllSidebarRow[] {
  const rows: AllSidebarRow[] = [];

  // 1. Tabs section (always shown; naturally bounded to live open tabs)
  const tabsSecId = allSectionRowId("tabs");
  const tabsExpanded = !input.collapsedNodes.has(tabsSecId);
  rows.push({
    kind: "section",
    id: tabsSecId,
    depth: 0,
    section: "tabs",
    count: input.liveTabs.length,
    expanded: tabsExpanded,
    hasChildren: input.liveTabs.length > 0,
  });
  if (tabsExpanded) {
    for (const tab of input.liveTabs) {
      rows.push({
        kind: "tab",
        id: allTabRowId(tab.uid),
        depth: 1,
        parentId: tabsSecId,
        tab,
        surfaceKey: tabWorkspaceKey(tab.uid),
      });
    }
  }

  // 2. Agents section (machines -> projects -> threads, all sorted by recency)
  const agentsSecId = allSectionRowId("agents");
  const agentsExpanded = !input.collapsedNodes.has(agentsSecId);
  const totalAgentThreads = input.agentSections.reduce(
    (sum, m) => sum + m.projects.reduce((pSum, p) => pSum + p.threads.length, 0),
    0,
  );
  rows.push({
    kind: "section",
    id: agentsSecId,
    depth: 0,
    section: "agents",
    count: totalAgentThreads,
    expanded: agentsExpanded,
    hasChildren: input.agentSections.length > 0,
  });
  if (agentsExpanded) {
    for (const machine of input.agentSections) {
      const mId = allMachineRowId(machine.environmentId);
      const mExpanded = !input.collapsedNodes.has(mId);
      const mThreadCount = machine.projects.reduce((sum, p) => sum + p.threads.length, 0);
      rows.push({
        kind: "agent-machine",
        id: mId,
        depth: 1,
        parentId: agentsSecId,
        machine,
        expanded: mExpanded,
        threadCount: mThreadCount,
        hasChildren: machine.projects.length > 0,
      });
      if (!mExpanded) continue;

      for (const project of machine.projects) {
        const pId = allProjectRowId(project.key);
        const hasChildren = project.threads.length > 0 || project.archivedThreads.length > 0;
        const pExpanded = !input.collapsedNodes.has(pId);
        rows.push({
          kind: "agent-project",
          id: pId,
          depth: 2,
          parentId: mId,
          project,
          expanded: pExpanded,
          hasChildren,
        });
        if (!pExpanded || !hasChildren) continue;

        const showAll = input.expandedMoreProjects.has(project.key);
        const preview = selectProjectPreviewThreads(project.threads, input.visibleSurfaceKeys, showAll);
        for (const thread of preview.visible) {
          rows.push({
            kind: "agent-thread",
            id: allThreadRowId(thread.environmentId, thread.threadId),
            depth: 3,
            parentId: pId,
            thread,
            surfaceKey: agentWorkspaceKey(thread.environmentId, thread.threadId),
          });
        }
        if (preview.hiddenCount > 0 || preview.canCollapse) {
          rows.push({
            kind: "agent-more",
            id: allProjectMoreRowId(project.key),
            depth: 3,
            parentId: pId,
            projectKey: project.key,
            hiddenCount: preview.hiddenCount,
            expanded: preview.canCollapse,
          });
        }
        if (project.archivedThreads.length > 0) {
          const archId = allProjectArchivedRowId(project.key);
          const archExpanded = input.expandedArchivedProjects.has(project.key);
          rows.push({
            kind: "agent-archived-toggle",
            id: archId,
            depth: 3,
            parentId: pId,
            projectKey: project.key,
            count: project.archivedThreads.length,
            expanded: archExpanded,
          });
          if (archExpanded) {
            for (const thread of project.archivedThreads) {
              rows.push({
                kind: "agent-thread",
                id: allThreadRowId(thread.environmentId, thread.threadId),
                depth: 4,
                parentId: archId,
                thread,
                surfaceKey: agentWorkspaceKey(thread.environmentId, thread.threadId),
              });
            }
          }
        }
      }
    }
  }

  // 3. Terminals section (live terminals only; hidden when empty)
  if (input.terminals.length > 0) {
    const termSecId = allSectionRowId("terminals");
    const termExpanded = !input.collapsedNodes.has(termSecId);
    rows.push({
      kind: "section",
      id: termSecId,
      depth: 0,
      section: "terminals",
      count: input.terminals.length,
      expanded: termExpanded,
      hasChildren: true,
    });
    if (termExpanded) {
      for (const terminal of input.terminals) {
        rows.push({
          kind: "terminal",
          id: allTerminalRowId(terminal.key),
          depth: 1,
          parentId: termSecId,
          terminal,
          surfaceKey: terminalWorkspaceKey(terminal.environmentId, terminal.threadId, terminal.terminalId),
        });
      }
    }
  }

  // 4. Canvas section (in-play window: open, linked to any task, or updated within 24h; hidden when empty)
  const taskCanvasIds = new Set<string>();
  const taskOutlinerIds = new Set<string>();
  for (const task of input.tasks) {
    for (const item of task.items) {
      if (item.kind === "canvas") taskCanvasIds.add(item.boardId);
      else if (item.kind === "outliner") taskOutlinerIds.add(item.threadId);
    }
  }

  const inPlayCanvas = selectInPlayItems(input.canvasBoards, {
    now: input.now,
    visibleSurfaceKeys: input.visibleSurfaceKeys,
    taskLinkedIds: taskCanvasIds,
    surfaceKeyOf: canvasWorkspaceKey,
  });
  if (inPlayCanvas.length > 0) {
    const secId = allSectionRowId("canvas");
    const secExpanded = !input.collapsedNodes.has(secId);
    rows.push({
      kind: "section",
      id: secId,
      depth: 0,
      section: "canvas",
      count: inPlayCanvas.length,
      expanded: secExpanded,
      hasChildren: true,
    });
    if (secExpanded) {
      const showAll = input.expandedMoreSections.has("canvas");
      const visible = showAll ? inPlayCanvas : inPlayCanvas.slice(0, IN_PLAY_PREVIEW_COUNT);
      const hiddenCount = inPlayCanvas.length - visible.length;
      for (const board of visible) {
        rows.push({
          kind: "canvas",
          id: allCanvasRowId(board.id),
          depth: 1,
          parentId: secId,
          board,
          surfaceKey: canvasWorkspaceKey(board.id),
        });
      }
      if (hiddenCount > 0 || (showAll && inPlayCanvas.length > IN_PLAY_PREVIEW_COUNT)) {
        rows.push({
          kind: "section-more",
          id: allSectionMoreRowId("canvas"),
          depth: 1,
          parentId: secId,
          section: "canvas",
          hiddenCount,
          expanded: showAll && inPlayCanvas.length > IN_PLAY_PREVIEW_COUNT,
        });
      }
    }
  }

  // 5. Notes / outliner section (in-play window; hidden when empty)
  const inPlayNotes = selectInPlayItems(input.outlinerThreads, {
    now: input.now,
    visibleSurfaceKeys: input.visibleSurfaceKeys,
    taskLinkedIds: taskOutlinerIds,
    surfaceKeyOf: outlinerWorkspaceKey,
  });
  if (inPlayNotes.length > 0) {
    const secId = allSectionRowId("notes");
    const secExpanded = !input.collapsedNodes.has(secId);
    rows.push({
      kind: "section",
      id: secId,
      depth: 0,
      section: "notes",
      count: inPlayNotes.length,
      expanded: secExpanded,
      hasChildren: true,
    });
    if (secExpanded) {
      const showAll = input.expandedMoreSections.has("notes");
      const visible = showAll ? inPlayNotes : inPlayNotes.slice(0, IN_PLAY_PREVIEW_COUNT);
      const hiddenCount = inPlayNotes.length - visible.length;
      for (const thread of visible) {
        rows.push({
          kind: "outliner",
          id: allOutlinerRowId(thread.id),
          depth: 1,
          parentId: secId,
          thread,
          surfaceKey: outlinerWorkspaceKey(thread.id),
        });
      }
      if (hiddenCount > 0 || (showAll && inPlayNotes.length > IN_PLAY_PREVIEW_COUNT)) {
        rows.push({
          kind: "section-more",
          id: allSectionMoreRowId("notes"),
          depth: 1,
          parentId: secId,
          section: "notes",
          hiddenCount,
          expanded: showAll && inPlayNotes.length > IN_PLAY_PREVIEW_COUNT,
        });
      }
    }
  }

  return rows;
}

/** Pick the best initial cursor row id when focusing the All sidebar (currently focused surface -> first row). */
export function defaultAllCursorRowId(rows: readonly AllSidebarRow[], focusedSurfaceKey: string | null): string | null {
  if (focusedSurfaceKey) {
    const match = rows.find((r) => "surfaceKey" in r && r.surfaceKey === focusedSurfaceKey);
    if (match) return match.id;
  }
  return rows[0]?.id ?? null;
}

/** Load manually collapsed All-sidebar node ids from localStorage. */
export function loadCollapsedAllNodes(): string[] {
  try {
    const raw = localStorage.getItem(ALL_COLLAPSED_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** Persist manually collapsed All-sidebar node ids to localStorage. */
export function saveCollapsedAllNodes(ids: Iterable<string>): void {
  try {
    localStorage.setItem(ALL_COLLAPSED_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // Ignore storage quota / private-mode errors.
  }
}
