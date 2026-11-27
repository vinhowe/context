import { describe, expect, it } from "vitest";

import { copy, draftAt, isCopy, plain, variant } from "./copy";

describe("copy", () => {
  it("resolves catalog copy with its parameters, and leaves data alone", () => {
    expect(plain(copy("agents.sidebar.archived", { title: "My thread" }))).toBe("Archived “My thread”");
    expect(plain(variant("agents.item.thinking", "streaming"))).toBe("Thinking…");
    expect(plain("New thread")).toBe("New thread");
  });

  it("marks draft words as draft and parameters as data", () => {
    expect(draftAt(copy("agents.folders.add", { path: "~/x" }))).toEqual([true, true, true, true, false, false, false]);
    expect(draftAt("~/x").some(Boolean)).toBe(false);
  });

  it("knows a message by its entry", () => {
    expect(isCopy(copy("agents.thread.stopping"), "agents.thread.stopping")).toBe(true);
    expect(isCopy("Stopping…", "agents.thread.stopping")).toBe(false);
  });
});
