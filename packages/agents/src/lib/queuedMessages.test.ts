import type { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  applyReorder,
  canMoveQueued,
  computeMoveDelta,
  computeReorderTarget,
  resolveQueuedEditText,
} from "./queuedMessages";

const id = (value: string) => value as RunId;
const queue = (ids: readonly string[]) => ids.map((value) => ({ runId: id(value) }));

describe("queuedMessages reorder math", () => {
  it("computes exact beforeRunId for moving up, down, and to the end", () => {
    const items = queue(["r1", "r2", "r3", "r4"]);

    const up = computeMoveDelta(items, id("r2"), -1);
    expect(up).toEqual({ runId: id("r2"), beforeRunId: id("r1") });
    expect(applyReorder(items, up!.runId, up!.beforeRunId).map((entry) => entry.runId)).toEqual([
      "r2",
      "r1",
      "r3",
      "r4",
    ]);

    const downMid = computeMoveDelta(items, id("r2"), 1);
    expect(downMid).toEqual({ runId: id("r2"), beforeRunId: id("r4") });
    expect(applyReorder(items, downMid!.runId, downMid!.beforeRunId).map((entry) => entry.runId)).toEqual([
      "r1",
      "r3",
      "r2",
      "r4",
    ]);

    const downEnd = computeMoveDelta(items, id("r3"), 1);
    expect(downEnd).toEqual({ runId: id("r3"), beforeRunId: null });
    expect(applyReorder(items, downEnd!.runId, downEnd!.beforeRunId).map((entry) => entry.runId)).toEqual([
      "r1",
      "r2",
      "r4",
      "r3",
    ]);
  });

  it("handles arbitrary drag-and-drop index moves across the full queue", () => {
    const items = queue(["a", "b", "c", "d"]);

    const firstToLast = computeReorderTarget(items, 0, 3);
    expect(firstToLast).toEqual({ runId: id("a"), beforeRunId: null });
    expect(applyReorder(items, firstToLast!.runId, firstToLast!.beforeRunId).map((entry) => entry.runId)).toEqual([
      "b",
      "c",
      "d",
      "a",
    ]);

    const lastToFirst = computeReorderTarget(items, 3, 0);
    expect(lastToFirst).toEqual({ runId: id("d"), beforeRunId: id("a") });
    expect(applyReorder(items, lastToFirst!.runId, lastToFirst!.beforeRunId).map((entry) => entry.runId)).toEqual([
      "d",
      "a",
      "b",
      "c",
    ]);

    expect(computeReorderTarget(items, 1, 1)).toBeNull();
    expect(computeReorderTarget(items, -1, 1)).toBeNull();
    expect(computeReorderTarget(items, 0, 4)).toBeNull();
    expect(computeMoveDelta(items, id("a"), -1)).toBeNull();
    expect(computeMoveDelta(items, id("d"), 1)).toBeNull();
  });

  it("reports up/down move availability accurately", () => {
    expect(canMoveQueued(1, 0, "up")).toBe(false);
    expect(canMoveQueued(1, 0, "down")).toBe(false);
    expect(canMoveQueued(3, 0, "up")).toBe(false);
    expect(canMoveQueued(3, 0, "down")).toBe(true);
    expect(canMoveQueued(3, 1, "up")).toBe(true);
    expect(canMoveQueued(3, 1, "down")).toBe(true);
    expect(canMoveQueued(3, 2, "up")).toBe(true);
    expect(canMoveQueued(3, 2, "down")).toBe(false);
  });
});

describe("resolveQueuedEditText", () => {
  it("classifies empty, unchanged, and changed queued edits", () => {
    expect(resolveQueuedEditText("   \n ", "hello")).toEqual({ kind: "empty", text: "" });
    expect(resolveQueuedEditText("  hello  ", "hello")).toEqual({ kind: "unchanged", text: "hello" });
    expect(resolveQueuedEditText("  hello world  ", "hello")).toEqual({ kind: "changed", text: "hello world" });
  });
});
