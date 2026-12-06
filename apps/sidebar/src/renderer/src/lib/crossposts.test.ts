import { describe, expect, it } from "vitest";
import { localModel } from "$shared/model";
import type { Draft, Id } from "$shared/model";
import { crossPostsOf, groupOutline, newRowPreview } from "./crossposts";
import { isGroup, isRow, type GroupLine, type Line, type Row } from "./outline";

function seed(drafts: Draft[]) {
  const model = localModel();
  drafts.forEach((d, i) => {
    model.apply({ id: `E${String(i + 1)}`, at: "2026-12-01T12:00:00.000Z", actor: "you", device: "test", ...d });
  });
  return model;
}

function rowOf(
  model: ReturnType<typeof localModel>,
  entryId: Id,
  context: Id | null,
  extra: Partial<Pick<Row, "key" | "depth" | "section" | "thread" | "expanded">> = {},
): Row {
  const depth = extra.depth ?? 0;
  return {
    key: extra.key ?? `today/${entryId}`,
    entry: model.get(entryId)!,
    depth,
    visualDepth: depth,
    context,
    thread: extra.thread ?? false,
    expanded: extra.expanded ?? false,
    section: extra.section ?? null,
  };
}

describe("groupOutline", () => {
  it("coalesces consecutive siblings with the same cross-post parents under one GroupLine", () => {
    const model = seed([
      { type: "create", data: { entry: "day", text: "Today" } },
      { type: "buffer", data: { thread: "day", span: "day", of: "2026-12-01" } },
      { type: "create", data: { entry: "ctx", text: "context app" } },
      { type: "create", data: { entry: "a", text: "First thought" } },
      { type: "file", data: { entry: "a", thread: "day" } },
      { type: "file", data: { entry: "a", thread: "ctx" } },
      { type: "create", data: { entry: "b", text: "Second thought" } },
      { type: "file", data: { entry: "b", thread: "day" } },
      { type: "file", data: { entry: "b", thread: "ctx" } },
    ]);
    const raw: Line[] = [
      rowOf(model, "a", "day", { section: "today" }),
      rowOf(model, "b", "day", { section: "today" }),
    ];

    const out = groupOutline(raw, { model, shut: [], atGlance: true });
    expect(out).toHaveLength(3);
    expect(isGroup(out[0])).toBe(true);
    const g = out[0] as GroupLine;
    expect(g.parents.map((p) => p.id)).toEqual(["ctx"]);
    expect(g.visualDepth).toBe(1);
    expect(g.count).toBe(2);
    expect(g.expanded).toBe(true);
    expect(g.firstEntry).toBe("a");

    expect(out[1]?.visualDepth).toBe(2);
    expect(out[2]?.visualDepth).toBe(2);
    expect(isRow(out[1]) && out[1].groupKey).toBe(g.key);
    expect(isRow(out[2]) && out[2].groupKey).toBe(g.key);
  });

  it("keeps GroupLine visible when a bullet becomes a thread (has children) and propagates visualDepth to descendants", () => {
    const model = seed([
      { type: "create", data: { entry: "day", text: "Today" } },
      { type: "buffer", data: { thread: "day", span: "day", of: "2026-12-01" } },
      { type: "create", data: { entry: "res", text: "research" } },
      { type: "create", data: { entry: "a", text: "First item" } },
      { type: "file", data: { entry: "a", thread: "day" } },
      { type: "file", data: { entry: "a", thread: "res" } },
      { type: "create", data: { entry: "b", text: "Child item" } },
      { type: "file", data: { entry: "b", thread: "a" } },
      { type: "create", data: { entry: "c", text: "Grandchild item" } },
      { type: "file", data: { entry: "c", thread: "b" } },
      { type: "create", data: { entry: "d", text: "Sibling under research" } },
      { type: "file", data: { entry: "d", thread: "day" } },
      { type: "file", data: { entry: "d", thread: "res" } },
    ]);
    const raw: Line[] = [
      rowOf(model, "a", "day", { key: "day/a", depth: 0, thread: true, expanded: true }),
      rowOf(model, "b", "a", { key: "day/a/b", depth: 1, thread: true, expanded: true }),
      rowOf(model, "c", "b", { key: "day/a/b/c", depth: 2 }),
      rowOf(model, "d", "day", { key: "day/d", depth: 0 }),
    ];

    const out = groupOutline(raw, { model, shut: [] });
    // One GroupLine covering both `a` (with its open subtree `b`, `c`) and `d`:
    expect(out.map((l) => (isGroup(l) ? `@group:${l.parents.map((p) => p.id).join(",")}` : l.key))).toEqual([
      "@group:res",
      "day/a",
      "day/a/b",
      "day/a/b/c",
      "day/d",
    ]);
    // Monotonic visual depths: GroupLine=0, a=1, b=2, c=3, d=1
    expect(out.map((l) => l.visualDepth)).toEqual([0, 1, 2, 3, 1]);
    expect((out[0] as GroupLine).count).toBe(2);
  });

  it("folds an entire GroupLine run (including nested children) when its key is in shut", () => {
    const model = seed([
      { type: "create", data: { entry: "day", text: "Today" } },
      { type: "buffer", data: { thread: "day", span: "day", of: "2026-12-01" } },
      { type: "create", data: { entry: "res", text: "research" } },
      { type: "create", data: { entry: "a", text: "First" } },
      { type: "file", data: { entry: "a", thread: "day" } },
      { type: "file", data: { entry: "a", thread: "res" } },
      { type: "create", data: { entry: "b", text: "Child" } },
      { type: "file", data: { entry: "b", thread: "a" } },
      { type: "create", data: { entry: "p", text: "Plain" } },
      { type: "file", data: { entry: "p", thread: "day" } },
    ]);
    const raw: Line[] = [
      rowOf(model, "a", "day", { key: "day/a", depth: 0, thread: true, expanded: true }),
      rowOf(model, "b", "a", { key: "day/a/b", depth: 1 }),
      rowOf(model, "p", "day", { key: "day/p", depth: 0 }),
    ];

    const open = groupOutline(raw, { model, shut: [] });
    const gKey = open[0]!.key;
    const folded = groupOutline(raw, { model, shut: [gKey] });

    expect(folded).toHaveLength(2);
    expect(isGroup(folded[0])).toBe(true);
    expect((folded[0] as GroupLine).expanded).toBe(false);
    expect((folded[0] as GroupLine).count).toBe(1);
    expect(folded[1]?.key).toBe("day/p");
    expect(folded[1]?.visualDepth).toBe(0);
  });

  it("treats the same parent set in different filing orders as one run and disambiguates non-adjacent runs", () => {
    const model = seed([
      { type: "create", data: { entry: "day", text: "Today" } },
      { type: "buffer", data: { thread: "day", span: "day", of: "2026-12-01" } },
      { type: "create", data: { entry: "p1", text: "alpha" } },
      { type: "create", data: { entry: "p2", text: "beta" } },
      { type: "create", data: { entry: "a", text: "One" } },
      { type: "file", data: { entry: "a", thread: "day" } },
      { type: "file", data: { entry: "a", thread: "p1" } },
      { type: "file", data: { entry: "a", thread: "p2" } },
      { type: "create", data: { entry: "b", text: "Two" } },
      { type: "file", data: { entry: "b", thread: "day" } },
      { type: "file", data: { entry: "b", thread: "p2" } },
      { type: "file", data: { entry: "b", thread: "p1" } },
      { type: "create", data: { entry: "mid", text: "Plain divider" } },
      { type: "file", data: { entry: "mid", thread: "day" } },
      { type: "create", data: { entry: "c", text: "Three" } },
      { type: "file", data: { entry: "c", thread: "day" } },
      { type: "file", data: { entry: "c", thread: "p1" } },
      { type: "file", data: { entry: "c", thread: "p2" } },
    ]);
    const raw: Line[] = [
      rowOf(model, "a", "day", { key: "day/a" }),
      rowOf(model, "b", "day", { key: "day/b" }),
      rowOf(model, "mid", "day", { key: "day/mid" }),
      rowOf(model, "c", "day", { key: "day/c" }),
    ];

    const out = groupOutline(raw, { model, shut: [] });
    const groups = out.filter(isGroup);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.count).toBe(2);
    expect(groups[1]?.count).toBe(1);
    expect(groups[0]?.key).not.toBe(groups[1]?.key);
  });

  it("suppresses cross-posts only in thread-index sections (recent / areas), never on thread rows", () => {
    const model = seed([
      { type: "create", data: { entry: "day", text: "Today" } },
      { type: "buffer", data: { thread: "day", span: "day", of: "2026-12-01" } },
      { type: "create", data: { entry: "res", text: "research" } },
      { type: "create", data: { entry: "a", text: "Parent bullet" } },
      { type: "file", data: { entry: "a", thread: "day" } },
      { type: "file", data: { entry: "a", thread: "res" } },
    ]);
    expect(crossPostsOf(model, rowOf(model, "a", "day", { thread: true, section: null }))).toHaveLength(1);
    expect(crossPostsOf(model, rowOf(model, "a", "day", { thread: true, section: "today" }))).toHaveLength(1);
    expect(crossPostsOf(model, rowOf(model, "a", "day", { thread: true, section: "recent" }))).toEqual([]);
    expect(crossPostsOf(model, rowOf(model, "a", "day", { thread: true, section: "areas" }))).toEqual([]);
  });

  it("computes NewRow preview depth and merges matching extra parents into an enclosing GroupLine", () => {
    const model = seed([
      { type: "create", data: { entry: "day", text: "Today" } },
      { type: "buffer", data: { thread: "day", span: "day", of: "2026-12-01" } },
      { type: "create", data: { entry: "res", text: "research" } },
      { type: "create", data: { entry: "des", text: "design" } },
      { type: "create", data: { entry: "a", text: "Parent" } },
      { type: "file", data: { entry: "a", thread: "day" } },
      { type: "file", data: { entry: "a", thread: "res" } },
      { type: "create", data: { entry: "b", text: "Child" } },
      { type: "file", data: { entry: "b", thread: "a" } },
    ]);
    const rows = groupOutline(
      [
        rowOf(model, "a", "day", { key: "day/a", depth: 0, thread: true, expanded: true }),
        rowOf(model, "b", "a", { key: "day/a/b", depth: 1 }),
      ],
      { model, shut: [] },
    );

    // Sibling after `a` (at end of `a`'s subtree `day/a/b`) with matching `res` merges into GroupLine:
    const matching = newRowPreview(
      rows,
      model,
      { at: "day/a/b", above: false, depth: 0, context: "day", extra: ["res"] },
      false,
    );
    expect(matching).toEqual({ baseDepth: 0, rowDepth: 1, previewParents: [] });

    // Child of `a` (`parent: day/a`) sits at visualDepth 2 (a is at 1):
    const child = newRowPreview(
      rows,
      model,
      { at: "day/a/b", above: false, depth: 1, parent: "day/a", context: "a", extra: [] },
      false,
    );
    expect(child).toEqual({ baseDepth: 2, rowDepth: 2, previewParents: [] });

    // Child of `a` with `#design` previews `design` at depth 2 and bullet at depth 3:
    const childWithCross = newRowPreview(
      rows,
      model,
      { at: "day/a/b", above: false, depth: 1, parent: "day/a", context: "a", extra: ["des"] },
      false,
    );
    expect(childWithCross.baseDepth).toBe(2);
    expect(childWithCross.rowDepth).toBe(3);
    expect(childWithCross.previewParents.map((p) => p.id)).toEqual(["des"]);
  });

  it("surfaces day-buffer origins as group headers in Linked from while skipping buffers on normal rows", () => {
    const model = seed([
      { type: "create", data: { entry: "day1", text: "Saturday, December 5, 2026" } },
      { type: "buffer", data: { thread: "day1", span: "day", of: "2026-12-05" } },
      { type: "create", data: { entry: "day0", text: "Thursday, December 3, 2026" } },
      { type: "buffer", data: { thread: "day0", span: "day", of: "2026-12-03" } },
      { type: "create", data: { entry: "res", text: "research" } },
      { type: "create", data: { entry: "a", text: "read paper [[res]]" } },
      { type: "file", data: { entry: "a", thread: "day1" } },
      { type: "create", data: { entry: "b", text: "older note [[res]]" } },
      { type: "file", data: { entry: "b", thread: "day0" } },
    ]);
    const linked = groupOutline(
      [
        rowOf(model, "a", null, { key: "links/a", depth: 0, section: "links" }),
        rowOf(model, "b", null, { key: "links/b", depth: 0, section: "links" }),
      ],
      { model, shut: [], today: "2026-12-05" },
    );
    const groups = linked.filter((l) => "parents" in l);
    expect(groups.map((g) => g.parents.map((p) => p.title))).toEqual([["Today, Sat Dec 5"], ["Thu Dec 3"]]);

    // Normal outline rows still skip buffers:
    const normal = groupOutline([rowOf(model, "a", "res", { key: "res/a", depth: 0 })], {
      model,
      shut: [],
      today: "2026-12-05",
    });
    expect(normal.filter((l) => "parents" in l)).toEqual([]);
  });
});
