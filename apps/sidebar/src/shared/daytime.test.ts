// The day's times, held to the cases recorded from the phone's rules (DayTimeCases in day-proto):
// the same facts, read here, give every row the same start, end, status and clash.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { laidOut } from "./daytime";
import { dayRows } from "./dayrows";
import type { Ev } from "./model";
import { Timeline } from "./timeline";

interface Case {
  name: string;
  day: string;
  now: number;
  facts: Ev[];
  rows: { id: string; start?: number; end?: number; status: string; clash?: string }[];
}

const cases = JSON.parse(readFileSync(new URL("./daytime.cases.json", import.meta.url), "utf8")) as Case[];

describe("the day in time, as the phone lays it out", () => {
  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const t = new Timeline();
    t.add(c.facts);
    const { rows, parts } = dayRows(t.model, c.day, c.now);
    const laid = laidOut(rows, c.now, parts);
    const got = laid.order.map((r) => {
      const s = laid.slots.get(r.id);
      return { id: r.id, start: s?.start, end: s?.end, status: s?.status, clash: s?.clash };
    });
    expect(got).toEqual(c.rows);
  });
});
