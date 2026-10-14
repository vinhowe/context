import { describe, expect, it } from "vitest";
import { Agitation } from "./shield";

describe("how much the pointer's been moving", () => {
  it("a nudge is faint, a sweep covers, and it adds up", () => {
    const a = new Agitation();
    a.move(25, 0);
    expect(a.now(0)).toBeCloseTo(0.1);
    a.move(400, 0);
    expect(a.now(0)).toBe(1);
  });

  it("melts away while still: most of it gone in a second, nearly clear in two", () => {
    const a = new Agitation();
    a.move(400, 0);
    expect(a.now(1000)).toBeLessThan(0.25);
    expect(a.now(2000)).toBeLessThan(0.08);
  });
});
