import { describe, expect, it } from "vitest";
import { buildTaskCardEntries } from "./isolation";
import {
  BOUNCE_COALESCE_MS,
  createTask,
  deleteTask,
  EMPTY_TIMELINE,
  formatDuration,
  linkTab,
  linkTerminal,
  moveSurfaceBetweenTasks,
  parseTimelineState,
  pauseTask,
  promoteOutlinerToTask,
  reconcileLiveTabs,
  recordTaskItemFocus,
  renameTask,
  setTaskLayout,
  setUnassignedLayout,
  switchTask,
  tasksForAgent,
  tasksForCanvas,
  tasksForOutliner,
  tasksForTab,
  toggleAgentThread,
  toggleOutlinerThread,
  toggleTabTask,
  unassignedTabs,
  unlinkTab,
  updateSurfaceTitleInState,
} from "./model";
import { listLeaves, singlePaneLayout, splitPane } from "./layout";
import { isTaskLinkedToRef, toggleSurfaceRef } from "./surface-links";
import { buildSampleDay } from "./seed";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import { isSurfaceRenamable } from "./titles";
import {
  taskLinkKey,
  taskOutlinerLinks,
  taskTabUids,
  taskTerminalLinks,
  terminalLinkKey,
  type LiveTabRef,
} from "./types";
import { orderTasksMru, orderUnassignedWorkspaceItems, orderWorkspaceItems, tabWorkspaceKey } from "./workspace";

const T0 = Date.UTC(2026, 11, 2, 16, 0, 0);
const MIN = 60_000;

function makeTab(uid: string, url: string, title = uid): LiveTabRef {
  return { uid, url, title, favicon: "" };
}

