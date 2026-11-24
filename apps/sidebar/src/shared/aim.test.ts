import { describe, expect, it } from "vitest";
import { aimDrafts, aimText } from "./aim";
import { type Model, type Draft } from "./model";
import { newId } from "./ids";
import { localModel } from "$shared/livestore/local";

let clock = Date.parse("2026-10-03T15:00:00Z");
function apply(m: Model, drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
}
const SAT = "2026-10-03";
const SUN = "2026-10-04";
let n = 0;
const fresh = () => `aim${String(++n)}`;

/** Commit with these words, the way the c action does. */
function commit(m: Model, day: string, words: string): Draft[] {
  const { aim, drafts } = aimDrafts(m, { entry: "T", day, words }, fresh);
  const all: Draft[] = [...drafts, { type: "commit", data: { entry: "T", day, ...(aim ? { aim } : {}) } }];
  apply(m, all);
  return all;
}

describe("aims", () => {
  const thread = () => {
    const m = localModel();
    apply(m, [{ type: "create", data: { entry: "T", text: "Blog post" } }]);
    return m;
  };

  it("are ordinary entries, filed in what's committed", () => {
    const m = thread();
    commit(m, SAT, "outline the first three sections");
    expect(aimText(m, "T", SAT)).toBe("outline the first three sections");
    expect(m.members("T").map((e) => e.text)).toEqual(["outline the first three sections"]);
  });

  it("revised the same day: the same entry, edited", () => {
    const m = thread();
    commit(m, SAT, "outline");
    const before = m.plans.item(SAT, "T")?.aim;
    const drafts = commit(m, SAT, "outline, then stop");
    expect(drafts[0]?.type).toBe("edit");
    expect(m.plans.item(SAT, "T")?.aim).toBe(before);
    expect(m.get(before)?.versions).toBe(2);
  });

  it("carried to a new day: the same entry while the words are; new words, a new entry", () => {
    const m = thread();
    commit(m, SAT, "outline");
    const sat = m.plans.item(SAT, "T")?.aim;
    expect(commit(m, SUN, "outline")).toHaveLength(1);
    expect(m.plans.item(SUN, "T")?.aim).toBe(sat);
    commit(m, SUN, "draft section one");
    expect(m.plans.item(SUN, "T")?.aim).not.toBe(sat);
    expect(aimText(m, "T", SAT)).toBe("outline"); // the day before keeps its aim
  });

  it("cleared: no aim, and the entry stays where it was", () => {
    const m = thread();
    commit(m, SAT, "outline");
    commit(m, SAT, "");
    expect(aimText(m, "T", SAT)).toBe("");
    expect(m.members("T")).toHaveLength(1);
  });
});
