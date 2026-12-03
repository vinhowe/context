import { describe, expect, it } from "vitest";
import { localModel } from "./livestore/local";
import type { Draft, Ev, Model } from "./model";
import { pinOf } from "./pins";
import { mergeThreadDrafts } from "./merge";

let seq = 0;
function applyDrafts(model: Model, drafts: readonly Draft[]): void {
  const evs = drafts.map((d): Ev => ({
    ...d,
    id: `ev-${++seq}`,
    at: `2026-12-03T12:00:${String(seq).padStart(2, "0")}Z`,
    actor: "you",
    device: "test",
  }));
  model.applyAll(evs);
}

describe("mergeThreadDrafts", () => {
  it("moves entries, preserves non-duplicate filings, transfers pins and notes, and deletes source", () => {
    const m = localModel();
    applyDrafts(m, [
      { type: "create", data: { entry: "src", text: "Source notes" } },
      { type: "title", data: { entry: "src", title: "gaslighting" } },
      { type: "open", data: { entry: "src" } },
      { type: "create", data: { entry: "dst", text: "Target notes" } },
      { type: "title", data: { entry: "dst", title: "gaslighting" } },
      { type: "open", data: { entry: "dst" } },
      { type: "create", data: { entry: "e1", text: "Only in source" } },
      { type: "file", data: { entry: "e1", thread: "src" } },
      { type: "pin", data: { entry: "e1", thread: "src", until: "2026-12-20" } },
      { type: "create", data: { entry: "e2", text: "In both" } },
      { type: "file", data: { entry: "e2", thread: "src" } },
      { type: "file", data: { entry: "e2", thread: "dst" } },
    ]);

    const drafts = mergeThreadDrafts(m, "src", "dst");
    expect(drafts.length).toBeGreaterThan(0);
    applyDrafts(m, drafts);

    expect(m.get("src")?.deleted).toBe(true);
    expect(m.get("dst")?.members.has("e1")).toBe(true);
    expect(m.get("dst")?.members.has("e2")).toBe(true);
    expect(m.get("e1")?.filings.has("src")).toBe(false);
    expect(pinOf(m, "e1", "dst")?.until).toBe("2026-12-20");
    expect(m.get("dst")?.text).toBe("Target notes\n\nSource notes");
  });

  it("refuses self-merge and date-buffer sources", () => {
    const m = localModel();
    applyDrafts(m, [
      { type: "create", data: { entry: "day1", text: "" } },
      { type: "buffer", data: { thread: "day1", span: "day", of: "2026-12-03" } },
      { type: "create", data: { entry: "dst", text: "" } },
      { type: "title", data: { entry: "dst", title: "Target" } },
    ]);
    expect(mergeThreadDrafts(m, "dst", "dst")).toEqual([]);
    expect(mergeThreadDrafts(m, "day1", "dst")).toEqual([]);
  });
});
