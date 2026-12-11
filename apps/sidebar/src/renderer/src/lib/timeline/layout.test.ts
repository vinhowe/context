import { describe, expect, it } from "vitest";
import {
  closePane,
  cycleFocus,
  focusNeighbor,
  listLeaves,
  openSurfaceInLayout,
  parseWorkspaceLayout,
  pruneDeadBrowserTabs,
  removeSurfaceFromLayout,
  setSplitRatio,
  singlePaneLayout,
  splitPane,
  syncBrowserTabInLayout,
  toggleZoom,
} from "./layout";

describe("workspace multiplexer layout tree", () => {
  it("splits, focuses, zooms, and collapses panes cleanly", () => {
    const base = singlePaneLayout({ kind: "browser", tabUid: "tab-1" }, "p1");
    const split = splitPane(base, "p1", "row", { kind: "agent", environmentId: "local", threadId: "t1" });
    const leaves = listLeaves(split.root);
    expect(leaves).toHaveLength(2);
    expect(split.focusedPaneId).toBe(leaves[1]?.id);
    expect(split.zoomedPaneId).toBeNull();

    const zoomed = toggleZoom(split);
    expect(zoomed.zoomedPaneId).toBe(leaves[1]?.id);
    expect(toggleZoom(zoomed).zoomedPaneId).toBeNull();

    const closed = closePane(zoomed, leaves[1]!.id);
    expect(closed).not.toBeNull();
    expect(listLeaves(closed!.root)).toHaveLength(1);
    expect(closed!.focusedPaneId).toBe("p1");
    expect(closed!.zoomedPaneId).toBeNull();
    expect(closePane(closed!, "p1")).toBeNull();
  });

  it("navigates geometrically across an L-shaped 3-pane layout", () => {
    // [ p1 (browser) | p2 (agent) / p3 (canvas) ]
    const a = singlePaneLayout({ kind: "browser", tabUid: "tab-1" }, "p1");
    const b = splitPane(a, "p1", "row", { kind: "agent", environmentId: "local", threadId: "t1" });
    const p2Id = listLeaves(b.root)[1]!.id;
    const c = splitPane(b, p2Id, "col", { kind: "canvas", boardId: "b1" });
    const p3Id = listLeaves(c.root)[2]!.id;

    expect(c.focusedPaneId).toBe(p3Id);
    expect(focusNeighbor(c, "up").focusedPaneId).toBe(p2Id);
    expect(focusNeighbor(c, "left").focusedPaneId).toBe("p1");
    const onLeft = focusNeighbor(c, "left");
    expect(focusNeighbor(onLeft, "right").focusedPaneId).toBe(p2Id);
    expect(cycleFocus(c, 1).focusedPaneId).toBe("p1");
    expect(cycleFocus(onLeft, -1).focusedPaneId).toBe(p3Id);
  });

  it("focuses existing pane instead of duplicating an already-visible surface", () => {
    const a = singlePaneLayout({ kind: "browser", tabUid: "tab-1" }, "p1");
    const b = openSurfaceInLayout(a, { kind: "outliner", threadId: "o1" }, "split-right");
    expect(listLeaves(b.root)).toHaveLength(2);
    expect(b.focusedPaneId).not.toBe("p1");

    const refocused = openSurfaceInLayout(b, { kind: "browser", tabUid: "tab-1" }, "focus-or-replace");
    expect(listLeaves(refocused.root)).toHaveLength(2);
    expect(refocused.focusedPaneId).toBe("p1");
  });

  it("clamps split ratios, prunes closed browser tabs, and round-trips through parse", () => {
    const a = singlePaneLayout({ kind: "browser", tabUid: "tab-dead" }, "p1");
    const b = splitPane(a, "p1", "row", { kind: "canvas", boardId: "board-1" });
    const splitId = b.root.kind === "split" ? b.root.id : "";
    const resized = setSplitRatio(b, splitId, 0.99);
    expect(resized.root.kind === "split" ? resized.root.ratio : 0).toBe(0.85);

    const pruned = pruneDeadBrowserTabs(resized, new Set(["other-tab"]));
    expect(listLeaves(pruned.root)[0]?.surface).toEqual({ kind: "picker" });

    const parsed = parseWorkspaceLayout(JSON.parse(JSON.stringify(pruned)));
    expect(parsed).toEqual(pruned);
  });

  it("replaces an existing same-kind pane instead of clobbering a focused sibling of another kind", () => {
    const base = singlePaneLayout({ kind: "browser", tabUid: "tab-1" }, "p-browser");
    const split = splitPane(base, "p-browser", "row", { kind: "agent", environmentId: "local", threadId: "t1" });
    const agentPaneId = listLeaves(split.root)[1]!.id;
    expect(split.focusedPaneId).toBe(agentPaneId);

    // Opening another browser tab while Agent is focused swaps the Browser pane and keeps Agent intact.
    const swapped = openSurfaceInLayout(split, { kind: "browser", tabUid: "tab-2" }, "focus-or-replace");
    const leaves = listLeaves(swapped.root);
    expect(leaves.map((l) => l.surface)).toEqual([
      { kind: "browser", tabUid: "tab-2" },
      { kind: "agent", environmentId: "local", threadId: "t1" },
    ]);
    expect(swapped.focusedPaneId).toBe("p-browser");

    // Keyboard tab cycling (syncBrowserTabInLayout) updates the browser pane without clobbering Agent-only layouts.
    const cycled = syncBrowserTabInLayout(swapped, "tab-3");
    expect(listLeaves(cycled.root)[0]?.surface).toEqual({ kind: "browser", tabUid: "tab-3" });
    const agentOnly = singlePaneLayout({ kind: "agent", environmentId: "local", threadId: "t1" }, "p-agent");
    expect(syncBrowserTabInLayout(agentOnly, "tab-3")).toBe(agentOnly);

    // Clicking a browser tab while zoomed on the Agent pane unzooms so the tab actually shows.
    const zoomedOnAgent = toggleZoom(split, agentPaneId);
    expect(zoomedOnAgent.zoomedPaneId).toBe(agentPaneId);
    const unzoomedToBrowser = openSurfaceInLayout(
      zoomedOnAgent,
      { kind: "browser", tabUid: "tab-4" },
      "focus-or-replace",
    );
    expect(unzoomedToBrowser.focusedPaneId).toBe("p-browser");
    expect(unzoomedToBrowser.zoomedPaneId).toBeNull();
  });

  it("fills a focused picker on split and prunes unlinked surfaces cleanly", () => {
    const empty = singlePaneLayout({ kind: "picker" }, "p-empty");
    const filled = openSurfaceInLayout(empty, { kind: "agent", environmentId: "local", threadId: "t1" }, "split-right");
    expect(listLeaves(filled.root)).toEqual([
      { kind: "leaf", id: "p-empty", surface: { kind: "agent", environmentId: "local", threadId: "t1" } },
    ]);

    const two = openSurfaceInLayout(filled, { kind: "agent", environmentId: "local", threadId: "t2" }, "split-right");
    expect(listLeaves(two.root)).toHaveLength(2);

    const afterRemoveOne = removeSurfaceFromLayout(two, "agent:local/t2");
    expect(listLeaves(afterRemoveOne!.root).map((l) => l.surface)).toEqual([
      { kind: "agent", environmentId: "local", threadId: "t1" },
    ]);

    const afterRemoveLast = removeSurfaceFromLayout(afterRemoveOne, "agent:local/t1");
    expect(listLeaves(afterRemoveLast!.root).map((l) => l.surface)).toEqual([{ kind: "picker" }]);
  });

  it("equalizes contiguous same-axis splits tmux-style (3-way and 4-way) and rebalances on close", () => {
    const one = singlePaneLayout({ kind: "browser", tabUid: "t1" }, "p1");
    const two = splitPane(one, "p1", "row", { kind: "browser", tabUid: "t2" });
    const p2Id = listLeaves(two.root)[1]!.id;
    const three = splitPane(two, p2Id, "row", { kind: "browser", tabUid: "t3" });
    expect(three.root.kind).toBe("split");
    if (three.root.kind === "split") {
      expect(three.root.ratio).toBe(0.333);
      expect(three.root.second.kind).toBe("split");
      if (three.root.second.kind === "split") expect(three.root.second.ratio).toBe(0.5);
    }

    const p3Id = listLeaves(three.root)[2]!.id;
    const four = splitPane(three, p3Id, "row", { kind: "browser", tabUid: "t4" });
    if (four.root.kind === "split") expect(four.root.ratio).toBe(0.25);

    // Closing back down from 3 to 2 rebalances to 50/50.
    const backToTwo = closePane(three, p3Id)!;
    expect(backToTwo.root.kind === "split" ? backToTwo.root.ratio : 0).toBe(0.5);

    // L-shaped perpendicular split keeps 50% width for the stacked column.
    const lShape = splitPane(two, p2Id, "col", { kind: "agent", environmentId: "local", threadId: "a1" });
    expect(lShape.root.kind === "split" ? lShape.root.ratio : 0).toBe(0.5);
  });
});
