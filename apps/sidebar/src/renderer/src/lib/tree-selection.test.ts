import { describe, expect, it } from "vitest";
import {
  applyTreePointerClick,
  computeTreeRange,
  computeTreeSelection,
  connectedSelectionRadius,
  createParentIdAdapter,
  stepTreeVisual,
  swapTreeAnchor,
} from "./tree-selection";

interface SampleRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly selectable: boolean;
}

const rows: SampleRow[] = [
  { id: "task:1", parentId: null, selectable: true },
  { id: "split:a", parentId: "task:1", selectable: true },
  { id: "item:1", parentId: "split:a", selectable: true },
  { id: "item:2", parentId: "split:a", selectable: true },
  { id: "item:3", parentId: "task:1", selectable: true },
  { id: "header:unassigned", parentId: null, selectable: false },
  { id: "tab:1", parentId: "header:unassigned", selectable: true },
  { id: "tab:2", parentId: "header:unassigned", selectable: true },
];

const adapter = createParentIdAdapter(rows, {
  keyOf: (row) => row.id,
  parentKeyOf: (row) => row.parentId,
  isSelectable: (row) => row.selectable,
});

describe("tree-selection", () => {
  it("computes minimal subtree roots and full highlighted keys across arbitrary parentId depth", () => {
    const range = computeTreeRange(rows, "split:a", 4, adapter);
    expect(range.roots.map((r) => r.id)).toEqual(["split:a", "item:3"]);
    expect([...range.keys]).toEqual(["split:a", "item:1", "item:2", "item:3"]);
  });

  it("skips already-covered descendants and non-selectable headers during Visual j/k steps", () => {
    // Anchor on split:a (idx 1) covers item:1 (2) and item:2 (3), so j jumps to item:3 (4)
    expect(stepTreeVisual(rows, "split:a", 1, 1, adapter)).toBe(4);
    // j from item:3 (4) skips header:unassigned (5) straight to tab:1 (6)
    expect(stepTreeVisual(rows, "split:a", 4, 1, adapter)).toBe(6);
    // k from item:3 (4) returns straight to split:a (1)
    expect(stepTreeVisual(rows, "split:a", 4, -1, adapter)).toBe(1);
  });

  it("deduplicates parent and child when both are Cmd+Clicked", () => {
    const sel = computeTreeSelection(rows, 2, { anchor: null, toggledKeys: ["split:a", "item:1", "tab:2"] }, adapter);
    expect(sel.roots.map((r) => r.id)).toEqual(["split:a", "tab:2"]);
    expect([...sel.keys]).toEqual(["split:a", "item:1", "item:2", "tab:2"]);
  });

  it("supports Shift+Click range extend and Cmd+Click toggle lifecycle", () => {
    const empty = { anchor: null, toggledKeys: [] as readonly string[] };
    const shiftRes = applyTreePointerClick(
      rows,
      "item:1",
      empty,
      "item:3",
      { shiftKey: true, toggleKey: false },
      adapter,
    );
    expect(shiftRes).toEqual({ selectedKey: "item:3", anchor: "item:1", toggledKeys: [] });

    // Cmd+Click adds another row on top of an active range
    const addTab = applyTreePointerClick(
      rows,
      shiftRes.selectedKey,
      { anchor: shiftRes.anchor, toggledKeys: shiftRes.toggledKeys },
      "tab:2",
      { shiftKey: false, toggleKey: true },
      adapter,
    );
    expect(addTab.anchor).toBeNull();
    expect(addTab.selectedKey).toBe("tab:2");
    expect(addTab.toggledKeys).toEqual(["item:1", "item:2", "item:3", "tab:2"]);

    // Cmd+Click on an already-selected item removes it
    const removeItem2 = applyTreePointerClick(
      rows,
      addTab.selectedKey,
      { anchor: addTab.anchor, toggledKeys: addTab.toggledKeys },
      "item:2",
      { shiftKey: false, toggleKey: true },
      adapter,
    );
    expect(removeItem2.toggledKeys).toEqual(["item:1", "item:3", "tab:2"]);

    // Plain click collapses back to single selection
    const plain = applyTreePointerClick(
      rows,
      removeItem2.selectedKey,
      { anchor: removeItem2.anchor, toggledKeys: removeItem2.toggledKeys },
      "tab:1",
      { shiftKey: false, toggleKey: false },
      adapter,
    );
    expect(plain).toEqual({ selectedKey: "tab:1", anchor: null, toggledKeys: [] });
  });

  it("collapses Cmd+Click back to normal single selection when only 1 item remains", () => {
    const res = applyTreePointerClick(
      rows,
      "tab:2",
      { anchor: null, toggledKeys: ["tab:1", "tab:2"] },
      "tab:2",
      { shiftKey: false, toggleKey: true },
      adapter,
    );
    expect(res).toEqual({ selectedKey: "tab:1", anchor: null, toggledKeys: [] });
  });

  it("swaps anchor and cursor cleanly and computes connected capsule radii", () => {
    expect(swapTreeAnchor("item:1", "item:3")).toEqual({ anchor: "item:3", selectedKey: "item:1" });
    expect(swapTreeAnchor(null, "item:3")).toBeNull();

    const selected = new Set(["item:1", "item:2", "item:3", "tab:2"]);
    expect(connectedSelectionRadius(rows, 2, selected, (r) => r.id)).toBe("rounded-t-control rounded-b-none");
    expect(connectedSelectionRadius(rows, 3, selected, (r) => r.id)).toBe("rounded-none");
    expect(connectedSelectionRadius(rows, 4, selected, (r) => r.id)).toBe("rounded-t-none rounded-b-control");
    expect(connectedSelectionRadius(rows, 7, selected, (r) => r.id)).toBe("rounded-control");
    expect(connectedSelectionRadius(rows, 0, selected, (r) => r.id)).toBe("rounded-control");
  });
});
