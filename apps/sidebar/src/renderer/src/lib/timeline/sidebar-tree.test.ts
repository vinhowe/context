import { describe, expect, it } from "vitest";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import { buildTaskCardEntries } from "./isolation";
import {
  closeSharedTabInTask,
  closeTaskLink,
  createTask,
  createTaskRelative,
  dismissClosedItem,
  EMPTY_TIMELINE,
  focusSplitGroupInState,
  groupTaskItemsIntoSplitInState,
  joinTaskItemWithAboveInState,
  linkAgentThread,
  linkOutlinerThread,
  linkTab,
  outdentTaskItemsInState,
  removeTaskItemFromSplitInState,
  removeTaskItemHard,
  removeTaskItemsBatch,
  renameSplitGroupInState,
  reorderTasksInState,
  restoreClosedLink,
  stepTaskItemInState,
  stepTaskItemsBlockInState,
  updateSurfaceTitleInState,
} from "./model";
import { parseTimelineState } from "./parse";
import {
  buildSidebarTreeRows,
  defaultCursorRowId,
  itemRowId,
  SidebarVimKeySeq,
  splitRowId,
  taskRowId,
} from "./sidebar-tree";
import { buildTaskSidebarEntries, listTaskClosedItems, resolveTaskItemOrder } from "./task-items";
import { isSurfaceRenamable } from "./titles";
import { taskAgentLinks, taskOutlinerLinks, taskTabUids } from "./types";

const T0 = 1_700_000_000_000;

function tab(uid: string, title = uid): BrowserTabSummary {
  return {
    uid,
    webContentsId: 1,
    url: `https://example.com/${uid}`,
    title,
    favicon: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    audible: false,
    muted: false,
    unloaded: false,
    crashed: false,
    devtoolsOpen: false,
    zoom: 1,
    security: "secure",
    pinned: false,
  };
}

