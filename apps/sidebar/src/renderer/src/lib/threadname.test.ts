import { describe, expect, it } from "vitest";
import { firstWords } from "./threadname";

describe("a split-off thread's name", () => {
  it("is the first six words, as plain text", () => {
    expect(firstWords("Arguing (how) that a consequence of generalization is weird piggybacking?")).toBe(
      "Arguing (how) that a consequence of",
    );
    expect(firstWords("**piggybacking**, maybe")).toBe("piggybacking, maybe");
  });

  it("keeps a link's words, drops web addresses and a trailing comma or stop", () => {
    expect(firstWords("[An article](https://example.com/a) on owls, https://x.y/z")).toBe("An article on owls");
    expect(firstWords("Owl numbers.")).toBe("Owl numbers");
  });

  it("stops short of 48 letters", () => {
    expect(
      firstWords("Incomprehensibilities notwithstanding, counterrevolutionaries overreached").length,
    ).toBeLessThanOrEqual(48);
  });
});
