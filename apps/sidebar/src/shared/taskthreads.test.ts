import { describe, expect, it } from "vitest";
import { createClock } from "$tests/test-helpers";
import { localModel, type Model } from "./model";
import { hereNow, likelyParents } from "./taskthreads";

const { applyIds } = createClock("2026-10-12T15:00:00.000Z");
const apply = (m: Model, ...drafts: Parameters<typeof applyIds> extends [Model, ...infer R] ? R : never): string =>
  applyIds(m, ...drafts).at(-1) ?? "";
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
