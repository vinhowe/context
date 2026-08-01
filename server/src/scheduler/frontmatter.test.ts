import { describe, it, expect } from "vitest";
import { readFrontmatter } from "./frontmatter.js";

describe("readFrontmatter", () => {
  it("reads scalar keys", () => {
    const fm = readFrontmatter("---\nwake: 2026-07-11T09:00\nretired: true\n---\n# body\n");
    expect(fm.wake).toBe("2026-07-11T09:00");
    expect(fm.retired).toBe("true");
  });
  it("returns {} when there is no frontmatter", () => {
    expect(readFrontmatter("# just a note\n")).toEqual({});
    expect(readFrontmatter("")).toEqual({});
  });
  it("strips quotes and inline comments", () => {
    const fm = readFrontmatter('---\nwake: "2026-07-11"  # tomorrow\n---\n');
    expect(fm.wake).toBe("2026-07-11");
  });
  it("ignores the body even if it looks like frontmatter", () => {
    const fm = readFrontmatter("---\nwake: 2026-07-11\n---\n\nnot: frontmatter\n");
    expect(fm).toEqual({ wake: "2026-07-11" });
  });
});

describe("leading-whitespace tolerance", () => {
  it("reads frontmatter behind a leading newline (the spec-killer)", () => {
    expect(readFrontmatter("\n---\nwake: 2026-07-19T02:00:00Z\n---\nbody")).toEqual({
      wake: "2026-07-19T02:00:00Z",
    });
  });
});