describe("task timeline model", () => {
  it("creates tasks, starts live sessions, and switches cleanly", () => {
    const first = createTask(EMPTY_TIMELINE, "Tax filing", T0);
    expect(first).not.toBeNull();
    if (!first) return;

    expect(first.state.activeTaskId).toBe(first.task.id);
    expect(first.state.sessions).toHaveLength(1);
    expect(first.state.sessions[0]?.endAt).toBeNull();

    const second = createTask(first.state, "PR review", T0 + 20 * MIN);
    expect(second).not.toBeNull();
    if (!second) return;

    expect(second.state.activeTaskId).toBe(second.task.id);
    expect(second.state.sessions).toHaveLength(2);
    expect(second.state.sessions[0]?.endAt).toBe(T0 + 20 * MIN);
    expect(second.state.sessions[1]?.endAt).toBeNull();
  });

  it("coalesces quick back-and-forth bounces under 60s instead of creating sliver sessions", () => {
    const a = createTask(EMPTY_TIMELINE, "Tax filing", T0);
    if (!a) throw new Error("expected task a");
    const b = createTask(a.state, "PR review", T0 + 15 * MIN);
    if (!b) throw new Error("expected task b");

    const bounced = switchTask(b.state, a.task.id, T0 + 15 * MIN + BOUNCE_COALESCE_MS - 5_000);
    expect(bounced.activeTaskId).toBe(a.task.id);
    expect(bounced.sessions).toHaveLength(1);
    expect(bounced.sessions[0]?.taskId).toBe(a.task.id);
    expect(bounced.sessions[0]?.endAt).toBeNull();

    const realSwitch = switchTask(b.state, a.task.id, T0 + 15 * MIN + BOUNCE_COALESCE_MS + 1_000);
    expect(realSwitch.sessions).toHaveLength(3);
  });

  it("auto-captures newly opened tabs, snapshots closed tabs, and re-links on reopen", () => {
    const a = createTask(EMPTY_TIMELINE, "Tax filing", T0);
    if (!a) throw new Error("expected task a");
    const b = createTask(a.state, "Payroll", T0 + 10 * MIN);
    if (!b) throw new Error("expected task b");

    const tab1 = makeTab("u1", "https://stripe.com/reports", "Stripe Reports");
    const tab2 = makeTab("u2", "https://irs.gov/forms", "IRS Forms");

    // New tab opened while Payroll is active auto-captures into Payroll.
    let s = reconcileLiveTabs(b.state, {
      liveTabs: [tab1],
      previousByUid: new Map(),
      now: T0 + 11 * MIN,
    });
    expect(tasksForTab(s, "u1").map((t) => t.id)).toEqual([b.task.id]);

    // Share tab1 with Tax filing too (many-to-many).
    s = linkTab(s, a.task.id, "u1");
    expect(tasksForTab(s, "u1").map((t) => t.id)).toEqual([a.task.id, b.task.id]);

    // Close tab1 globally -> both tasks retain a closed-tab snapshot.
    s = reconcileLiveTabs(s, {
      liveTabs: [tab2],
      previousByUid: new Map([["u1", tab1]]),
      now: T0 + 15 * MIN,
    });
    expect(taskTabUids(s.tasks[0]!)).toEqual([]);
    expect(s.tasks[0]?.closedTabs[0]?.url).toBe("https://stripe.com/reports");
    expect(s.tasks[1]?.closedTabs[0]?.url).toBe("https://stripe.com/reports");

    // Reopen Stripe Reports explicitly for Tax filing -> links new uid and removes snapshot.
    const reopened = makeTab("u3", "https://stripe.com/reports", "Stripe Reports");
    s = reconcileLiveTabs(s, {
      liveTabs: [tab2, reopened],
      previousByUid: new Map([["u2", tab2]]),
      now: T0 + 20 * MIN,
      pendingReopenByUrl: new Map([["https://stripe.com/reports", [a.task.id]]]),
    });
    expect(taskTabUids(s.tasks[0]!)).toEqual(["u3"]);
    expect(s.tasks[0]?.closedTabs).toEqual([]);
  });

  it("supports many-to-many outliner threads, agent threads, and unassigned tabs", () => {
    const a = createTask(EMPTY_TIMELINE, "Tax", T0);
    if (!a) throw new Error("expected task a");
    const b = createTask(a.state, "Payroll", T0 + 5 * MIN);
    if (!b) throw new Error("expected task b");

    let s = toggleOutlinerThread(b.state, a.task.id, { threadId: "out_1", title: "Taxes 2026" });
    s = toggleOutlinerThread(s, b.task.id, { threadId: "out_1", title: "Taxes 2026" });
    s = toggleAgentThread(s, a.task.id, { environmentId: "local", threadId: "ag_1", title: "Audit CSV" });
    s = toggleTabTask(s, a.task.id, "u1");

    expect(tasksForOutliner(s, "out_1")).toHaveLength(2);
    expect(tasksForAgent(s, "local", "ag_1")).toHaveLength(1);
    expect(
      unassignedTabs(s, [makeTab("u1", "https://a.test"), makeTab("u2", "https://b.test")]).map((t) => t.uid),
    ).toEqual(["u2"]);

    s = renameTask(s, a.task.id, "2026 Taxes");
    expect(s.tasks[0]?.name).toBe("2026 Taxes");
    s = deleteTask(s, a.task.id, T0 + 10 * MIN);
    expect(s.tasks).toHaveLength(1);
  });

  it("builds one recency-ordered card per task with aggregated session duration", () => {
    const a = createTask(EMPTY_TIMELINE, "Tax", T0);
    if (!a) throw new Error("expected task a");
    let s = pauseTask(a.state, T0 + 20 * MIN);
    s = switchTask(s, a.task.id, T0 + 40 * MIN);

    const cards = buildTaskCardEntries(s, T0 + 50 * MIN);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.active).toBe(true);
    expect(cards[0]?.durationMs).toBe(30 * MIN);
    expect(formatDuration(90 * MIN)).toBe("1h 30m");
  });

  it("parses persisted snapshots defensively, migrates v1 to v2 losslessly, and builds a valid sample day", () => {
    expect(parseTimelineState(null)).toEqual(EMPTY_TIMELINE);
    expect(parseTimelineState({ version: 3 })).toEqual(EMPTY_TIMELINE);

    const legacyV1 = {
      version: 1,
      activeTaskId: "t1",
      tasks: [
        {
          id: "t1",
          name: "Legacy Task",
          color: "amber",
          createdAt: T0,
          tabUids: ["u1", "u2"],
          closedTabs: [],
          outlinerThreads: [{ threadId: "o1", title: "Note 1" }],
          agentThreads: [{ environmentId: "env", threadId: "a1", title: "Agent 1" }],
          canvasBoards: [{ boardId: "b1", title: "Board 1" }],
          terminals: [{ environmentId: "env", threadId: "a1", terminalId: "term1", cwd: "/repo", title: "zsh" }],
          itemOrder: ["tab:u2", "agent:env/a1", "terminal:env/a1/term1", "outliner:o1"],
        },
      ],
      sessions: [{ id: "s1", taskId: "t1", startAt: T0, endAt: null }],
    };
    const migrated = parseTimelineState(legacyV1);
    expect(migrated.version).toBe(2);
    expect(migrated.tasks[0]?.items.map(taskLinkKey)).toEqual([
      "tab:u2",
      "agent:env/a1",
      "terminal:env/a1/term1",
      "outliner:o1",
      "canvas:b1",
      "tab:u1",
    ]);

    const sample = buildSampleDay(
      T0,
      [makeTab("u1", "https://example.com", "Example")],
      [{ id: "out_1", title: "Work log" }],
      [],
    );
    const roundtripped = parseTimelineState(JSON.parse(JSON.stringify(sample)) as unknown);
    expect(roundtripped.version).toBe(2);
    expect(roundtripped.tasks).toHaveLength(3);
    expect(roundtripped.sessions).toHaveLength(5);
    expect(roundtripped.activeTaskId).toBe("sample_tax");
  });

  it("promotes named outliner nodes without duplicating and maintains MRU order", () => {
    const first = promoteOutlinerToTask(EMPTY_TIMELINE, { threadId: "node_res", title: "Research" }, T0);
    expect(first.state.tasks).toHaveLength(1);
    expect(taskOutlinerLinks(first.task)[0]?.threadId).toBe("node_res");

    const second = createTask(first.state, "Tax filing", T0 + 10 * MIN);
    if (!second) throw new Error("expected second task");

    // Promoting the same named node again reuses & resumes the existing task (no duplicate!)
    const resumed = promoteOutlinerToTask(second.state, { threadId: "node_res", title: "Research" }, T0 + 20 * MIN);
    expect(resumed.state.tasks).toHaveLength(2);
    expect(resumed.task.id).toBe(first.task.id);
    expect(orderTasksMru(resumed.state).map((t) => t.name)).toEqual(["Research", "Tax filing"]);

    const focused = recordTaskItemFocus(resumed.state, first.task.id, tabWorkspaceKey("u9"), "node_res");
    expect(focused.tasks[0]?.itemMru?.[0]).toBe("tab:u9");
    expect(focused.tasks[0]?.lastOutlinerThreadId).toBe("node_res");
  });

  it("orders active task workspace items with closed tabs and builds unassigned workspace list", () => {
    const liveTab = (uid: string, url: string, title: string): BrowserTabSummary => ({
      uid,
      webContentsId: 1,
      url,
      title,
      favicon: "",
      loading: false,
      unloaded: false,
      audible: false,
      muted: false,
      crashed: false,
      devtoolsOpen: false,
      canGoBack: false,
      canGoForward: false,
      zoom: 1,
      security: "secure",
      pinned: false,
    });
    const created = createTask(EMPTY_TIMELINE, "Tax", T0);
    if (!created) throw new Error("expected task");
    let state = linkTab(created.state, created.task.id, "u1");
    state = {
      ...state,
      tasks: state.tasks.map((t) =>
        t.id === created.task.id
          ? {
              ...t,
              closedTabs: [
                { uid: "c1", url: "https://vin.how/", title: "Vin", favicon: "", closedAt: T0 + 1000 },
                { uid: "c2", url: "https://irs.gov/", title: "IRS", favicon: "", closedAt: T0 + 2000 },
              ],
            }
          : t,
      ),
    };
    const t1 = liveTab("u1", "https://vin.how/", "Vin");
    const t2 = liveTab("u2", "https://howe.vin/", "Howe");
    const task = state.tasks[0];
    if (!task) throw new Error("expected task");
    const items = orderWorkspaceItems(
      task,
      {
        liveTabsByUid: new Map([[t1.uid, t1]]),
        agentsByKey: new Map(),
        outlinerById: new Map(),
        canvasById: new Map(),
      },
      tabWorkspaceKey("u1"),
    );
    expect(items.map((i) => `${i.kind}:${i.title}`)).toEqual(["tab:Vin", "closed-tab:IRS"]);

    const unassigned = orderUnassignedWorkspaceItems(state, [t1, t2], [], tabWorkspaceKey("u2"));
    expect(unassigned.map((i) => `${i.kind}:${i.title}`)).toEqual(["tab:Howe"]);
  });

  it("prunes unlinked surfaces from task layout cleanly", () => {
    const a = createTask(EMPTY_TIMELINE, "Task A", T0)!;
    const b = createTask(a.state, "Task B", T0 + 120_000)!;
    let state = switchTask(b.state, a.task.id, T0 + 240_000);

    // Link tab + agent to Task A and show both in Task A's split layout.
    state = linkTab(state, a.task.id, "u1");
    state = toggleAgentThread(state, a.task.id, { environmentId: "local", threadId: "t1", title: "Chat 1" });
    const split = splitPane(singlePaneLayout({ kind: "browser", tabUid: "u1" }, "p1"), "p1", "row", {
      kind: "agent",
      environmentId: "local",
      threadId: "t1",
    });
    state = setTaskLayout(state, a.task.id, split);

    // Unlinking the agent collapses Task A's layout back to the browser tab; unlinking the tab resets to picker.
    state = toggleAgentThread(state, a.task.id, { environmentId: "local", threadId: "t1", title: "Chat 1" });
    expect(listLeaves(state.tasks.find((t) => t.id === a.task.id)!.layout!.root).map((l) => l.surface)).toEqual([
      { kind: "browser", tabUid: "u1" },
    ]);
    state = unlinkTab(state, a.task.id, "u1");
    expect(listLeaves(state.tasks.find((t) => t.id === a.task.id)!.layout!.root).map((l) => l.surface)).toEqual([
      { kind: "picker" },
    ]);

    // Deleting Task B removes it and its sessions while keeping Task A active.
    state = deleteTask(state, b.task.id, T0 + 300_000);
    expect(state.tasks.some((t) => t.id === b.task.id)).toBe(false);
    expect(state.sessions.some((s) => s.taskId === b.task.id)).toBe(false);
    expect(state.activeTaskId).toBe(a.task.id);
  });

  it("moves and Option-copies surfaces between tasks and Unassigned while pruning source layouts", () => {
    const a = createTask(EMPTY_TIMELINE, "Task A", T0)!;
    const b = createTask(a.state, "Task B", T0 + 120_000)!;
    let state = toggleAgentThread(b.state, a.task.id, { environmentId: "local", threadId: "chat-1", title: "Chat 1" });
    state = linkTab(state, a.task.id, "u1");
    state = setTaskLayout(
      state,
      a.task.id,
      splitPane(singlePaneLayout({ kind: "browser", tabUid: "u1" }, "p1"), "p1", "row", {
        kind: "agent",
        environmentId: "local",
        threadId: "chat-1",
      }),
    );

    // Dropping onto the same task is a no-op.
    const same = moveSurfaceBetweenTasks(state, {
      item: { kind: "agent", environmentId: "local", threadId: "chat-1", title: "Chat 1" },
      fromTaskId: a.task.id,
      toTaskId: a.task.id,
    });
    expect(same).toBe(state);

    // Option-copy links the chat to Task B while keeping it in Task A and Task A's layout.
    const copied = moveSurfaceBetweenTasks(state, {
      item: { kind: "agent", environmentId: "local", threadId: "chat-1", title: "Chat 1" },
      fromTaskId: a.task.id,
      toTaskId: b.task.id,
      copy: true,
    });
    expect(tasksForAgent(copied, "local", "chat-1").map((t) => t.id)).toEqual([a.task.id, b.task.id]);
    expect(listLeaves(copied.tasks.find((t) => t.id === a.task.id)!.layout!.root)).toHaveLength(2);

    // Normal move links to Task B, unlinks from Task A, and prunes it from Task A's layout.
    const moved = moveSurfaceBetweenTasks(state, {
      item: { kind: "agent", environmentId: "local", threadId: "chat-1", title: "Chat 1" },
      fromTaskId: a.task.id,
      toTaskId: b.task.id,
    });
    expect(tasksForAgent(moved, "local", "chat-1").map((t) => t.id)).toEqual([b.task.id]);
    expect(listLeaves(moved.tasks.find((t) => t.id === a.task.id)!.layout!.root).map((l) => l.surface)).toEqual([
      { kind: "browser", tabUid: "u1" },
    ]);

    // Moving an unassigned tab into Task B links it to B and prunes unassignedLayout.
    let withUnassigned = setUnassignedLayout(moved, singlePaneLayout({ kind: "browser", tabUid: "u2" }, "pu1"));
    withUnassigned = moveSurfaceBetweenTasks(withUnassigned, {
      item: { kind: "browser", tabUid: "u2" },
      fromTaskId: null,
      toTaskId: b.task.id,
    });
    expect(tasksForTab(withUnassigned, "u2").map((t) => t.id)).toEqual([b.task.id]);
    expect(listLeaves(withUnassigned.unassignedLayout!.root).map((l) => l.surface)).toEqual([{ kind: "picker" }]);

    // Moving a canvas or tab to Unassigned (toTaskId: null) unlinks it from the source task.
    let withCanvas = moveSurfaceBetweenTasks(withUnassigned, {
      item: { kind: "canvas", boardId: "b1", title: "Board 1" },
      fromTaskId: null,
      toTaskId: a.task.id,
    });
    expect(tasksForCanvas(withCanvas, "b1").map((t) => t.id)).toEqual([a.task.id]);
    withCanvas = moveSurfaceBetweenTasks(withCanvas, {
      item: { kind: "canvas", boardId: "b1", title: "Board 1" },
      fromTaskId: a.task.id,
      toTaskId: null,
    });
    expect(tasksForCanvas(withCanvas, "b1")).toEqual([]);

    // Toggling an agent thread off via f/m unlinks it cleanly without closing or archiving it.
    const agentRef = { kind: "agent" as const, environmentId: "local", threadId: "chat-1", title: "Chat 1" };
    expect(
      isTaskLinkedToRef(
        withCanvas.tasks.find((t) => t.id === b.task.id)!,
        agentRef,
      ),
    ).toBe(true);
    const untoggled = toggleSurfaceRef(withCanvas, b.task.id, agentRef);
    const taskBAfter = untoggled.tasks.find((t) => t.id === b.task.id)!;
    expect(isTaskLinkedToRef(taskBAfter, agentRef)).toBe(false);
    expect(taskBAfter.closedLinks ?? []).toEqual([]);
  });

  it("persists custom terminal names across tasks and clears back to live process title on empty rename", () => {
    const surface = {
      kind: "terminal" as const,
      environmentId: "env-1",
      threadId: "thread-1",
      terminalId: "default",
    };
    expect(isSurfaceRenamable(surface)).toBe(true);
    expect(isSurfaceRenamable({ kind: "browser", tabUid: "u1" })).toBe(false);

    const a = createTask(EMPTY_TIMELINE, "Context app", T0)!;
    let state = linkTerminal(a.state, a.task.id, {
      environmentId: "env-1",
      threadId: "thread-1",
      terminalId: "default",
      title: "zsh",
    });
    const key = terminalLinkKey("env-1", "thread-1", "default");

    state = updateSurfaceTitleInState(state, surface, "  dev server  ");
    expect(state.terminalTitles?.[key]).toBe("dev server");
    expect(taskTerminalLinks(state.tasks[0]!)[0]?.title).toBe("dev server");

    // Round-trips cleanly through persisted JSON parsing.
    const roundTripped = parseTimelineState(JSON.parse(JSON.stringify(state)) as unknown);
    expect(roundTripped.terminalTitles?.[key]).toBe("dev server");

    // Clearing the title removes the custom override so live binary/shell title resumes.
    const cleared = updateSurfaceTitleInState(roundTripped, surface, "   ");
    expect(cleared.terminalTitles).toBeUndefined();
  });
});
