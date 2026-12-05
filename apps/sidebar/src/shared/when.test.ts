import { describe, expect, it } from "vitest";
import { dayName, parseDay, parseDefer, parseTerm, termLine } from "./when";

const SAT = "2026-10-03"; // a Saturday

describe("days", () => {
  const day = (s: string) => parseDay(s.split(" "), SAT)?.day;

  it("reads words, weekdays (always the next one), offsets and dates", () => {
    expect(day("today")).toBe(SAT);
    expect(day("tomorrow")).toBe("2026-10-04");
    expect(day("mon")).toBe("2026-10-05");
    expect(day("Friday")).toBe("2026-10-09");
    expect(day("sat")).toBe("2026-10-10");
    expect(day("3d")).toBe("2026-10-06");
    expect(day("2w")).toBe("2026-10-17");
    expect(day("2026-11-02")).toBe("2026-11-02");
    expect(day("10/20")).toBe("2026-10-20");
    expect(day("oct 20")).toBe("2026-10-20");
    expect(day("20th Oct")).toBe("2026-10-20");
    expect(day("sep 1")).toBe("2027-09-01");
    expect(day("feb 30")).toBeUndefined();
    expect(day("waiting")).toBeUndefined();
  });

  it("> takes a day after today and then a reason", () => {
    expect(parseDefer("fri waiting on Sam", SAT)).toEqual({ opens: "2026-10-09", reason: "waiting on Sam" });
    expect(parseDefer("oct 20", SAT)).toEqual({ opens: "2026-10-20", reason: "" });
    expect(parseDefer("today", SAT)).toHaveProperty("error");
    expect(parseDefer("", SAT)).toHaveProperty("error");
  });

  it("a pin's term: a week by default, how long, until a day, or always; and back as typed", () => {
    expect(parseTerm("", SAT)).toEqual({ until: "2026-10-10" });
    expect(parseTerm("2w", SAT)).toEqual({ until: "2026-10-17" });
    expect(parseTerm("oct 31", SAT)).toEqual({ until: "2026-10-31" });
    expect(parseTerm("Always", SAT)).toEqual({ until: null });
    expect(parseTerm("today", SAT)).toHaveProperty("error");
    expect(parseTerm("2w please", SAT)).toHaveProperty("error");
    expect(termLine("2026-10-31", SAT)).toBe("oct 31");
    expect(parseTerm(termLine("2026-10-31", SAT), SAT)).toEqual({ until: "2026-10-31" });
    expect([termLine(null, SAT), termLine(undefined, SAT), termLine(SAT, SAT)]).toEqual(["always", "1w", "1w"]);
  });

  it("read back in a few letters", () => {
    expect(dayName(SAT, SAT)).toBe("today");
    expect(dayName("2026-10-04", SAT)).toBe("tomorrow");
    expect(dayName("2026-10-02", SAT)).toBe("yesterday");
    expect(dayName("2026-10-06", SAT)).toBe("Tue");
    expect(dayName("2026-09-29", SAT)).toBe("Tue");
    expect(dayName("2026-10-20", SAT)).toBe("Oct 20");
    expect(dayName("2027-01-04", SAT)).toBe("Jan 4, 2027");
  });
});
