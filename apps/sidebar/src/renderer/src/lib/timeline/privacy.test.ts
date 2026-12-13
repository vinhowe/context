import { beforeEach, describe, expect, it } from "vitest";
import type { AgentStatusRollup, AgentThreadStatus } from "@context/agents";
import { BROWSER_PARTITION, taskBrowserPartition, type BrowserTabSummary } from "$shared/browser-ipc";
import { newId } from "$shared/ids";
import { localModel, type Draft, type Model } from "$shared/model";
import { loadTimelineState, saveTimelineState } from "./parse";
import {
  activeUnlockedPrivateRoots,
  buildTaskAgentRollups,
  buildVisibleWorkspaceCatalog,
  hiddenSurfacesForInactivePrivateTasks,
  isExactNameMatch,
  partitionForTask,
  privateTabUidsInState,
  syncTaskPrivacyFromModel,
} from "./privacy";
import { buildSidebarTreeRows } from "./sidebar-tree";
import { isTaskBrowserScoped, isTaskPrivate, taskDisplayLabel, type TimelineState, type TimelineTask } from "./types";

let clock = Date.parse("2026-12-01T12:00:00.000Z");

function buildModel(...drafts: Draft[]): Model {
  const m = localModel();
  for (const d of drafts) {
    clock += 60_000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "t", ...d });
  }
  return m;
}

function makeTask(id: string, name: string, patch: Partial<TimelineTask> = {}): TimelineTask {
  return {
    id,
    name,
    color: "blue",
    createdAt: 1000,
    items: [],
    closedTabs: [],
    ...patch,
  };
}

