import { describe, expect, it } from "vitest";
import { createClock } from "$tests/test-helpers";
import { linksOf } from "./backlinks";

const { makeModel: build } = createClock("2026-12-01T12:00:00.000Z", 60_000, "t");

describe("linksOf (Linked from)", () => {
  it("returns unfiled backlinks newest first and excludes entries already filed in the thread", () => {
    const m = build(
      { type: "create", data: { entry: "res", text: "research" } },
      { type: "create", data: { entry: "older", text: "early thought [[res]]" } },
      { type: "create", data: { entry: "filed", text: "already inside [[res]]" } },
      { type: "file", data: { entry: "filed", thread: "res" } },
      { type: "create", data: { entry: "newer", text: "today thought [[res]]" } },
    );
    const thread = m.get("res");
    expect(thread).toBeDefined();
    const sections = linksOf(m, thread!, new Set());
    expect(sections).toHaveLength(1);
    expect(sections[0]?.entries.map((e) => e.id)).toEqual(["newer", "older"]);
  });
});
