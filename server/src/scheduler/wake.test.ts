import { describe, it, expect } from "vitest";
import { setWake } from "./wake.js";

describe("setWake", () => {
  it("adds a wake to a note without frontmatter", () => {
    expect(setWake("# shave\n", "2026-07-13T09:00")).toBe("---\nwake: 2026-07-13T09:00\n---\n# shave\n");
  });
  it("replaces an existing wake, preserving other keys and the body", () => {
    const before = "---\ntags: x\nwake: 2026-07-11T09:00\n---\n# body\ntext\n";
    const after = setWake(before, "2026-07-13T09:00");
    expect(after).toContain("wake: 2026-07-13T09:00");
    expect(after).not.toContain("2026-07-11");
    expect(after).toContain("tags: x");
    expect(after).toContain("# body\ntext\n");
  });
  it("clears the wake but keeps other keys", () => {
    const before = "---\ntags: x\nwake: 2026-07-11\n---\nbody\n";
    expect(setWake(before, null)).toBe("---\ntags: x\n---\nbody\n");
  });
  it("drops the frontmatter block when clearing the only key", () => {
    expect(setWake("---\nwake: 2026-07-11\n---\nbody\n", null)).toBe("body\n");
  });
  it("is a no-op when clearing a note that has no wake", () => {
    expect(setWake("# just a note\n", null)).toBe("# just a note\n");
  });
  it("round-trips: set then clear returns to (frontmatter-free) original body", () => {
    const armed = setWake("hello\n", "2026-07-13T09:00");
    expect(setWake(armed, null)).toBe("hello\n");
  });
});
