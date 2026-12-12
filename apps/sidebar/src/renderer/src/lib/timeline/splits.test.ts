import { describe, expect, it } from "vitest";
import { localModel } from "$shared/model";
import { plainTitleOf, UNMASKED } from "../refchips";
import { listLeaves, singlePaneLayout } from "./layout";
import {
  closeTaskLink,
  createTask,
  EMPTY_TIMELINE,
  linkAgentThread,
  linkOutlinerThread,
  linkTab,
  recordTaskItemFocus,
  setTaskLayout,
} from "./model";
import {
  closePaneAndSyncGroups,
  fallbackLayoutForTask,
  fallbackSurfaceAfterTabClose,
  openSurfaceChromeStyle,
  reconcileClosedBrowserPanes,
} from "./splits";
import { buildTaskSidebarEntries, reorderTaskItem, unsplitTaskGroup } from "./task-items";
import { buildLiveTitleMap } from "./titles";

const T0 = Date.UTC(2026, 11, 11, 19, 0, 0);

describe("Chrome-style split groups & closed-tab fallbacks", () => {
  it("switches cleanly to a third item without overwriting an active split, and restores the split when returning", () => {
    const tabA = { kind: "browser", tabUid: "u1" } as const;
    const chatB = { kind: "agent", environmentId: "env", threadId: "c1" } as const;
    const tabC = { kind: "browser", tabUid: "u2" } as const;

    // Start on [tabA], split right with [chatB] -> [tabA | chatB].
    const s1 = openSurfaceChromeStyle(singlePaneLayout(tabA, "p1"), [], chatB, "split-right");
    expect(listLeaves(s1.layout.root).map((l) => l.surface)).toEqual([tabA, chatB]);
    expect(s1.splitGroups).toHaveLength(1);

    // Plain-click tabC -> switches to full-width [tabC], keeping [tabA | chatB] remembered intact!
    const s2 = openSurfaceChromeStyle(s1.layout, s1.splitGroups, tabC, "focus-or-replace");
    expect(listLeaves(s2.layout.root).map((l) => l.surface)).toEqual([tabC]);
    expect(s2.splitGroups).toHaveLength(1);

    // Plain-click tabA -> restores [tabA | chatB] with tabA focused!
    const s3 = openSurfaceChromeStyle(s2.layout, s2.splitGroups, tabA, "focus-or-replace");
    expect(listLeaves(s3.layout.root).map((l) => l.surface)).toEqual([tabA, chatB]);
    expect(s3.layout.focusedPaneId).toBe("p1");

    // Closing chatB collapses [tabA | chatB] back to [tabA] and removes the split group.
    const chatPaneId = listLeaves(s3.layout.root)[1]!.id;
    const s4 = closePaneAndSyncGroups(s3.layout, s3.splitGroups, chatPaneId)!;
    expect(listLeaves(s4.layout.root).map((l) => l.surface)).toEqual([tabA]);
    expect(s4.splitGroups).toEqual([]);
  });

  it("collapses closed split tabs and falls back to the task's next live item on single-pane close", () => {
    const a = createTask(EMPTY_TIMELINE, "Context app", T0)!;
    let state = linkAgentThread(a.state, a.task.id, { environmentId: "env", threadId: "c1", title: "Chat" });
    state = linkTab(state, a.task.id, "u1");
    state = recordTaskItemFocus(state, a.task.id, "agent:env/c1");
    const task = state.tasks[0]!;

    // Closing a tab in a split collapses back to the surviving pane (no dead picker!).
    const split = openSurfaceChromeStyle(
      singlePaneLayout({ kind: "agent", environmentId: "env", threadId: "c1" }, "p1"),
      [],
      { kind: "browser", tabUid: "u1" },
      "split-right",
    ).layout;
    const afterSplitClose = reconcileClosedBrowserPanes(split, new Set(), (uid) =>
      fallbackSurfaceAfterTabClose(task, uid),
    );
    expect(listLeaves(afterSplitClose.root).map((l) => l.surface)).toEqual([
      { kind: "agent", environmentId: "env", threadId: "c1" },
    ]);

    // Closing the sole browser tab falls back to the task's MRU chat instead of picker.
    const solo = singlePaneLayout({ kind: "browser", tabUid: "u1" }, "p2");
    const afterSoloClose = reconcileClosedBrowserPanes(solo, new Set(), (uid) =>
      fallbackSurfaceAfterTabClose(task, uid),
    );
    expect(listLeaves(afterSoloClose.root).map((l) => l.surface)).toEqual([
      { kind: "agent", environmentId: "env", threadId: "c1" },
    ]);
  });

  it("restores the most recent saved split or item on dd/close, and lands on picker only when the task is emptied", () => {
    const a = createTask(EMPTY_TIMELINE, "Context app", T0)!;
    const chat = { kind: "agent", environmentId: "env", threadId: "c1" } as const;
    const note = { kind: "outliner", threadId: "o1" } as const;
    const tab = { kind: "browser", tabUid: "u1" } as const;
    let state = linkAgentThread(a.state, a.task.id, { environmentId: "env", threadId: "c1", title: "Chat" });
    state = linkOutlinerThread(state, a.task.id, { threadId: "o1", title: "Notes" });
    state = linkTab(state, a.task.id, "u1");

    // Build saved split [chat | note], then switch to single-pane [tab].
    const splitRes = openSurfaceChromeStyle(singlePaneLayout(chat, "p1"), [], note, "split-right");
    const tabRes = openSurfaceChromeStyle(splitRes.layout, splitRes.splitGroups, tab, "focus-or-replace");
    state = setTaskLayout(state, a.task.id, tabRes.layout, tabRes.splitGroups);
    state = recordTaskItemFocus(state, a.task.id, "agent:env/c1");
    state = recordTaskItemFocus(state, a.task.id, "tab:u1");

    // Closing [tab] restores the MRU saved split [chat | note] focused on chat (matching Option+Tab).
    const taskWithTab = state.tasks[0]!;
    const afterTabClose = fallbackLayoutForTask(taskWithTab, "tab:u1");
    expect(listLeaves(afterTabClose.root).map((l) => l.surface)).toEqual([chat, note]);
    expect(afterTabClose.focusedPaneId).toBe("p1");

    // Closing the active single-pane agent via dd (`closeTaskLink`) falls back to the remaining note, not picker.
    let singleState = setTaskLayout(state, a.task.id, singlePaneLayout(chat, "p_chat"), []);
    singleState = recordTaskItemFocus(singleState, a.task.id, "outliner:o1");
    singleState = recordTaskItemFocus(singleState, a.task.id, "agent:env/c1");
    const afterDdChat = closeTaskLink(
      singleState,
      a.task.id,
      { kind: "agent", environmentId: "env", threadId: "c1", title: "Chat" },
      T0 + 1000,
    );
    expect(listLeaves(afterDdChat.tasks[0]!.layout!.root).map((l) => l.surface)).toEqual([note]);

    // Closing the last remaining item in a task lands on picker (staying in the current task).
    const lone = createTask(EMPTY_TIMELINE, "Solo", T0)!;
    let loneState = linkOutlinerThread(lone.state, lone.task.id, { threadId: "only", title: "Only" });
    loneState = setTaskLayout(loneState, lone.task.id, singlePaneLayout({ kind: "outliner", threadId: "only" }, "p0"));
    const afterLast = closeTaskLink(loneState, lone.task.id, { kind: "outliner", threadId: "only", title: "Only" }, T0);
    expect(afterLast.activeTaskId).toBe(lone.task.id);
    expect(listLeaves(afterLast.tasks[0]!.layout!.root).map((l) => l.surface)).toEqual([{ kind: "picker" }]);
  });

  it("plainTitleOf expands [[ID]] entry references cleanly and guards against cycles", () => {
    const m = localModel();
    const base = { actor: "you" as const, device: "test" };
    m.apply({
      ...base,
      id: "e1",
      at: "2026-12-11T00:00:00Z",
      type: "create",
      data: { entry: "01EPISIM", text: "episim" },
    });
    m.apply({
      ...base,
      id: "e2",
      at: "2026-12-11T00:00:01Z",
      type: "title",
      data: { entry: "01EPISIM", title: "episim" },
    });
    m.apply({
      ...base,
      id: "e3",
      at: "2026-12-11T00:00:02Z",
      type: "create",
      data: { entry: "01REF", text: "[[01EPISIM]] notes" },
    });
    m.apply({
      ...base,
      id: "e4",
      at: "2026-12-11T00:00:03Z",
      type: "create",
      data: { entry: "01SELF", text: "[[01SELF]]" },
    });

    expect(plainTitleOf(m, m.get("01REF"), UNMASKED)).toBe("episim notes");
    expect(plainTitleOf(m, m.get("01SELF"), UNMASKED)).toBe("[[01SELF]]");
  });

  it("groups split members contiguously, supports arbitrary reorder, and separates splits cleanly", () => {
    const a = createTask(EMPTY_TIMELINE, "Work", T0)!;
    let state = linkAgentThread(a.state, a.task.id, { environmentId: "env", threadId: "c1", title: "everything" });
    state = linkAgentThread(state, a.task.id, { environmentId: "env", threadId: "c2", title: "Audit" });
    state = linkAgentThread(state, a.task.id, { environmentId: "env", threadId: "c3", title: "Migrating" });
    const split = openSurfaceChromeStyle(
      singlePaneLayout({ kind: "agent", environmentId: "env", threadId: "c1" }, "p1"),
      [],
      { kind: "agent", environmentId: "env", threadId: "c3" },
      "split-right",
    );
    const task = { ...state.tasks[0]!, layout: split.layout, splitGroups: split.splitGroups };

    // Split members c1 and c3 render contiguously inside one split-group entry (not split across c2!).
    const entries = buildTaskSidebarEntries(task, new Map());
    expect(
      entries.map((e) => (e.kind === "split-group" ? `split:${e.items.map((i) => i.key).join("+")}` : e.item.key)),
    ).toEqual(["split:agent:env/c1+agent:env/c3", "agent:env/c2"]);

    // Reorder standalone item c2 before the split group.
    const reordered = reorderTaskItem(task, "agent:env/c2", "agent:env/c1", "before");
    expect(
      buildTaskSidebarEntries(reordered, new Map()).map((e) =>
        e.kind === "split-group" ? `split:${e.items.map((i) => i.key).join("+")}` : e.item.key,
      ),
    ).toEqual(["agent:env/c2", "split:agent:env/c1+agent:env/c3"]);

    // Separating the split unlinks the pair into independent rows while keeping all items in the task.
    const separated = unsplitTaskGroup(reordered, "agent:env/c1");
    expect(separated.splitGroups).toBeUndefined();
    expect(listLeaves(separated.layout!.root)).toHaveLength(1);
    expect(buildTaskSidebarEntries(separated, new Map()).every((e) => e.kind === "single")).toBe(true);
  });

  it("resolves live titles for agent, outliner, and canvas links over stale or raw-ID cached titles", () => {
    const a = createTask(EMPTY_TIMELINE, "Work", T0)!;
    const state = linkAgentThread(a.state, a.task.id, {
      environmentId: "env",
      threadId: "thread:project:abc123",
      title: "thread:project:abc123",
    });
    const liveTitles = buildLiveTitleMap({
      agentThreads: [
        {
          key: "env/thread:project:abc123",
          environmentId: "env",
          threadId: "thread:project:abc123",
          title: "Fix external URL routing",
          projectName: "note-agent",
          machineLabel: "local",
          archived: false,
        },
      ],
      outlinerThreads: [],
      canvasBoards: [],
    });
    const entries = buildTaskSidebarEntries(state.tasks[0]!, new Map(), liveTitles);
    expect(entries[0]?.kind === "single" && entries[0].item.kind === "agent" && entries[0].item.link.title).toBe(
      "Fix external URL routing",
    );
  });
});
