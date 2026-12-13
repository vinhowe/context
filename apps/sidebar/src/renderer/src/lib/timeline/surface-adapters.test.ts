import { describe, expect, it, vi } from "vitest";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import {
  closeSurfacesBatch,
  concreteSurfaceToLinkRef,
  describeConcreteSurface,
  openSurfacesBatch,
  surfaceAdapterFor,
  type SurfaceAdapterHost,
  type SurfaceLookupContext,
} from "./surface-adapters";

function makeTab(uid: string, url: string, title: string): BrowserTabSummary {
  return {
    uid,
    webContentsId: null,
    url,
    title,
    favicon: "",
    loading: false,
    audible: false,
    muted: false,
    pinned: false,
    unloaded: false,
    crashed: false,
    devtoolsOpen: false,
    canGoBack: false,
    canGoForward: false,
    zoom: 0,
    security: "secure",
  };
}

const lookup: SurfaceLookupContext = {
  liveTabs: [makeTab("t1", "https://example.com/1", "Tab One"), makeTab("t2", "https://example.com/2", "Tab Two")],
  agentThreads: [
    {
      key: "env/a1",
      environmentId: "env",
      threadId: "a1",
      title: "Fix sidebar",
      projectName: "note-agent",
      machineLabel: "neutron",
      archived: false,
    },
  ],
  canvasBoards: [{ id: "b1", title: "Architecture" }],
  outlinerThreads: [{ id: "o1", title: "Design notes" }],
  terminals: [
    {
      key: "env/a1/term1",
      environmentId: "env",
      threadId: "a1",
      terminalId: "term1",
      title: "pnpm dev",
      cwd: "/home/vin/dev/note-agent",
      worktreePath: null,
      machineLabel: "neutron",
      status: "running",
      hasRunningSubprocess: true,
    },
  ],
};

function makeHost(sharedTabUid?: string) {
  const openBrowserTab = vi.fn<SurfaceAdapterHost["openBrowserTab"]>();
  const openAgentThread = vi.fn<SurfaceAdapterHost["openAgentThread"]>();
  const openCanvasBoard = vi.fn<SurfaceAdapterHost["openCanvasBoard"]>();
  const openOutlinerThread = vi.fn<SurfaceAdapterHost["openOutlinerThread"]>();
  const openTerminal = vi.fn<SurfaceAdapterHost["openTerminal"]>();
  const openSurfacesAsSplit = vi.fn<SurfaceAdapterHost["openSurfacesAsSplit"]>();
  const removeTaskItemsBatch = vi.fn<SurfaceAdapterHost["removeTaskItemsBatch"]>();
  const closeBrowserTab = vi.fn<SurfaceAdapterHost["closeBrowserTab"]>();
  const archiveAgent = vi.fn<SurfaceAdapterHost["archiveAgent"]>();
  const unarchiveAgent = vi.fn<SurfaceAdapterHost["unarchiveAgent"]>();
  const closeTerminal = vi.fn<SurfaceAdapterHost["closeTerminal"]>();
  const renameSurface = vi.fn<SurfaceAdapterHost["renameSurface"]>(() => Promise.resolve());
  const pruneSlots = vi.fn<SurfaceAdapterHost["pruneSlots"]>();
  const host: SurfaceAdapterHost = {
    lookup,
    activeTaskId: "tsk_1",
    countTasksForSurface: (s) => (s.kind === "browser" && s.tabUid === sharedTabUid ? 2 : 1),
    openBrowserTab,
    openAgentThread,
    openCanvasBoard,
    openOutlinerThread,
    openTerminal,
    openSurfacesAsSplit,
    removeTaskItemsBatch,
    closeBrowserTab,
    archiveAgent,
    unarchiveAgent,
    closeTerminal,
    renameSurface,
    pruneSlots,
  };
  return {
    host,
    openBrowserTab,
    openSurfacesAsSplit,
    removeTaskItemsBatch,
    closeBrowserTab,
    archiveAgent,
    unarchiveAgent,
    closeTerminal,
    pruneSlots,
  };
}

