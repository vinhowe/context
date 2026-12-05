import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { localModel } from "$shared/livestore/local";
import type { Draft, Model } from "$shared/model";
import { linksOf } from "./backlinks";

let clock = Date.parse("2026-12-01T12:00:00.000Z");
function build(...drafts: Draft[]): Model {
  const m = localModel();
  for (const d of drafts) {
    clock += 60_000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "t", ...d });
  }
  return m;
}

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
