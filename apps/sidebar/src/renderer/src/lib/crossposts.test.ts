import { describe, expect, it } from "vitest";
import { localModel } from "$shared/livestore/local";
import type { Draft, Id } from "$shared/model";
import { computeCrossPostLayout } from "./crossposts";
import type { Line, Row } from "./outline";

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
  extra: Partial<Pick<Row, "key" | "depth" | "section" | "thread">> = {},
): Row {
  return {
    key: extra.key ?? `today/${entryId}`,
    entry: model.get(entryId)!,
    depth: extra.depth ?? 0,
    context,
    thread: extra.thread ?? false,
    expanded: false,
    section: extra.section ?? "today",
  };
}

describe("computeCrossPostLayout", () => {
  it("coalesces consecutive sibling rows with the same cross-post parents under one header", () => {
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
    const rows: Line[] = [rowOf(model, "a", "day"), rowOf(model, "b", "day")];

    const layout = computeCrossPostLayout({
      rows,
      model,
      depthOf: (r) => r.depth + 1,
      hasBeforeBreak: () => false,
      hasDividerBreak: () => false,
      isSelected: (k) => k === "today/b",
    });

    const first = layout.forRow.get("today/a");
    const second = layout.forRow.get("today/b");
    expect(first?.indented).toBe(true);
    expect(first?.header.map((h) => h.id)).toEqual(["ctx"]);
    expect(first?.headerSelected).toBe(true);
    expect(first?.jumpEntry).toBe("b");

    expect(second?.indented).toBe(true);
    expect(second?.header).toEqual([]);
    expect(second?.headerSelected).toBe(false);
  });

  it("treats the same parent set in different filing orders as one run", () => {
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
    ]);
    const rows: Line[] = [rowOf(model, "a", "day"), rowOf(model, "b", "day")];

    const layout = computeCrossPostLayout({
      rows,
      model,
      depthOf: (r) => r.depth + 1,
      hasBeforeBreak: () => false,
      hasDividerBreak: () => false,
      isSelected: () => false,
    });

    expect(layout.forRow.get("today/a")?.header.map((h) => h.id)).toEqual(["p1", "p2"]);
    expect(layout.forRow.get("today/b")?.header).toEqual([]);
    expect(layout.forRow.get("today/b")?.indented).toBe(true);
  });

  it("splits runs on dividers, plain rows, or a plain NewRow in between", () => {
    const model = seed([
      { type: "create", data: { entry: "day", text: "Today" } },
      { type: "buffer", data: { thread: "day", span: "day", of: "2026-12-01" } },
      { type: "create", data: { entry: "ctx", text: "context app" } },
      { type: "create", data: { entry: "a", text: "One" } },
      { type: "file", data: { entry: "a", thread: "day" } },
      { type: "file", data: { entry: "a", thread: "ctx" } },
      { type: "create", data: { entry: "b", text: "Two" } },
      { type: "file", data: { entry: "b", thread: "day" } },
      { type: "file", data: { entry: "b", thread: "ctx" } },
    ]);
    const rows: Line[] = [rowOf(model, "a", "day"), rowOf(model, "b", "day")];

    const withDivider = computeCrossPostLayout({
      rows,
      model,
      depthOf: (r) => r.depth + 1,
      hasBeforeBreak: () => false,
      hasDividerBreak: (i) => i === 1,
      isSelected: () => false,
    });
    expect(withDivider.forRow.get("today/a")?.header).toHaveLength(1);
    expect(withDivider.forRow.get("today/b")?.header).toHaveLength(1);

    const withPlainNew = computeCrossPostLayout({
      rows,
      model,
      depthOf: (r) => r.depth + 1,
      hasBeforeBreak: () => false,
      hasDividerBreak: () => false,
      isSelected: () => false,
      newRow: { at: "today/a", above: false, depth: 1, context: "day", scope: "today", extra: [] },
    });
    expect(withPlainNew.forNew?.indented).toBe(false);
    expect(withPlainNew.forNew?.header).toEqual([]);
    expect(withPlainNew.forRow.get("today/b")?.header).toHaveLength(1);
  });

  it("joins a matching NewRow into the preceding run without repeating its header", () => {
    const model = seed([
      { type: "create", data: { entry: "day", text: "Today" } },
      { type: "buffer", data: { thread: "day", span: "day", of: "2026-12-01" } },
      { type: "create", data: { entry: "ctx", text: "context app" } },
      { type: "create", data: { entry: "a", text: "One" } },
      { type: "file", data: { entry: "a", thread: "day" } },
      { type: "file", data: { entry: "a", thread: "ctx" } },
      { type: "create", data: { entry: "b", text: "Two" } },
      { type: "file", data: { entry: "b", thread: "day" } },
      { type: "file", data: { entry: "b", thread: "ctx" } },
    ]);
    const rows: Line[] = [rowOf(model, "a", "day"), rowOf(model, "b", "day")];

    const layout = computeCrossPostLayout({
      rows,
      model,
      depthOf: (r) => r.depth + 1,
      hasBeforeBreak: () => false,
      hasDividerBreak: () => false,
      isSelected: () => false,
      newRow: { at: "today/a", above: false, depth: 1, context: "day", scope: "today", extra: ["ctx"] },
    });

    expect(layout.forRow.get("today/a")?.header.map((h) => h.id)).toEqual(["ctx"]);
    expect(layout.forRow.get("today/a")?.headerSelected).toBe(true);
    expect(layout.forNew?.indented).toBe(true);
    expect(layout.forNew?.header).toEqual([]);
    expect(layout.forRow.get("today/b")?.indented).toBe(true);
    expect(layout.forRow.get("today/b")?.header).toEqual([]);
  });
});
