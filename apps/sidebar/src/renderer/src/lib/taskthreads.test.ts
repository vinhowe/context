import { describe, expect, it } from "vitest";
import { newId } from "$shared/ids";
import { isThread, Model, type Draft } from "$shared/model";
import { asThread, likelyParents, naming, threadOf } from "./taskthreads";

let clock = Date.parse("2026-10-12T15:00:00.000Z");
/** Applied in order; the id of the last fact. */
function apply(m: Model, ...drafts: Draft[]): string {
  let id = "";
  for (const d of drafts) {
    clock += 1000;
    id = newId(clock);
    m.apply({ id, v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
  return id;
}
const task = (m: Model): string => apply(m, { type: "task", data: { color: 0, from: null } });
const thread = (m: Model, entry: string, text: string): void => {
  apply(m, { type: "create", data: { entry, text } }, { type: "open", data: { entry } });
};

describe("a named task is a thread", () => {
  it("naming one makes the thread, or finds the one called that, case aside", () => {
    const m = new Model();
    thread(m, "blog", "Blog post");
    const a = task(m);
    apply(m, ...naming(m, a, "blog POST").drafts);
    expect(threadOf(m, m.tasks.get(a) ?? fail())?.id).toBe("blog");
    const b = task(m);
    apply(m, ...naming(m, b, "printer").drafts);
    const made = threadOf(m, m.tasks.get(b) ?? fail());
    expect(made?.text).toBe("printer");
    expect(made && isThread(made)).toBe(true);
  });

  it("a finished thread isn't found by its name: a new one is made", () => {
    const m = new Model();
    thread(m, "old", "printer");
    apply(m, { type: "resolve", data: { entry: "old", outcome: "done" } });
    const a = task(m);
    apply(m, ...naming(m, a, "printer").drafts);
    expect(threadOf(m, m.tasks.get(a) ?? fail())?.id).not.toBe("old");
  });

  it("a task named before names were threads becomes one going back to it", () => {
    const m = new Model();
    const a = task(m);
    apply(m, { type: "create", data: { entry: "n1", text: "tea" } }, { type: "name", data: { task: a, entry: "n1" } });
    expect(threadOf(m, m.tasks.get(a) ?? fail())).toBeUndefined();
    apply(m, ...asThread(m, m.tasks.get(a) ?? fail()));
    expect(threadOf(m, m.tasks.get(a) ?? fail())?.id).toBe("n1");
    expect(asThread(m, m.tasks.get(a) ?? fail())).toEqual([]);
  });

  it("…into the thread called the same, if there is one", () => {
    const m = new Model();
    thread(m, "blog", "Blog");
    const a = task(m);
    apply(m, { type: "create", data: { entry: "n1", text: "blog" } }, { type: "name", data: { task: a, entry: "n1" } });
    apply(m, ...asThread(m, m.tasks.get(a) ?? fail()));
    expect(threadOf(m, m.tasks.get(a) ?? fail())?.id).toBe("blog");
  });
});

describe("where a thread likely belongs", () => {
  it("the threads you were in when its tasks began, the latest first, each once", () => {
    const m = new Model();
    thread(m, "work", "Work");
    thread(m, "home", "Home");
    const begin = (from: string): string => apply(m, { type: "task", data: { color: 0, from } });
    const a = begin("home");
    apply(m, ...naming(m, a, "taxes").drafts);
    const taxes = threadOf(m, m.tasks.get(a) ?? fail())?.id ?? fail();
    apply(m, ...naming(m, begin("work"), "taxes").drafts);
    apply(m, ...naming(m, begin("work"), "taxes").drafts);
    expect(likelyParents(m, taxes)).toEqual(["work", "home"]);
  });
});

function fail(): never {
  throw new Error("missing");
}
