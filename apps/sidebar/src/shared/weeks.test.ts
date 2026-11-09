import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { Model, type Draft, type Ev } from "./model";
import { onDrafts } from "./spans";
import { weekAsks, weekOf } from "./weeks";

let clock = Date.parse("2026-11-08T15:00:00Z");
const stamp = (d: Draft): Ev => {
  clock += 1000;
  return { id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d };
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
    const m = run(new Model(), create("blog"));
    expect(weekAsks(m, new Date(2026, 10, 8, 17, 59))).toBe(false);
    expect(weekAsks(m, new Date(2026, 10, 8, 18, 0))).toBe(true);
    expect(weekAsks(m, new Date(2026, 10, 9, 3, 59))).toBe(true);
    expect(weekAsks(m, new Date(2026, 10, 9, 4, 0))).toBe(false);
    run(m, ...onDrafts(m, "blog", "week", { day: SUN }));
    expect(weekAsks(m, new Date(2026, 10, 8, 19, 0))).toBe(false);
  });
});