describe("sidebar tree & vim operations", () => {
  it("Tab joins a depth-1 item with its preceding sibling into a split view, and S-Tab pops it back out", () => {
    const a = createTask(EMPTY_TIMELINE, "Work", T0);
    if (!a) throw new Error("expected task");
    let state = linkTab(a.state, a.task.id, "t1");
    state = linkTab(state, a.task.id, "t2");
    state = linkTab(state, a.task.id, "t3");
    const live = new Map([
      ["t1", tab("t1", "One")],
      ["t2", tab("t2", "Two")],
      ["t3", tab("t3", "Three")],
    ]);

    // Tab on t2 wraps [t1, t2] into a split view.
    state = joinTaskItemWithAboveInState(state, a.task.id, "tab:t2", live);
    let entries = buildTaskSidebarEntries(state.tasks[0]!, live);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.kind).toBe("split-group");
    if (entries[0]?.kind === "split-group") {
      expect(entries[0].items.map((m) => m.key)).toEqual(["tab:t1", "tab:t2"]);
    }

    // Tab on t3 appends t3 into the existing split view.
    state = joinTaskItemWithAboveInState(state, a.task.id, "tab:t3", live);
    entries = buildTaskSidebarEntries(state.tasks[0]!, live);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.kind).toBe("split-group");
    if (entries[0]?.kind === "split-group") {
      expect(entries[0].items.map((m) => m.key)).toEqual(["tab:t1", "tab:t2", "tab:t3"]);
    }

    // S-Tab on t2 pulls it out to depth 1, leaving [t1, t3] in the split.
    state = removeTaskItemFromSplitInState(state, a.task.id, "tab:t2", "after");
    entries = buildTaskSidebarEntries(state.tasks[0]!, live);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.kind).toBe("split-group");
    expect(entries[1]?.kind).toBe("single");

    // S-Tab on t3 dissolves the 2-member split back into plain depth-1 items.
    state = removeTaskItemFromSplitInState(state, a.task.id, "tab:t3", "after");
    entries = buildTaskSidebarEntries(state.tasks[0]!, live);
    expect(entries.every((e) => e.kind === "single")).toBe(true);
  });

  it("J/K swaps panes inside a split view, pops out past its edge, and crosses into adjacent tasks", () => {
    const a = createTask(EMPTY_TIMELINE, "Task A", T0)!;
    const b = createTask(a.state, "Task B", T0 + 10_000)!;
    let state = linkTab(b.state, b.task.id, "t1");
    state = linkTab(state, b.task.id, "t2");
    state = linkAgentThread(state, a.task.id, { environmentId: "local", threadId: "c1", title: "Chat" });
    const live = new Map([
      ["t1", tab("t1")],
      ["t2", tab("t2")],
    ]);

    // Group [t1, t2] in Task B (which is at top of MRU order, Task A below).
    state = joinTaskItemWithAboveInState(state, b.task.id, "tab:t2", live);

    // K on t2 inside split swaps [t1, t2] -> [t2, t1].
    state = stepTaskItemInState(state, b.task.id, "tab:t2", -1, live, true, T0 + 20_000).state;
    const entriesAfterSwap = buildTaskSidebarEntries(
      state.tasks.find((t) => t.id === b.task.id)!,
      live,
    );
    expect(entriesAfterSwap[0]?.kind).toBe("split-group");
    if (entriesAfterSwap[0]?.kind === "split-group") {
      expect(entriesAfterSwap[0].items.map((m) => m.key)).toEqual(["tab:t2", "tab:t1"]);
    }

    // K again on t2 (at top edge of split) pops it out above t1 (dissolving the 2-pane split).
    state = stepTaskItemInState(state, b.task.id, "tab:t2", -1, live, true, T0 + 20_000).state;
    const entriesAfterPop = buildTaskSidebarEntries(
      state.tasks.find((t) => t.id === b.task.id)!,
      live,
    );
    expect(entriesAfterPop.map((e) => (e.kind === "single" ? e.item.key : e.groupKey))).toEqual(["tab:t2", "tab:t1"]);

    // J on t1 (last item of Task B) crosses down into Task A at the top of Task A.
    const crossed = stepTaskItemInState(state, b.task.id, "tab:t1", 1, live, false, T0 + 20_000);
    expect(crossed.nextTaskId).toBe(a.task.id);
    const taskA = crossed.state.tasks.find((t) => t.id === a.task.id)!;
    const taskB = crossed.state.tasks.find((t) => t.id === b.task.id)!;
    expect(taskTabUids(taskB)).toEqual(["t2"]);
    expect(taskTabUids(taskA)).toContain("t1");
    expect(resolveTaskItemOrder(taskA)[0]).toBe("tab:t1");
  });

  it("supports renaming/focusing split views, task reordering, and relative task creation", () => {
    const a = createTask(EMPTY_TIMELINE, "First", T0)!;
    const b = createTask(a.state, "Second", T0 + 10_000)!;
    let state = linkTab(b.state, b.task.id, "t1");
    state = linkTab(state, b.task.id, "t2");
    const live = new Map([
      ["t1", tab("t1")],
      ["t2", tab("t2")],
    ]);

    state = joinTaskItemWithAboveInState(state, b.task.id, "tab:t2", live);
    state = renameSplitGroupInState(state, b.task.id, "tab:t1", "Docs + Code");
    state = focusSplitGroupInState(state, b.task.id, "tab:t1");
    const persisted = parseTimelineState(JSON.parse(JSON.stringify(state)));
    const bTask = persisted.tasks.find((t) => t.id === b.task.id)!;
    expect(bTask.layout?.label).toBe("Docs + Code");

    // Reorder tasks: MRU order starts [Second, First]; J on Second moves it below First.
    state = reorderTasksInState(persisted, b.task.id, 1, T0 + 20_000);
    expect(buildTaskCardEntries(state, T0 + 20_000).map((c) => c.task.id)).toEqual([a.task.id, b.task.id]);

    // Create task relative before Second -> [First, Middle, Second].
    const mid = createTaskRelative(state, b.task.id, "Middle", "before", T0 + 30_000)!;
    expect(buildTaskCardEntries(mid.state, T0 + 30_000).map((c) => c.task.name)).toEqual(["First", "Middle", "Second"]);
  });

  it("unifies Option B soft close (dd) and hard remove (D) across tabs, agents, and outliner links", () => {
    const a = createTask(EMPTY_TIMELINE, "Work", T0)!;
    const b = createTask(a.state, "Side", T0 + 1_000)!;
    let state = linkAgentThread(b.state, a.task.id, { environmentId: "local", threadId: "th1", title: "Agent 1" });
    state = linkOutlinerThread(state, a.task.id, { threadId: "n1", title: "Note 1" });
    state = linkTab(state, a.task.id, "t1");
    state = linkTab(state, b.task.id, "t1");

    // Soft close agent into task's closedLinks drawer.
    state = closeTaskLink(
      state,
      a.task.id,
      { kind: "agent", environmentId: "local", threadId: "th1", title: "Agent 1" },
      T0 + 5_000,
    );
    // Soft close shared tab in Task A without touching Task B.
    state = closeSharedTabInTask(state, a.task.id, tab("t1", "Shared"), T0 + 6_000);

    const parsed = parseTimelineState(JSON.parse(JSON.stringify(state)));
    const taskA = parsed.tasks.find((t) => t.id === a.task.id)!;
    const taskB = parsed.tasks.find((t) => t.id === b.task.id)!;
    expect(taskAgentLinks(taskA)).toHaveLength(0);
    expect(taskTabUids(taskB)).toEqual(["t1"]);
    const closed = listTaskClosedItems(taskA);
    expect(closed.map((c) => c.kind)).toEqual(["tab", "agent"]);

    // Restore closed agent link back into Task A.
    const closedAgent = closed[1];
    if (closedAgent?.kind !== "agent") throw new Error("expected closed agent");
    state = restoreClosedLink(parsed, a.task.id, closedAgent);
    expect(taskAgentLinks(state.tasks.find((t) => t.id === a.task.id)!)).toHaveLength(1);
    expect(listTaskClosedItems(state.tasks.find((t) => t.id === a.task.id)!)).toHaveLength(1);

    // Dismiss closed tab snapshot.
    const closedTab = listTaskClosedItems(state.tasks.find((t) => t.id === a.task.id)!)[0]!;
    state = dismissClosedItem(state, a.task.id, closedTab);
    expect(listTaskClosedItems(state.tasks.find((t) => t.id === a.task.id)!)).toHaveLength(0);

    // Hard remove (D) strips outliner note cleanly without leaving a closed record.
    state = removeTaskItemHard(state, a.task.id, { kind: "outliner", threadId: "n1", title: "Note 1" }, true);
    expect(taskOutlinerLinks(state.tasks.find((t) => t.id === a.task.id)!)).toHaveLength(0);
    expect(listTaskClosedItems(state.tasks.find((t) => t.id === a.task.id)!)).toHaveLength(0);
  });

  it("projects flat 3-level SidebarTreeRows and dispatches vim key sequences", () => {
    const a = createTask(EMPTY_TIMELINE, "Work", T0)!;
    let state = linkTab(a.state, a.task.id, "t1");
    state = linkTab(state, a.task.id, "t2");
    const live = new Map([
      ["t1", tab("t1")],
      ["t2", tab("t2")],
    ]);
    state = joinTaskItemWithAboveInState(state, a.task.id, "tab:t2", live);
    const rows = buildSidebarTreeRows({
      taskCards: buildTaskCardEntries(state, T0),
      liveTabsByUid: live,
      liveTitlesByKey: new Map(),
      unassigned: [],
      unassignedActive: false,
      unassignedOpen: true,
      collapsedTasks: new Set(),
      collapsedSplits: new Set(),
      expandedClosed: new Set(),
    });
    expect(rows.map((r) => `${r.kind}@${r.depth}`)).toEqual(["task@0", "split@1", "item@2", "item@2"]);
    expect(rows[1]?.id).toBe(splitRowId(a.task.id, "tab:t1"));
    expect(defaultCursorRowId(rows, a.task.id, "tab:t2")).toBe(itemRowId(a.task.id, "tab:t2"));
    expect(defaultCursorRowId(rows, a.task.id, null)).toBe(taskRowId(a.task.id));

    const calls: string[] = [];
    const seq = new SidebarVimKeySeq({
      move: (d) => calls.push(`move:${d}`),
      moveTop: () => calls.push("top"),
      moveBottom: () => calls.push("bottom"),
      halfPage: (d) => calls.push(`half:${d}`),
      collapseOrParent: () => calls.push("h"),
      expandOrChild: () => calls.push("l"),
      toggleFold: () => calls.push("za"),
      expandAll: () => calls.push("zR"),
      collapseAll: () => calls.push("zM"),
      open: (s) => calls.push(`open:${s}`),
      splitNew: () => calls.push("split"),
      openBelow: () => calls.push("o"),
      openAbove: () => calls.push("O"),
      edit: (mode) => calls.push(`edit:${String(mode)}`),
      indent: () => calls.push("tab"),
      outdent: () => calls.push("stab"),
      reorder: (d) => calls.push(`reorder:${d}`),
      closeSoft: () => calls.push("dd"),
      removeHard: () => calls.push("D"),
      assignTasks: () => calls.push("f"),
      undo: () => calls.push("u"),
      redo: () => calls.push("redo"),
      exitToStage: () => calls.push("esc"),
    });
    expect(seq.feedToken("d")).toBe(true);
    expect(seq.feedToken("d")).toBe(true);
    expect(seq.feedToken("<S-Tab>")).toBe(true);
    expect(seq.feedToken("J")).toBe(true);
    expect(seq.feedToken("D")).toBe(true);
    expect(seq.feedToken("i")).toBe(true);
    expect(seq.feedToken("a")).toBe(true);
    expect(seq.feedToken("e")).toBe(true);
    expect(calls).toEqual(["dd", "stab", "reorder:1", "D", "edit:start", "edit:end", "edit:false"]);
  });

  it("gates surface renaming by capability and propagates durable surface titles across tasks", () => {
    expect(isSurfaceRenamable({ kind: "agent", environmentId: "local", threadId: "th1" })).toBe(true);
    expect(isSurfaceRenamable({ kind: "outliner", threadId: "o1" })).toBe(true);
    expect(isSurfaceRenamable({ kind: "canvas", boardId: "b1" })).toBe(true);
    expect(isSurfaceRenamable({ kind: "browser", tabUid: "t1" })).toBe(false);
    expect(
      isSurfaceRenamable({ kind: "terminal", environmentId: "local", threadId: "th1", terminalId: "term-1" }),
    ).toBe(true);
    expect(isSurfaceRenamable({ kind: "picker" })).toBe(false);

    const a = createTask(EMPTY_TIMELINE, "Work", T0)!;
    const b = createTask(a.state, "Side", T0 + 1_000)!;
    let state = linkAgentThread(b.state, a.task.id, { environmentId: "local", threadId: "th1", title: "Old" });
    state = linkAgentThread(state, b.task.id, { environmentId: "local", threadId: "th1", title: "Old" });
    state = updateSurfaceTitleInState(state, { kind: "agent", environmentId: "local", threadId: "th1" }, "Renamed");
    expect(taskAgentLinks(state.tasks.find((t) => t.id === a.task.id)!)[0]?.title).toBe("Renamed");
    expect(taskAgentLinks(state.tasks.find((t) => t.id === b.task.id)!)[0]?.title).toBe("Renamed");
  });

  it("supports atomic batch group, outdent, block step, and batch removal on task.items", () => {
    const a = createTask(EMPTY_TIMELINE, "Work", T0)!;
    let state = linkTab(a.state, a.task.id, "t1");
    state = linkTab(state, a.task.id, "t2");
    state = linkTab(state, a.task.id, "t3");
    state = linkAgentThread(state, a.task.id, { environmentId: "env", threadId: "a1", title: "Chat" });
    const live = new Map([
      ["t1", tab("t1")],
      ["t2", tab("t2")],
      ["t3", tab("t3")],
    ]);

    // Block step [t2, t3] up by 1 -> [t2, t3, t1, a1]
    state = stepTaskItemsBlockInState(state, a.task.id, ["tab:t2", "tab:t3"], -1, live);
    expect(resolveTaskItemOrder(state.tasks[0]!)).toEqual(["tab:t2", "tab:t3", "tab:t1", "agent:env/a1"]);

    // Batch Tab groups [t2, t3] into one split view
    state = groupTaskItemsIntoSplitInState(state, a.task.id, ["tab:t2", "tab:t3"], live);
    let entries = buildTaskSidebarEntries(state.tasks[0]!, live);
    expect(entries[0]?.kind).toBe("split-group");
    if (entries[0]?.kind === "split-group") {
      expect(entries[0].items.map((m) => m.key)).toEqual(["tab:t2", "tab:t3"]);
    }

    // Batch S-Tab outdents both back to flat depth-1 items
    state = outdentTaskItemsInState(state, a.task.id, ["tab:t2", "tab:t3"]);
    entries = buildTaskSidebarEntries(state.tasks[0]!, live);
    expect(entries.every((e) => e.kind === "single")).toBe(true);

    // Atomic batch soft removal of [t1, agent:env/a1]
    state = removeTaskItemsBatch(
      state,
      [
        { taskId: a.task.id, item: { kind: "browser", tabUid: "t1" }, sharedTab: tab("t1") },
        { taskId: a.task.id, item: { kind: "agent", environmentId: "env", threadId: "a1", title: "Chat" } },
      ],
      "soft",
      T0 + 5_000,
    );
    expect(resolveTaskItemOrder(state.tasks[0]!)).toEqual(["tab:t2", "tab:t3"]);
    expect(listTaskClosedItems(state.tasks[0]!)).toHaveLength(2);
  });

  it("dispatches Visual mode keymap in SidebarVimKeySeq when isVisual() is active", () => {
    const calls: string[] = [];
    let visual = false;
    const seq = new SidebarVimKeySeq(
      {
        move: (d) => calls.push(`move:${d}`),
        moveVisual: (d) => calls.push(`visual:${d}`),
        toggleVisual: () => {
          visual = !visual;
          calls.push(`V:${visual}`);
        },
        swapVisualEnd: () => calls.push("swap"),
        clearSelection: () => {
          visual = false;
          calls.push("clear");
        },
        moveTop: () => calls.push("top"),
        moveBottom: () => calls.push("bottom"),
        halfPage: (d) => calls.push(`half:${d}`),
        collapseOrParent: () => calls.push("h"),
        expandOrChild: () => calls.push("l"),
        toggleFold: () => calls.push("za"),
        expandAll: () => calls.push("zR"),
        collapseAll: () => calls.push("zM"),
        open: (s) => calls.push(`open:${s}`),
        splitNew: () => calls.push("split"),
        openBelow: () => calls.push("o"),
        openAbove: () => calls.push("O"),
        edit: (mode) => calls.push(`edit:${String(mode)}`),
        indent: () => calls.push("indent"),
        outdent: () => calls.push("outdent"),
        reorder: (d) => calls.push(`reorder:${d}`),
        closeSoft: () => calls.push("close"),
        removeHard: () => calls.push("hard"),
        assignTasks: () => calls.push("assign"),
        undo: () => calls.push("u"),
        redo: () => calls.push("redo"),
        exitToStage: () => calls.push("esc"),
      },
      undefined,
      () => visual,
    );

    // Normal mode: V enters visual, then visual j/k/o/d/s/m/Tab/S-Tab/J/K/Esc all fire single-key batch verbs.
    expect(seq.feedToken("V")).toBe(true);
    expect(seq.feedToken("j")).toBe(true);
    expect(seq.feedToken("k")).toBe(true);
    expect(seq.feedToken("o")).toBe(true);
    expect(seq.feedToken("d")).toBe(true);
    expect(seq.feedToken("D")).toBe(true);
    expect(seq.feedToken("s")).toBe(true);
    expect(seq.feedToken("<CR>")).toBe(true);
    expect(seq.feedToken("m")).toBe(true);
    expect(seq.feedToken(">")).toBe(true);
    expect(seq.feedToken("<")).toBe(true);
    expect(seq.feedToken("J")).toBe(true);
    expect(seq.feedToken("K")).toBe(true);
    expect(seq.feedToken("<Esc>")).toBe(true);
    // Back in normal mode: j calls move, o calls openBelow.
    expect(seq.feedToken("j")).toBe(true);
    expect(seq.feedToken("o")).toBe(true);

    expect(calls).toEqual([
      "V:true",
      "visual:1",
      "visual:-1",
      "swap",
      "close",
      "hard",
      "split",
      "split",
      "assign",
      "indent",
      "outdent",
      "reorder:1",
      "reorder:-1",
      "clear",
      "move:1",
      "o",
    ]);
  });
});
