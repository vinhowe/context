import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { Model, type Draft } from "$shared/model";
import { replaySpans } from "./taskwords";

let clock = Date.parse("2026-10-13T15:00:00.000Z");
/** Applied `minutes` after the last, in order; the id of the last fact. */
function at(m: Model, minutes: number, ...drafts: Draft[]): string {
  clock += minutes * 60_000;
  let id = "";
  for (const d of drafts) {
    id = newId(clock);
    m.apply({ id, v: 1, at: new Date(clock).toISOString(), actor: "you", device: "t", ...d });
  }
  return id;
}
const MIN = 60_000;

describe("replaying a task", () => {
  it("shows all the thread's attention: its tasks' stretches and its visits, merged", () => {
    const m = new Model();
    at(
      m,
      0,
      { type: "create", data: { entry: "c", text: "compartmentalization" } },
      { type: "open", data: { entry: "c" } },
    );
    const start = clock;
    const task = at(m, 0, { type: "task", data: { color: 0, from: null, name: "c" } }); // on it 10m
    at(m, 10, { type: "back", data: {} });
    at(m, 20, { type: "focus", data: { thread: "c" } }); // a look into it, 5m
    at(m, 5, { type: "unfocus", data: { thread: "c", reason: "yield" } });
    const t = m.tasks.get(task);
    expect(t && replaySpans(m, t)).toEqual([
      { from: start, to: start + 10 * MIN },
      { from: start + 30 * MIN, to: start + 35 * MIN },
    ]);
  });
});