describe("timeline privacy boundary, fail-closed sessions, and cold-boot pause", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
        clear: () => store.clear(),
      },
      configurable: true,
    });
  });

  it("syncs private flag, generic Thread N label, and fail-closed scoped session from Outliner Model", () => {
    const m = buildModel(
      { type: "create", data: { entry: "pub", text: "public" } },
      { type: "title", data: { entry: "pub", title: "Work" } },
      { type: "create", data: { entry: "priv", text: "secret" } },
      { type: "title", data: { entry: "priv", title: "Health" } },
      { type: "private", data: { thread: "priv", on: true } },
    );

    const state: TimelineState = {
      version: 2,
      activeTaskId: "t-priv",
      tasks: [
        makeTask("t-pub", "Work", { items: [{ kind: "outliner", threadId: "pub", title: "Work" }] }),
        makeTask("t-priv", "Health", {
          items: [
            { kind: "browser", tabUid: "tab-1" },
            { kind: "outliner", threadId: "priv", title: "Health" },
          ],
        }),
      ],
      sessions: [],
    };

    const first = syncTaskPrivacyFromModel(state, m);
    const privTask = first.state.tasks.find((t) => t.id === "t-priv")!;
    expect(isTaskPrivate(privTask)).toBe(true);
    expect(privTask.privateLabel).toBe("Thread 2");
    expect(isTaskBrowserScoped(privTask)).toBe(true);
    expect(partitionForTask(privTask)).toBe(taskBrowserPartition("t-priv"));
    expect(first.partitionUpdates).toEqual([
      { taskId: "t-priv", tabUids: ["tab-1"], partition: taskBrowserPartition("t-priv") },
    ]);

    // Display label masks when inactive and shows real name when active.
    expect(taskDisplayLabel(privTask, false)).toBe("Thread 2");
    expect(taskDisplayLabel(privTask, true)).toBe("Health");

    // Idempotent on second sync.
    const second = syncTaskPrivacyFromModel(first.state, m);
    expect(second.state).toBe(first.state);
    expect(second.partitionUpdates).toEqual([]);

    // Respects explicit user override back to "shared" (manual unisolation).
    const unisolated: TimelineState = {
      ...first.state,
      tasks: first.state.tasks.map((t) => (t.id === "t-priv" ? { ...t, browserSession: "shared" } : t)),
    };
    const third = syncTaskPrivacyFromModel(unisolated, m);
    const afterUnisolate = third.state.tasks.find((t) => t.id === "t-priv")!;
    expect(isTaskBrowserScoped(afterUnisolate)).toBe(false);
    expect(partitionForTask(afterUnisolate)).toBe(BROWSER_PARTITION);
  });

  it("synchronously pauses a private activeTaskId into Unassigned on cold launch", () => {
    const persisted: TimelineState = {
      version: 2,
      activeTaskId: "t-priv",
      tasks: [makeTask("t-priv", "Health", { private: true, privateLabel: "Thread 2", browserSession: "scoped" })],
      sessions: [{ id: "s1", taskId: "t-priv", startAt: 1000, endAt: null }],
    };
    saveTimelineState(persisted);

    const loaded = loadTimelineState();
    expect(loaded.activeTaskId).toBeNull();
    expect(loaded.sessions[0]?.endAt).not.toBeNull();
    expect(loaded.tasks[0]?.private).toBe(true);
    expect(loaded.tasks[0]?.privateLabel).toBe("Thread 2");
    expect(loaded.tasks[0]?.browserSession).toBe("scoped");

    // Public tasks stay active on launch.
    const pubState: TimelineState = {
      version: 2,
      activeTaskId: "t-pub",
      tasks: [makeTask("t-pub", "Work")],
      sessions: [{ id: "s2", taskId: "t-pub", startAt: 2000, endAt: null }],
    };
    saveTimelineState(pubState);
    expect(loadTimelineState().activeTaskId).toBe("t-pub");
  });

  it("hides surfaces owned exclusively by inactive private tasks and unlocks them when active", () => {
    const m = buildModel(
      { type: "create", data: { entry: "priv", text: "secret" } },
      { type: "title", data: { entry: "priv", title: "Health" } },
      { type: "private", data: { thread: "priv", on: true } },
    );

    const baseTasks: readonly TimelineTask[] = [
      makeTask("t-pub", "Work", {
        items: [
          { kind: "browser", tabUid: "tab-shared" },
          { kind: "agent", environmentId: "e1", threadId: "a-pub", title: "Public Agent" },
        ],
      }),
      makeTask("t-priv", "Health", {
        private: true,
        privateLabel: "Thread 1",
        items: [
          { kind: "browser", tabUid: "tab-priv" },
          { kind: "browser", tabUid: "tab-shared" },
          { kind: "outliner", threadId: "priv", title: "Health" },
          { kind: "agent", environmentId: "e1", threadId: "a-priv", title: "Private Agent" },
          { kind: "canvas", boardId: "b-priv", title: "Private Board" },
          { kind: "terminal", environmentId: "e1", threadId: "a-priv", terminalId: "term-1", title: "sh" },
        ],
      }),
    ];

    const inactiveState: TimelineState = { version: 2, activeTaskId: "t-pub", tasks: baseTasks, sessions: [] };
    const hidden = hiddenSurfacesForInactivePrivateTasks(inactiveState);
    expect(hidden.tabs.has("tab-priv")).toBe(true);
    expect(hidden.tabs.has("tab-shared")).toBe(false);
    expect(hidden.outliner.has("priv")).toBe(true);
    expect(hidden.agents.has("e1/a-priv")).toBe(true);
    expect(hidden.agents.has("e1/a-pub")).toBe(false);
    expect(hidden.boards.has("b-priv")).toBe(true);
    expect(hidden.terminals.has("e1/a-priv/term-1")).toBe(true);
    expect(activeUnlockedPrivateRoots(inactiveState, m)).toEqual([]);
    expect(privateTabUidsInState(inactiveState)).toEqual(["tab-priv", "tab-shared"]);

    const activeState: TimelineState = { version: 2, activeTaskId: "t-priv", tasks: baseTasks, sessions: [] };
    const unhidden = hiddenSurfacesForInactivePrivateTasks(activeState);
    expect(unhidden.tabs.size).toBe(0);
    expect(unhidden.agents.size).toBe(0);
    expect(unhidden.boards.size).toBe(0);
    expect(unhidden.terminals.size).toBe(0);
    expect(activeUnlockedPrivateRoots(activeState, m)).toEqual(["priv"]);
  });

  it("forces inactive private tasks collapsed in sidebar tree rows", () => {
    const priv = makeTask("t-priv", "Health", {
      private: true,
      privateLabel: "Thread 1",
      items: [{ kind: "browser", tabUid: "tab-1" }],
    });
    const tabSummary: BrowserTabSummary = {
      uid: "tab-1",
      webContentsId: 1,
      url: "https://a.test",
      title: "A",
      favicon: "",
      loading: false,
      crashed: false,
      audible: false,
      muted: false,
      canGoBack: false,
      canGoForward: false,
      zoom: 100,
      devtoolsOpen: false,
      security: "secure",
      pinned: false,
      unloaded: false,
    };
    const rowsInactive = buildSidebarTreeRows({
      taskCards: [{ task: priv, active: false, durationMs: 0 }],
      collapsedTasks: new Set(),
      collapsedSplits: new Set(),
      liveTabsByUid: new Map([["tab-1", tabSummary]]),
      liveTitlesByKey: new Map(),
      unassigned: [],
      unassignedActive: false,
      unassignedOpen: false,
      expandedClosed: new Set(),
    });
    expect(rowsInactive.map((r) => r.kind)).toEqual(["task"]);

    const rowsActive = buildSidebarTreeRows({
      taskCards: [{ task: priv, active: true, durationMs: 0 }],
      collapsedTasks: new Set(),
      collapsedSplits: new Set(),
      liveTabsByUid: new Map([["tab-1", tabSummary]]),
      liveTitlesByKey: new Map(),
      unassigned: [],
      unassignedActive: false,
      unassignedOpen: false,
      expandedClosed: new Set(),
    });
    expect(rowsActive.map((r) => r.kind)).toEqual(["task", "item"]);
  });

  it("matches private names only on trimmed case-insensitive exact equality", () => {
    expect(isExactNameMatch("health journal", "Health Journal")).toBe(true);
    expect(isExactNameMatch("  Health Journal  ", "Health Journal")).toBe(true);
    expect(isExactNameMatch("health", "Health Journal")).toBe(false);
    expect(isExactNameMatch("", "Health Journal")).toBe(false);
  });

  it("never clears cached task privacy before hub catch-up or when linked threads are not yet loaded", () => {
    const cachedState: TimelineState = {
      version: 2,
      activeTaskId: null,
      tasks: [
        makeTask("t-priv", "Health", {
          private: true,
          privateLabel: "Thread 78",
          browserSession: "scoped",
          items: [{ kind: "outliner", threadId: "priv", title: "Health" }],
        }),
      ],
      sessions: [],
    };

    // Empty model (cold boot before IDB/hub load) must NOT clear cached privacy.
    const emptyModel = buildModel();
    expect(syncTaskPrivacyFromModel(cachedState, emptyModel, { allowClear: true }).state).toBe(cachedState);

    // Loaded non-private thread while hub catch-up is still in flight (`allowClear: false`) must NOT clear cached privacy.
    const loadedPublic = buildModel(
      { type: "create", data: { entry: "priv", text: "now public" } },
      { type: "title", data: { entry: "priv", title: "Health" } },
    );
    expect(syncTaskPrivacyFromModel(cachedState, loadedPublic, { allowClear: false }).state).toBe(cachedState);

    // Once caught up (`allowClear: true`) and thread is genuinely public in the model, clears cleanly.
    const cleared = syncTaskPrivacyFromModel(cachedState, loadedPublic, { allowClear: true });
    expect(isTaskPrivate(cleared.state.tasks[0]!)).toBe(false);
  });

  it("computes task agent rollups for attention/failed/done (ignoring working) and clamps counts on inactive private tasks", () => {
    const tasks: readonly TimelineTask[] = [
      makeTask("t-pub-mixed", "Work", {
        items: [
          { kind: "agent", environmentId: "e1", threadId: "q1", title: "Q1" },
          { kind: "agent", environmentId: "e1", threadId: "q2", title: "Q2" },
          { kind: "agent", environmentId: "e1", threadId: "f1", title: "F1" },
          { kind: "agent", environmentId: "e1", threadId: "d1", title: "D1" },
        ],
      }),
      makeTask("t-pub-working", "Working Only", {
        items: [{ kind: "agent", environmentId: "e1", threadId: "w1", title: "W1" }],
      }),
      makeTask("t-priv-attn", "Private Attn", {
        private: true,
        privateLabel: "Thread 2",
        items: [
          { kind: "agent", environmentId: "e1", threadId: "pq1", title: "PQ1" },
          { kind: "agent", environmentId: "e1", threadId: "pq2", title: "PQ2" },
          { kind: "agent", environmentId: "e1", threadId: "pf1", title: "PF1" },
        ],
      }),
      makeTask("t-priv-done", "Private Done", {
        private: true,
        privateLabel: "Thread 3",
        items: [{ kind: "agent", environmentId: "e1", threadId: "pd1", title: "PD1" }],
      }),
      makeTask("t-priv-working", "Private Working", {
        private: true,
        privateLabel: "Thread 4",
        items: [{ kind: "agent", environmentId: "e1", threadId: "pw1", title: "PW1" }],
      }),
    ];

    const statusByKey = new Map([
      ["e1/q1", "input" as const],
      ["e1/q2", "approval" as const],
      ["e1/f1", "failed" as const],
      ["e1/d1", "done" as const],
      ["e1/w1", "working" as const],
      ["e1/pq1", "input" as const],
      ["e1/pq2", "input" as const],
      ["e1/pf1", "failed" as const],
      ["e1/pd1", "done" as const],
      ["e1/pw1", "working" as const],
    ]);

    const testRollup = (statuses: readonly AgentThreadStatus[]): AgentStatusRollup | null => {
      const attention = statuses.filter((s) => s === "input" || s === "approval").length;
      if (attention > 0) return { kind: "attention", count: attention };
      const failed = statuses.filter((s) => s === "failed").length;
      if (failed > 0) return { kind: "failed", count: failed };
      const done = statuses.filter((s) => s === "done").length;
      if (done > 0) return { kind: "done", count: done };
      return null;
    };

    const inactiveState: TimelineState = { version: 2, activeTaskId: "t-pub-mixed", tasks, sessions: [] };
    const rollups = buildTaskAgentRollups(inactiveState, statusByKey, testRollup);
    expect(rollups.get("t-pub-mixed")).toEqual({ kind: "attention", count: 2 });
    expect(rollups.get("t-pub-working")).toBeUndefined();
    // Inactive private task exposes only the urgency tier (count clamped to 1).
    expect(rollups.get("t-priv-attn")).toEqual({ kind: "attention", count: 1 });
    expect(rollups.get("t-priv-done")).toEqual({ kind: "done", count: 1 });
    expect(rollups.get("t-priv-working")).toBeUndefined();

    // Once the private task is active, full count is preserved.
    const activePrivState: TimelineState = { version: 2, activeTaskId: "t-priv-attn", tasks, sessions: [] };
    expect(buildTaskAgentRollups(activePrivState, statusByKey, testRollup).get("t-priv-attn")).toEqual({
      kind: "attention",
      count: 2,
    });
  });

  it("filters every live surface through buildVisibleWorkspaceCatalog and applies custom terminal titles", () => {
    const priv = makeTask("t-priv", "Private", {
      private: true,
      items: [
        { kind: "browser", tabUid: "tab-priv" },
        { kind: "agent", environmentId: "e1", threadId: "th-priv", title: "Secret" },
        { kind: "canvas", boardId: "brd-priv", title: "Private board" },
        { kind: "terminal", environmentId: "e1", threadId: "th-priv", terminalId: "term-1", title: "zsh" },
      ],
    });
    const pub = makeTask("t-pub", "Public", {
      items: [
        { kind: "browser", tabUid: "tab-pub" },
        { kind: "agent", environmentId: "e1", threadId: "th-pub", title: "Public" },
        { kind: "canvas", boardId: "brd-pub", title: "Public board" },
        { kind: "terminal", environmentId: "e1", threadId: "th-pub", terminalId: "term-1", title: "zsh" },
      ],
    });
    const state: TimelineState = {
      version: 2,
      activeTaskId: "t-pub",
      tasks: [priv, pub],
      sessions: [],
      terminalTitles: { "e1/th-pub/term-1": "dev server" },
    };

    const catalog = buildVisibleWorkspaceCatalog(
      state,
      {
        liveTabs: [{ uid: "tab-priv" }, { uid: "tab-pub" }],
        agentSections: [
          {
            projects: [
              {
                threads: [
                  { environmentId: "e1", threadId: "th-priv" },
                  { environmentId: "e1", threadId: "th-priv-child" },
                  { environmentId: "e1", threadId: "th-pub" },
                ],
                archivedThreads: [{ environmentId: "e1", threadId: "th-priv" }],
              },
            ],
          },
        ],
        agentThreads: [
          { key: "e1/th-priv", environmentId: "e1", threadId: "th-priv", status: "input" as const },
          {
            key: "e1/th-priv-child",
            environmentId: "e1",
            threadId: "th-priv-child",
            parentThreadId: "th-priv",
            status: "working" as const,
          },
          { key: "e1/th-pub", environmentId: "e1", threadId: "th-pub", status: "done" as const },
        ],
        canvasBoards: [{ id: "brd-priv" }, { id: "brd-pub" }],
        terminals: [
          { environmentId: "e1", threadId: "th-priv", terminalId: "term-1", title: "zsh" },
          { environmentId: "e1", threadId: "th-pub", terminalId: "term-1", title: "zsh" },
        ],
      },
      (statuses) => {
        const input = statuses.filter((s) => s === "input").length;
        if (input > 0) return { kind: "attention", count: input };
        const done = statuses.filter((s) => s === "done").length;
        return done > 0 ? { kind: "done", count: done } : null;
      },
    );

    expect(catalog.liveTabs.map((t) => t.uid)).toEqual(["tab-pub"]);
    expect(catalog.agentThreads.map((t) => t.threadId)).toEqual(["th-pub"]);
    expect(catalog.agentSections[0]?.projects[0]?.threads.map((t) => t.threadId)).toEqual(["th-pub"]);
    expect(catalog.agentSections[0]?.projects[0]?.archivedThreads).toEqual([]);
    expect(catalog.canvasBoards.map((b) => b.id)).toEqual(["brd-pub"]);
    expect(catalog.terminals).toEqual([
      { environmentId: "e1", threadId: "th-pub", terminalId: "term-1", title: "dev server" },
    ]);
    expect(catalog.taskAgentRollups.get("t-priv")).toEqual({ kind: "attention", count: 1 });
    expect(catalog.taskAgentRollups.get("t-pub")).toEqual({ kind: "done", count: 1 });
  });
});
