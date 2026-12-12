import { describe, expect, it } from "vitest";
import type { AgentSidebarMachineSummary, AgentSidebarThreadSummary, AgentTerminalSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import {
  AGENT_PROJECT_PREVIEW_COUNT,
  IN_PLAY_WINDOW_MS,
  allMachineRowId,
  allProjectMoreRowId,
  allProjectRowId,
  allSectionRowId,
  allThreadRowId,
  buildAllSidebarRows,
  defaultAllCursorRowId,
  selectInPlayItems,
  selectProjectPreviewThreads,
} from "./all-tree";
import type { CanvasBoardOption, OutlinerThreadOption, TimelineTask } from "./types";
import { agentWorkspaceKey, canvasWorkspaceKey } from "./workspace";

function makeTab(uid: string, title = uid): BrowserTabSummary {
  return {
    uid,
    webContentsId: 1,
    url: `https://example.com/${uid}`,
    title,
    favicon: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    pinned: false,
    muted: false,
    audible: false,
    unloaded: false,
    crashed: false,
    devtoolsOpen: false,
    zoom: 1,
    security: "secure",
  };
}

function makeThread(threadId: string, opts: Partial<AgentSidebarThreadSummary> = {}): AgentSidebarThreadSummary {
  return {
    key: `env-1/${threadId}`,
    environmentId: "env-1",
    threadId,
    title: `Thread ${threadId}`,
    status: "idle",
    pinned: false,
    archived: false,
    activityMs: 1000,
    ...opts,
  };
}

function makeMachine(
  environmentId: string,
  label: string,
  threads: readonly AgentSidebarThreadSummary[],
  archivedThreads: readonly AgentSidebarThreadSummary[] = [],
): AgentSidebarMachineSummary {
  return {
    environmentId,
    label,
    kind: environmentId === "local" ? "local" : "ssh",
    phase: "connected",
    note: null,
    activityMs: threads[0]?.activityMs ?? 0,
    projects: [
      {
        key: `${environmentId}/proj-1`,
        environmentId,
        projectId: "proj-1",
        title: "note-agent",
        workspaceRoot: "/repo/note-agent",
        activityMs: threads[0]?.activityMs ?? 0,
        threads,
        archivedThreads,
      },
    ],
  };
}

function makeTask(id: string, overrides: Partial<TimelineTask> = {}): TimelineTask {
  return {
    id,
    name: id,
    color: "blue",
    createdAt: 1,
    tabUids: [],
    outlinerThreads: [],
    agentThreads: [],
    canvasBoards: [],
    closedTabs: [],
    ...overrides,
  };
}

describe("selectProjectPreviewThreads", () => {
  it("caps active threads at preview count while preserving pinned, running, and open threads in order", () => {
    const threads = Array.from({ length: 10 }, (_, i) =>
      makeThread(`t${i}`, {
        pinned: i === 7,
        status: i === 8 ? "running" : "idle",
      }),
    );
    const openKey = agentWorkspaceKey("env-1", "t9");
    const result = selectProjectPreviewThreads(threads, new Set([openKey]), false, AGENT_PROJECT_PREVIEW_COUNT);

    expect(result.visible.map((t) => t.threadId)).toEqual(["t0", "t1", "t2", "t3", "t4", "t5", "t7", "t8", "t9"]);
    expect(result.hiddenCount).toBe(1);
    expect(result.canCollapse).toBe(false);

    const expanded = selectProjectPreviewThreads(threads, new Set([openKey]), true, AGENT_PROJECT_PREVIEW_COUNT);
    expect(expanded.visible).toHaveLength(10);
    expect(expanded.hiddenCount).toBe(0);
    expect(expanded.canCollapse).toBe(true);
  });
});

describe("selectInPlayItems", () => {
  const NOW = 10 * IN_PLAY_WINDOW_MS;

  it("includes open, task-linked, or 24h-recent items and sorts open -> linked -> recency", () => {
    const boards: CanvasBoardOption[] = [
      { id: "old", title: "Old", updatedAtMs: NOW - IN_PLAY_WINDOW_MS - 1000 },
      { id: "recent-1", title: "Recent 1", updatedAtMs: NOW - 30_000 },
      { id: "recent-2", title: "Recent 2", updatedAtMs: NOW - 10_000 },
      { id: "linked-old", title: "Linked Old", updatedAtMs: NOW - 5 * IN_PLAY_WINDOW_MS },
      { id: "open-old", title: "Open Old", updatedAtMs: NOW - 6 * IN_PLAY_WINDOW_MS },
    ];
    const inPlay = selectInPlayItems(boards, {
      now: NOW,
      visibleSurfaceKeys: new Set([canvasWorkspaceKey("open-old")]),
      taskLinkedIds: new Set(["linked-old"]),
      surfaceKeyOf: canvasWorkspaceKey,
    });
    expect(inPlay.map((b) => b.id)).toEqual(["open-old", "linked-old", "recent-2", "recent-1"]);
  });
});

describe("buildAllSidebarRows", () => {
  const NOW = 10 * IN_PLAY_WINDOW_MS;

  it("projects sections, machines -> projects -> threads with N more, archived, terminals, and in-play canvas/notes", () => {
    const threads = Array.from({ length: 8 }, (_, i) => makeThread(`t${i}`));
    const archived = [makeThread("a1", { archived: true })];
    const machine = makeMachine("env-1", "neutron", threads, archived);
    const terminal: AgentTerminalSummary = {
      key: "env-1/t0/term-1",
      environmentId: "env-1",
      threadId: "t0",
      terminalId: "term-1",
      title: "zsh",
      cwd: "/repo/note-agent",
      worktreePath: null,
      machineLabel: "neutron",
      status: "running",
      hasRunningSubprocess: false,
    };
    const boards: CanvasBoardOption[] = [
      { id: "b-old", title: "Stale", updatedAtMs: NOW - 3 * IN_PLAY_WINDOW_MS },
      { id: "b-today", title: "Today Board", updatedAtMs: NOW - 1000 },
    ];
    const notes: OutlinerThreadOption[] = [
      { id: "n-old", title: "Old Note", updatedAtMs: NOW - 4 * IN_PLAY_WINDOW_MS },
      { id: "n-linked", title: "Task Note", updatedAtMs: 0 },
    ];

    const rows = buildAllSidebarRows({
      liveTabs: [makeTab("tab-1", "Gmail")],
      agentSections: [machine],
      terminals: [terminal],
      canvasBoards: boards,
      outlinerThreads: notes,
      tasks: [makeTask("task-1", { outlinerThreads: [{ threadId: "n-linked", title: "Task Note" }] })],
      visibleSurfaceKeys: new Set(),
      now: NOW,
      collapsedNodes: new Set(),
      expandedMoreProjects: new Set(),
      expandedArchivedProjects: new Set(),
      expandedMoreSections: new Set(),
    });

    expect(rows.map((r) => `${r.depth}:${r.kind}:${r.id}`)).toEqual([
      "0:section:all:sec:tabs",
      "1:tab:all:tab:tab-1",
      "0:section:all:sec:agents",
      "1:agent-machine:all:machine:env-1",
      "2:agent-project:all:project:env-1/proj-1",
      "3:agent-thread:all:thread:env-1/t0",
      "3:agent-thread:all:thread:env-1/t1",
      "3:agent-thread:all:thread:env-1/t2",
      "3:agent-thread:all:thread:env-1/t3",
      "3:agent-thread:all:thread:env-1/t4",
      "3:agent-thread:all:thread:env-1/t5",
      "3:agent-more:all:more:env-1/proj-1",
      "3:agent-archived-toggle:all:archived:env-1/proj-1",
      "0:section:all:sec:terminals",
      "1:terminal:all:terminal:env-1/t0/term-1",
      "0:section:all:sec:canvas",
      "1:canvas:all:canvas:b-today",
      "0:section:all:sec:notes",
      "1:outliner:all:outliner:n-linked",
    ]);

    expect(defaultAllCursorRowId(rows, agentWorkspaceKey("env-1", "t2"))).toBe(allThreadRowId("env-1", "t2"));
    expect(defaultAllCursorRowId(rows, null)).toBe(allSectionRowId("tabs"));
  });

  it("omits empty terminals, canvas, and notes sections and respects manual project/machine collapses", () => {
    const machine = makeMachine("env-1", "neutron", [makeThread("t0")]);
    const rows = buildAllSidebarRows({
      liveTabs: [],
      agentSections: [machine],
      terminals: [],
      canvasBoards: [{ id: "b-old", title: "Old", updatedAtMs: NOW - 5 * IN_PLAY_WINDOW_MS }],
      outlinerThreads: [],
      tasks: [],
      visibleSurfaceKeys: new Set(),
      now: NOW,
      collapsedNodes: new Set([allProjectRowId("env-1/proj-1")]),
      expandedMoreProjects: new Set(),
      expandedArchivedProjects: new Set(),
      expandedMoreSections: new Set(),
    });

    expect(rows.map((r) => r.id)).toEqual([
      allSectionRowId("tabs"),
      allSectionRowId("agents"),
      allMachineRowId("env-1"),
      allProjectRowId("env-1/proj-1"),
    ]);

    // Collapsing the machine hides its projects too.
    const collapsedMachineRows = buildAllSidebarRows({
      liveTabs: [],
      agentSections: [machine],
      terminals: [],
      canvasBoards: [],
      outlinerThreads: [],
      tasks: [],
      visibleSurfaceKeys: new Set(),
      now: NOW,
      collapsedNodes: new Set([allMachineRowId("env-1")]),
      expandedMoreProjects: new Set(),
      expandedArchivedProjects: new Set(),
      expandedMoreSections: new Set(),
    });
    expect(collapsedMachineRows.map((r) => r.id)).toEqual([
      allSectionRowId("tabs"),
      allSectionRowId("agents"),
      allMachineRowId("env-1"),
    ]);
  });

  it("expands N more when project key is in expandedMoreProjects", () => {
    const threads = Array.from({ length: 8 }, (_, i) => makeThread(`t${i}`));
    const machine = makeMachine("env-1", "neutron", threads);
    const rows = buildAllSidebarRows({
      liveTabs: [],
      agentSections: [machine],
      terminals: [],
      canvasBoards: [],
      outlinerThreads: [],
      tasks: [],
      visibleSurfaceKeys: new Set(),
      now: NOW,
      collapsedNodes: new Set(),
      expandedMoreProjects: new Set(["env-1/proj-1"]),
      expandedArchivedProjects: new Set(),
      expandedMoreSections: new Set(),
    });

    expect(rows.filter((r) => r.kind === "agent-thread")).toHaveLength(8);
    const moreRow = rows.find((r) => r.id === allProjectMoreRowId("env-1/proj-1"));
    expect(moreRow?.kind === "agent-more" && moreRow.expanded).toBe(true);
  });
});
