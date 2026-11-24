import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { type Model, type Draft } from "./model";
import { asThread, likelyParents, threadOf } from "./taskthreads";
import { localModel } from "$shared/livestore/local";

let clock = Date.parse("2026-10-12T15:00:00.000Z");
/** Applied in order; the id of the last fact. */
function apply(m: Model, ...drafts: Draft[]): string {
  let id = "";
  for (const d of drafts) {
    clock += 1000;
    id = newId(clock);
    m.apply({ id, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
  return id;
}
const task = (m: Model): string => apply(m, { type: "task", data: { color: 0, from: null } });
const thread = (m: Model, entry: string, text: string): void => {
  apply(m, { type: "create", data: { entry, text } }, { type: "open", data: { entry } });
};

describe("a named task is a thread", () => {
  it("a task named before names were threads becomes one going back to it", () => {
    const m = localModel();
    const a = task(m);
    apply(m, { type: "create", data: { entry: "n1", text: "tea" } }, { type: "name", data: { task: a, entry: "n1" } });
    expect(threadOf(m, m.tasks.get(a) ?? fail())).toBeUndefined();
    apply(m, ...asThread(m, m.tasks.get(a) ?? fail()));
    expect(threadOf(m, m.tasks.get(a) ?? fail())?.id).toBe("n1");
    expect(asThread(m, m.tasks.get(a) ?? fail())).toEqual([]);
  });

  it("…into the thread called the same, if there is one", () => {
    const m = localModel();
    thread(m, "blog", "Blog");
    const a = task(m);
    apply(m, { type: "create", data: { entry: "n1", text: "blog" } }, { type: "name", data: { task: a, entry: "n1" } });
    apply(m, ...asThread(m, m.tasks.get(a) ?? fail()));
    expect(threadOf(m, m.tasks.get(a) ?? fail())?.id).toBe("blog");
  });
});

describe("where a thread likely belongs", () => {
  it("the threads you were in when its tasks began, the latest first, each once", () => {
    const m = localModel();
    thread(m, "work", "Work");
    thread(m, "home", "Home");
    thread(m, "taxes", "Taxes");
    const begin = (from: string): string => apply(m, { type: "task", data: { color: 0, from, name: "taxes" } });
    begin("home");
    begin("work");
    begin("work");
    expect(likelyParents(m, "taxes")).toEqual(["work", "home"]);
  });
});

function fail(): never {
  throw new Error("missing");
}
