import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { type Model, type Draft, type Ev } from "./model";
import { onDrafts } from "./spans";
import { onDay } from "./daythreads";
import { linesUnder, weekAsks, weekOf } from "./weeks";
import { localModel } from "$shared/livestore/local";

let clock = Date.parse("2026-11-08T15:00:00Z");
const stamp = (d: Draft): Ev => {
  clock += 1000;
  return { id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d };
};
const run = (m: Model, ...drafts: Draft[]): Model => {
  for (const d of drafts) m.apply(stamp(d));
  return m;
};
const create = (entry: string): Draft => ({ type: "create", data: { entry, text: entry } });
const SUN = "2026-11-08";

describe("the week", () => {
  it("starts on Sunday", () => {
    expect([weekOf("2026-11-08"), weekOf("2026-11-11"), weekOf("2026-11-14")]).toEqual([SUN, SUN, SUN]);
    expect(weekOf("2026-11-15")).toBe("2026-11-15");
  });

  it("asks for its aims from 6pm Sunday until the day ends, while it has none", () => {
    const m = run(localModel(), create("blog"));
    expect(weekAsks(m, new Date(2026, 10, 8, 17, 59))).toBe(false);
    expect(weekAsks(m, new Date(2026, 10, 8, 18, 0))).toBe(true);
    expect(weekAsks(m, new Date(2026, 10, 9, 3, 59))).toBe(true);
    expect(weekAsks(m, new Date(2026, 10, 9, 4, 0))).toBe(false);
    run(m, ...onDrafts(m, "blog", "week", { day: SUN }));
    expect(weekAsks(m, new Date(2026, 10, 8, 19, 0))).toBe(false);
  });

  it("counts an aim's lines: filed under it and in one of the week's day threads, done that day", () => {
    const week = "2026-11-22"; // (a Sunday, after the switch: daythreads.ts)
    const m = run(localModel(), create("blog"), create("intro"), create("outro"), create("elsewhere"));
    const under = (e: string): Draft => ({ type: "file", data: { entry: e, thread: "blog" } });
    run(m, under("intro"), under("outro"), under("elsewhere"), ...onDay(m, "intro", "2026-11-23"));
    run(m, ...onDay(m, "outro", "2026-11-24"), ...onDay(m, "elsewhere", "2026-12-01"));
    run(m, { type: "mark", data: { entry: "intro", day: "2026-11-23", outcome: "done" } });
    expect(linesUnder(m, "blog", week)).toEqual({ lines: 2, done: 1 });
  });
});