describe("surface-adapters", () => {
  it("describes and converts all 5 concrete surface kinds uniformly", () => {
    expect(describeConcreteSurface({ kind: "browser", tabUid: "t1" }, lookup)).toMatchObject({
      icon: "globe",
      title: "Tab One",
      renamable: false,
    });
    expect(describeConcreteSurface({ kind: "agent", environmentId: "env", threadId: "a1" }, lookup)).toMatchObject({
      icon: "bot",
      title: "Fix sidebar",
      subtitle: "note-agent, neutron",
      renamable: true,
    });
    expect(
      describeConcreteSurface({ kind: "terminal", environmentId: "env", threadId: "a1", terminalId: "term1" }, lookup),
    ).toMatchObject({
      icon: "terminal",
      title: "pnpm dev",
      subtitle: "neutron, ~/dev/note-agent",
      renamable: true,
    });
    expect(concreteSurfaceToLinkRef({ kind: "canvas", boardId: "b1" }, lookup)).toEqual({
      kind: "canvas",
      boardId: "b1",
      title: "Architecture",
    });
    expect(surfaceAdapterFor("outliner").toLinkRef({ kind: "outliner", threadId: "o1" }, lookup)).toEqual({
      kind: "outliner",
      threadId: "o1",
      title: "Design notes",
    });
  });

  it("dispatches single opens via adapter and multi-surface opens as one multi-pane split", () => {
    const mocks = makeHost();
    openSurfacesBatch([{ kind: "browser", tabUid: "t1" }], { split: false, workspaceId: "tsk_1" }, mocks.host);
    expect(mocks.openBrowserTab).toHaveBeenCalledWith("t1", false, "tsk_1");
    expect(mocks.openSurfacesAsSplit).not.toHaveBeenCalled();

    openSurfacesBatch(
      [
        { kind: "browser", tabUid: "t1" },
        { kind: "agent", environmentId: "env", threadId: "a1" },
      ],
      { workspaceId: "tsk_1" },
      mocks.host,
    );
    expect(mocks.openSurfacesAsSplit).toHaveBeenCalledWith(
      [
        { kind: "browser", tabUid: "t1" },
        { kind: "agent", environmentId: "env", threadId: "a1" },
      ],
      "tsk_1",
    );
  });

  it("batches heterogeneous soft-close into 1 timeline commit, preserving shared browser tabs", () => {
    const mocks = makeHost("t1");
    closeSurfacesBatch(
      [
        { taskId: "tsk_1", surface: { kind: "browser", tabUid: "t1" } },
        { taskId: "tsk_1", surface: { kind: "browser", tabUid: "t2" } },
        { taskId: "tsk_1", surface: { kind: "agent", environmentId: "env", threadId: "a1" } },
      ],
      "soft",
      mocks.host,
    );
    expect(mocks.removeTaskItemsBatch).toHaveBeenCalledTimes(1);
    const firstCall = mocks.removeTaskItemsBatch.mock.calls[0];
    expect(firstCall?.[1]).toBe("soft");
    expect(firstCall?.[0]).toHaveLength(2); // shared t1 + agent a1; unshared t2 closes directly
    expect(mocks.closeBrowserTab).toHaveBeenCalledTimes(1);
    expect(mocks.closeBrowserTab).toHaveBeenCalledWith("t2");
    expect(mocks.archiveAgent).not.toHaveBeenCalled();
    expect(mocks.pruneSlots).toHaveBeenCalledTimes(1);
  });

  it("batches hard-close across tasks and triggers external archive/close side effects once per surface", () => {
    const mocks = makeHost("t1");
    closeSurfacesBatch(
      [
        { taskId: "tsk_1", surface: { kind: "browser", tabUid: "t1" } },
        { taskId: "tsk_1", surface: { kind: "agent", environmentId: "env", threadId: "a1" } },
        { taskId: "tsk_1", surface: { kind: "terminal", environmentId: "env", threadId: "a1", terminalId: "term1" } },
      ],
      "hard",
      mocks.host,
    );
    expect(mocks.removeTaskItemsBatch).toHaveBeenCalledTimes(1);
    expect(mocks.closeBrowserTab).toHaveBeenCalledWith("t1");
    expect(mocks.archiveAgent).toHaveBeenCalledWith("env", "a1");
    expect(mocks.closeTerminal).toHaveBeenCalledWith({ environmentId: "env", threadId: "a1", terminalId: "term1" });
    expect(mocks.pruneSlots).toHaveBeenCalledTimes(1);
  });
});
