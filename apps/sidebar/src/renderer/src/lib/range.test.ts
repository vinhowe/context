import { describe, expect, it } from "vitest";
import { localModel } from "$shared/model";
import type { GroupLine, Line, Row } from "./outline";
import { computeVisualRange, visualStep } from "./range";

function row(id: string, key: string, depth: number): Row {
  const m = localModel();
  m.apply({
    id: `e_${id}`,
    at: "2026-12-05T12:00:00.000Z",
    actor: "you",
    device: "t",
    type: "create",
    data: { entry: id, text: id },
  });
  return {
    key,
    entry: m.get(id)!,
    depth,
    visualDepth: depth,
    context: "root",
    thread: false,
    expanded: false,
    section: null,
  };
}

describe("visualStep", () => {
  const lines: Line[] = [
    row("a", "root/a", 0),
    row("c1", "root/a/c1", 1),
    row("c2", "root/a/c2", 1),
    {
      key: "root/@group:x",
      depth: 0,
      visualDepth: 0,
      expanded: true,
      section: null,
      context: "root",
      parentKey: null,
      parents: [{ id: "x", title: "X" }],
      count: 1,
      firstEntry: "b",
    } satisfies GroupLine,
    row("b", "root/b", 0),
    row("d", "root/d", 0),
    row("d1", "root/d/d1", 1),
  ];

  it("skips already-selected descendants and non-row group headers on j, and inverts cleanly on k", () => {
    expect([...computeVisualRange(lines, "root/a", 0).keys]).toEqual(["root/a", "root/a/c1", "root/a/c2"]);
    // j from `a` skips c1, c2, and the GroupLine straight to `b` (idx 4):
    const next = visualStep(lines, "root/a", 0, 1);
    expect(next).toBe(4);
    expect([...computeVisualRange(lines, "root/a", next).keys]).toEqual(["root/a", "root/a/c1", "root/a/c2", "root/b"]);
    // k from `b` jumps straight back to `a` (idx 0):
    expect(visualStep(lines, "root/a", next, -1)).toBe(0);
  });

  it("does not take dead steps into trailing descendants at the end of the outline", () => {
    // Anchor on `d` (idx 5), whose only line after it is its own child `d1` (idx 6):
    expect(visualStep(lines, "root/d", 5, 1)).toBe(5);
  });

  it("steps cleanly between nested siblings at depth 1", () => {
    expect(visualStep(lines, "root/a/c1", 1, 1)).toBe(2);
    expect(visualStep(lines, "root/a/c1", 2, -1)).toBe(1);
  });
});
