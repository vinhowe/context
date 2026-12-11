import { describe, expect, it } from "vitest";
import {
  buildTaskCardEntries,
  isBarePickerLayout,
  isSurfaceAllowedInTask,
  isTabAllowedInActiveWorkspace,
  preferredBrowserTabForActiveWorkspace,
  resolveClosedTabReplacement,
  resolveTargetWorkspaceForSurface,
  sanitizeTimelineState,
} from "./isolation";
import { listLeaves, singlePaneLayout, splitPane } from "./layout";
import {
  createTask,
  EMPTY_TIMELINE,
  linkAgentThread,
  linkTab,
  parseTimelineState,
  pauseTask,
  setTaskLayout,
  setUnassignedLayout,
} from "./model";

const T0 = Date.UTC(2026, 11, 11, 18, 0, 0);

describe("workspace isolation invariants", () => {
  it("parseTimelineState strips ghost panes not linked to their task", () => {
    const raw = {
      version: 1,
      activeTaskId: "tsk_ctx",
      tasks: [
        {
          id: "tsk_ctx",
          name: "context app",
          color: "amber",
          createdAt: T0,
          tabUids: [],
          closedTabs: [],
          outlinerThreads: [{ threadId: "o1", title: "context app" }],
          agentThreads: [],
          canvasBoards: [],
          layout: splitPane(
            singlePaneLayout({ kind: "agent", environmentId: "env1", threadId: "ghost-chat" }, "p1"),
            "p1",
            "row",
            { kind: "picker" },
          ),
        },
        {
          id: "tsk_only_ghost",
          name: "stale",
          color: "violet",
          createdAt: T0,
          tabUids: [],
          closedTabs: [],
          outlinerThreads: [],
          agentThreads: [],
          canvasBoards: [],
          layout: singlePaneLayout({ kind: "agent", environmentId: "env1", threadId: "ghost-chat" }, "p2"),
        },
      ],
      sessions: [{ id: "s1", taskId: "tsk_ctx", startAt: T0, endAt: null }],
    };

    const parsed = parseTimelineState(raw);
    const ctxTask = parsed.tasks.find((t) => t.id === "tsk_ctx")!;
    expect(listLeaves(ctxTask.layout!.root).map((l) => l.surface)).toEqual([{ kind: "picker" }]);

    const staleTask = parsed.tasks.find((t) => t.id === "tsk_only_ghost")!;
    expect(staleTask.layout).toBeUndefined();
  });

  it("sanitizeTimelineState strips task-owned tabs from unassignedLayout and is zero-copy when clean", () => {
    const created = createTask(EMPTY_TIMELINE, "Task A", T0)!;
    let state = linkTab(created.state, created.task.id, "tab-a");
    state = setTaskLayout(state, created.task.id, singlePaneLayout({ kind: "browser", tabUid: "tab-a" }, "p1"));
    expect(sanitizeTimelineState(state)).toBe(state);

    // Put Task A's tab + an unassigned tab in unassignedLayout; only the unassigned tab survives.
    const polluted = setUnassignedLayout(
      state,
      splitPane(singlePaneLayout({ kind: "browser", tabUid: "tab-a" }, "pu1"), "pu1", "row", {
        kind: "browser",
        tabUid: "tab-free",
      }),
    );
    const cleaned = sanitizeTimelineState(polluted);
    expect(listLeaves(cleaned.unassignedLayout!.root).map((l) => l.surface)).toEqual([
      { kind: "browser", tabUid: "tab-free" },
    ]);
  });

  it("blocks cross-task tab replacements and background activations", () => {
    const a = createTask(EMPTY_TIMELINE, "Task A", T0)!;
    const b = createTask(a.state, "Task B", T0 + 60_000)!;
    let state = linkTab(b.state, a.task.id, "tab-a1");
    state = linkTab(state, a.task.id, "tab-a2");
    state = linkTab(state, b.task.id, "tab-b1");
    // Task B is currently active.
    expect(isTabAllowedInActiveWorkspace(state, "tab-b1")).toBe(true);
    expect(isTabAllowedInActiveWorkspace(state, "tab-a1")).toBe(false);
    expect(isTabAllowedInActiveWorkspace(state, "tab-unassigned")).toBe(false);

    expect(resolveClosedTabReplacement(state, "tab-a1")).toBeNull();
    expect(resolveClosedTabReplacement(state, "tab-unassigned")).toBeNull();
    expect(resolveClosedTabReplacement(state, "tab-b1")).toBe("tab-b1");

    // In Unassigned workspace, only unassigned tabs are allowed.
    const unassignedState = { ...state, activeTaskId: null };
    expect(isTabAllowedInActiveWorkspace(unassignedState, "tab-unassigned")).toBe(true);
    expect(isTabAllowedInActiveWorkspace(unassignedState, "tab-a1")).toBe(false);
    expect(resolveClosedTabReplacement(unassignedState, "tab-a1")).toBeNull();
    expect(resolveClosedTabReplacement(unassignedState, "tab-unassigned")).toBe("tab-unassigned");

    const taskA = state.tasks.find((t) => t.id === a.task.id)!;
    expect(isSurfaceAllowedInTask(taskA, { kind: "picker" })).toBe(true);
    expect(isSurfaceAllowedInTask(taskA, { kind: "browser", tabUid: "tab-a1" })).toBe(true);
    expect(isSurfaceAllowedInTask(taskA, { kind: "browser", tabUid: "tab-b1" })).toBe(false);
  });

  it("routes plain opens to the owning workspace and detects bare picker layouts", () => {
    const a = createTask(EMPTY_TIMELINE, "Task A", T0)!;
    const b = createTask(a.state, "Task B", T0 + 60_000)!;
    let state = linkAgentThread(b.state, a.task.id, { environmentId: "env", threadId: "chat-a", title: "Chat A" });
    state = linkTab(state, a.task.id, "tab-a");
    // Task B is active.
    expect(
      resolveTargetWorkspaceForSurface(state, { kind: "agent", environmentId: "env", threadId: "chat-a" }),
    ).toEqual({ kind: "switch", taskId: a.task.id });
    expect(resolveTargetWorkspaceForSurface(state, { kind: "browser", tabUid: "tab-a" })).toEqual({
      kind: "switch",
      taskId: a.task.id,
    });
    // Unassigned browser tab clicked from Cmd+T or Unassigned switches to Unassigned (null).
    expect(resolveTargetWorkspaceForSurface(state, { kind: "browser", tabUid: "tab-free" })).toEqual({
      kind: "switch",
      taskId: null,
    });
    expect(resolveTargetWorkspaceForSurface(state, { kind: "browser", tabUid: "tab-free" }, null)).toEqual({
      kind: "switch",
      taskId: null,
    });
    // Unowned agent chat stays in the current workspace (auto-associates into Task B).
    expect(
      resolveTargetWorkspaceForSurface(state, { kind: "agent", environmentId: "env", threadId: "chat-new" }),
    ).toEqual({ kind: "current" });

    // Bare picker detection & one-card-per-task ordering (active task first).
    expect(isBarePickerLayout(undefined)).toBe(true);
    expect(isBarePickerLayout(singlePaneLayout({ kind: "picker" }, "p1"))).toBe(true);
    expect(isBarePickerLayout(singlePaneLayout({ kind: "browser", tabUid: "tab-a" }, "p1"))).toBe(false);

    const cards = buildTaskCardEntries(state, T0 + 120_000);
    expect(cards.map((c) => `${c.task.name}:${c.active}`)).toEqual(["Task B:true", "Task A:false"]);
  });

  it("scopes preferredBrowserTabForActiveWorkspace to the active workspace and ignores foreign activeTabUid", () => {
    const a = createTask(EMPTY_TIMELINE, "Task A", T0)!;
    const b = createTask(a.state, "Task B", T0 + 60_000)!;
    let state = linkTab(b.state, a.task.id, "tab-a1");
    state = linkTab(state, b.task.id, "tab-b1");
    state = linkTab(state, b.task.id, "tab-b2");

    // Task B is active, Chromium's global activeTabUid is Task A's tab -> must pick Task B's tab, never Task A's.
    expect(preferredBrowserTabForActiveWorkspace(state, ["tab-a1", "tab-b1", "tab-b2"], "tab-a1")).toBe("tab-b1");
    // When Chromium's activeTabUid belongs to Task B, prefer it.
    expect(preferredBrowserTabForActiveWorkspace(state, ["tab-a1", "tab-b1", "tab-b2"], "tab-b2")).toBe("tab-b2");
    // When active task has no live browser tabs, return null (open fresh in active task) instead of foreign tab.
    const c = createTask(state, "Task C", T0 + 120_000)!;
    expect(preferredBrowserTabForActiveWorkspace(c.state, ["tab-a1", "tab-b1"], "tab-a1")).toBeNull();
    // When paused (Unassigned), ignore task-owned activeTabUid and pick only unassigned live tabs.
    const paused = pauseTask(state, T0 + 180_000);
    expect(preferredBrowserTabForActiveWorkspace(paused, ["tab-a1", "tab-free"], "tab-a1")).toBe("tab-free");
    expect(preferredBrowserTabForActiveWorkspace(paused, ["tab-a1", "tab-b1"], "tab-a1")).toBeNull();
  });
});
