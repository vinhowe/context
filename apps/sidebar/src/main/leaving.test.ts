import { describe, expect, it } from "vitest";
import { newId } from "../shared/ids";
import { Model, type Draft, type Ev } from "../shared/model";
import { awayDrafts } from "./leaving";

let clock = Date.parse("2026-10-13T15:00:00.000Z");
/** A log made on `device`, applied to `m`; the events, in order. */
function said(m: Model, events: Ev[], device: string, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 1000;
    const e = { id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device, ...d } as Ev;
    m.apply(e);
    events.push(e);
  }
}
const SINCE = "2026-10-13T15:30:00.000Z";

describe("a long absence ends what this machine began", () => {
  it("the thread you're in and the task you're on, as of when you went away", () => {
    const m = new Model();
    const evs: Ev[] = [];
    said(
      m,
      evs,
      "laptop",
      { type: "create", data: { entry: "blog", text: "Blog" } },
      { type: "open", data: { entry: "blog" } },
    );
    said(
      m,
      evs,
      "laptop",
      { type: "focus", data: { thread: "blog" } },
      { type: "task", data: { color: 0, from: null, name: "blog" } },
    );
    expect(awayDrafts(m, evs, "laptop", SINCE)).toEqual([
      { type: "unfocus", data: { thread: "blog", reason: "idle", since: SINCE } },
      { type: "back", data: { at: SINCE } },
    ]);
  });

  it("not a task the phone started, nor a thread it put you in", () => {
    const m = new Model();
    const evs: Ev[] = [];
    said(
      m,
      evs,
      "phone",
      { type: "create", data: { entry: "walk", text: "Walk" } },
      { type: "open", data: { entry: "walk" } },
    );
    said(
      m,
      evs,
      "phone",
      { type: "focus", data: { thread: "walk" } },
      { type: "task", data: { color: 0, from: null, name: "walk" } },
    );
    expect(awayDrafts(m, evs, "laptop", SINCE)).toEqual([]);
  });

  it("nothing to end, nothing said", () => {
    expect(awayDrafts(new Model(), [], "laptop", SINCE)).toEqual([]);
  });
});
