import { describe, expect, it } from "vitest";
import { type Model, type Draft } from "./model";
import { isDue, pinOf, pinsAll, pinsDue } from "./pins";
import { inverseOf } from "./undo";
import { newId } from "./ids";
import { localModel } from "$shared/livestore/local";

let clock = Date.parse("2026-10-04T15:00:00Z");
function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    clock += 1000;
    m.apply({ id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d });
  }
}
const TODAY = "2026-10-04";
const pin = (entry: string, until: string | null, thread: string | null = "T"): Draft => ({
  type: "pin",
  data: { entry, thread, until },
});

/** A thread T with entries a and b filed in it. */
function thread(): Model {
  const m = localModel();
  apply(
    m,
    { type: "create", data: { entry: "T", text: "Research" } },
    ...["a", "b"].flatMap((e): Draft[] => [
      { type: "create", data: { entry: e, text: e } },
      { type: "file", data: { entry: e, thread: "T" } },
    ]),
  );
  return m;
}

describe("pins", () => {
  it("hold an entry as filed in a thread, until a day or always; pinning again changes the term", () => {
    const m = thread();
    apply(m, pin("a", "2026-10-11"), pin("b", null));
    expect(pinsAll(m).map((p) => [p.entry, p.until])).toEqual([
      ["b", null],
      ["a", "2026-10-11"],
    ]);
    apply(m, pin("a", "2026-10-18"));
    expect(pinOf(m, "a", "T")?.until).toBe("2026-10-18");
    apply(m, { type: "unpin", data: { entry: "a", thread: "T" } });
    expect(pinOf(m, "a", "T")).toBeUndefined();
  });

  it("are due from the end of their term, and stay pinned until you say otherwise", () => {
    const m = thread();
    apply(m, pin("a", "2026-10-04"), pin("b", "2026-10-05"));
    expect(pinsDue(m, TODAY).map((p) => p.entry)).toEqual(["a"]);
    expect(pinsDue(m, "2026-10-30").map((p) => p.entry)).toEqual(["a", "b"]);
    expect(pinsAll(m)).toHaveLength(2);
    expect(isDue({ entry: "x", thread: "T", until: null, since: "" }, "2099-01-01")).toBe(false);
  });

  it("don't ask once the thread is finished", () => {
    const m = thread();
    apply(m, pin("a", "2026-10-01"), { type: "resolve", data: { entry: "T", outcome: "done" } });
    expect(pinsDue(m, TODAY)).toEqual([]);
    expect(pinsAll(m)).toHaveLength(1);
  });

  it("hold only while the entry is filed there: unfiling hides the pin, undoing brings it back", () => {
    const m = thread();
    apply(m, pin("a", null));
    const unfile: Draft[] = [{ type: "unfile", data: { entry: "a", thread: "T" } }];
    const back = inverseOf(unfile, m);
    apply(m, ...unfile);
    expect(pinsAll(m)).toEqual([]);
    apply(m, ...(back ?? []));
    expect(pinOf(m, "a", "T")?.until).toBeNull();
  });

  it("overall: no thread, held while the entry's in view, due like any other", () => {
    const m = thread();
    apply(m, { type: "create", data: { entry: "loose", text: "loose" } });
    apply(m, pin("loose", "2026-10-04", null), pin("T", null, null));
    expect(pinsAll(m).map((p) => [p.entry, p.thread])).toEqual([
      ["T", null],
      ["loose", null],
    ]);
    expect(pinsDue(m, TODAY).map((p) => p.entry)).toEqual(["loose"]);
    expect(pinOf(m, "T", null)?.until).toBeNull();
    apply(m, { type: "delete", data: { entry: "loose" } });
    expect(pinsAll(m).map((p) => p.entry)).toEqual(["T"]);
    const back = inverseOf([{ type: "unpin", data: { entry: "T", thread: null } }], m) ?? [];
    expect(back).toEqual([{ type: "pin", data: { entry: "T", thread: null, until: null } }]);
  });

  it("undo puts the term back, or the pin", () => {
    const m = thread();
    apply(m, pin("a", "2026-10-11"));
    for (const change of [pin("a", null), { type: "unpin", data: { entry: "a", thread: "T" } } as Draft]) {
      const back = inverseOf([change], m) ?? [];
      apply(m, change, ...back);
      expect(pinOf(m, "a", "T")?.until).toBe("2026-10-11");
    }
  });
});
