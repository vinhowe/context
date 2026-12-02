import { describe, expect, it } from "vitest";
import { localModel } from "$shared/livestore/local";
import type { Entry, Id, Model } from "$shared/model";
import { inThreadOrder, movedIn } from "$shared/threadorder";
import { buildRows, isRow, type Row, type Seen } from "./outline";
import { reorderThreadOf, shownSiblings } from "./reorder";

function makeEntryModel(entries: readonly [Id, Id[]][]): { model: Model; seen: Seen } {
  const model = localModel();
  let seq = 0;
  for (const [id] of entries) {
    model.apply({
      id: `E${seq++}`,
      at: `2026-11-29T12:${String(seq).padStart(2, "0")}:00.000Z`,
      actor: "you",
      device: "test",
      type: "create",
      data: { entry: id, text: id },
    });
  }
  for (const [id, parents] of entries) {
    for (const thread of parents) {
      model.apply({
        id: `E${seq++}`,
        at: `2026-11-29T13:${String(seq).padStart(2, "0")}:00.000Z`,
        actor: "you",
        device: "test",
        type: "file",
        data: { entry: id, thread },
      });
    }
  }
  const seen: Seen = {
    members: (t) => model.members(t),
    inOrder: (t, items) => inThreadOrder(model, t, items),
  };
  return { model, seen };
}

describe("reorder (nested J / K reordering)", () => {
  it("resolves the parent thread at depth 0 and nested depths, while excluding non-ordered views", () => {
    const { model } = makeEntryModel([["e1", []]]);
    const e1: Entry = model.get("e1")!;
    const makeRow = (over: Partial<Row>): Row => ({
      key: "root/e1",
      entry: e1,
      depth: 0,
      visualDepth: 0,
      context: "root",
      thread: false,
      expanded: false,
      section: null,
      ...over,
    });

    expect(reorderThreadOf(makeRow({ key: "root/e1", depth: 0, context: "root" }), "root")).toBe("root");
    expect(reorderThreadOf(makeRow({ key: "root/sub/e1", depth: 1, context: "sub" }), "root")).toBe("sub");
    expect(
      reorderThreadOf(makeRow({ key: "today/sub/sub2/e1", depth: 2, context: "sub2", section: "today" }), "today-id"),
    ).toBe("sub2");
    expect(reorderThreadOf(makeRow({ key: "root/closed/e1", depth: 1, context: "root" }), "root")).toBeUndefined();
    expect(
      reorderThreadOf(makeRow({ key: "areas/a1/e1", depth: 1, context: "a1", section: "areas" }), undefined),
    ).toBeUndefined();
    expect(
      reorderThreadOf(makeRow({ key: "/p1/e1", depth: 1, context: "p1", section: "recent" }), undefined),
    ).toBeUndefined();
    expect(
      reorderThreadOf(makeRow({ key: "links/e1", depth: 0, context: "other", section: "links" }), "root"),
    ).toBeUndefined();
    expect(reorderThreadOf(makeRow({ key: "links/l1/e1", depth: 1, context: "l1", section: "links" }), "root")).toBe(
      "l1",
    );
  });

  it("reorders visible siblings in a nested fold without colliding when the same subthread is expanded twice", () => {
    const { model, seen } = makeEntryModel([
      ["root", []],
      ["a", ["root"]],
      ["b", ["root"]],
      ["shared", ["a", "b"]],
      ["c1", ["shared"]],
      ["c2", ["shared"]],
      ["c3", ["shared"]],
      ["grand", ["c1"]],
    ]);
    const root = model.get("root")!;
    const open = {
      expanded: ["root/a", "root/b", "root/a/shared", "root/b/shared", "root/a/shared/c1"],
      shut: [],
    };
    const rows = buildRows(seen, root, [], open);

    const rowInA = rows.find((l): l is Row => isRow(l) && l.key === "root/a/shared/c2")!;
    expect(rowInA).toBeDefined();
    expect(reorderThreadOf(rowInA, "root")).toBe("shared");
    const siblings = shownSiblings(rows, rowInA);
    expect(siblings).toEqual(["c1", "c2", "c3"]);

    const all = seen.inOrder!("shared", seen.members("shared")).map((e) => e.id);
    const nextOrder = movedIn(all, siblings, "c2", -1)!;
    expect(nextOrder).toEqual(["c2", "c1", "c3"]);

    model.apply({
      id: "E999",
      at: "2026-11-29T14:00:00.000Z",
      actor: "you",
      device: "test",
      type: "order",
      data: { thread: "shared", order: nextOrder },
    });

    const after = buildRows(seen, root, [], open);
    const keysInA = after.filter((l): l is Row => isRow(l) && l.key.startsWith("root/a/shared/")).map((l) => l.key);
    expect(keysInA).toEqual(["root/a/shared/c2", "root/a/shared/c1", "root/a/shared/c1/grand", "root/a/shared/c3"]);
  });
});
