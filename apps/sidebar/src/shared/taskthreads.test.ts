import { describe, expect, it } from "vitest";
import { newId } from "./ids";
import { type Model, type Draft } from "./model";
import { hereNow, likelyParents } from "./taskthreads";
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
const thread = (m: Model, entry: string, text: string): void => {
  apply(m, { type: "create", data: { entry, text } }, { type: "open", data: { entry } });
};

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
    expect(hereNow(m)?.id).toBe("taxes");
  });
});
