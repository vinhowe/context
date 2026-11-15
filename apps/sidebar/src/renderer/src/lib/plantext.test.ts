import { describe, expect, it } from "vitest";
import { dayTitle } from "./plantext";

const SAT = "2026-10-03";

describe("how days read", () => {
  it("title the header by the day", () => {
    expect(dayTitle(SAT, SAT)).toBe("Today, Sat Oct 3");
    expect(dayTitle("2026-10-02", SAT)).toBe("Yesterday, Fri Oct 2");
    expect(dayTitle("2026-10-04", SAT)).toBe("Tomorrow, Sun Oct 4");
    expect(dayTitle("2026-10-01", SAT)).toBe("Thu Oct 1");
    expect(dayTitle("2025-12-31", "2026-01-01")).toBe("Yesterday, Wed Dec 31, 2025");
  });
});
