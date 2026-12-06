import { describe, expect, it } from "vitest";
import { type Model, bodyOf, isThread, stanceOf, titleOf, withTitle, type Draft, type Ev } from "./model";
import { newId } from "./ids";
import { localModel } from "$shared/model";

let clock = Date.parse("2026-10-02T09:00:00Z");
function stamp(d: Draft): Ev {
  clock += 1000;
  return { id: newId(clock), at: new Date(clock).toISOString(), actor: "you", device: "test", ...d };
}
function run(...drafts: Draft[]): Model {
  const m = localModel();
  for (const d of drafts) m.apply(stamp(d));
  return m;
}

describe("Model", () => {
  it("a thread is an entry with members or an open state", () => {
    const m = run(
      { type: "create", data: { entry: "T", text: "Job apps" } },
      { type: "create", data: { entry: "e1", text: "uneasy" } },
      { type: "create", data: { entry: "P", text: "Plain" } },
      { type: "file", data: { entry: "e1", thread: "T" } },
      { type: "feel", data: { entry: "e1", stance: 2 } },
    );
    expect(isThread(m.get("T")!)).toBe(true);
    expect(isThread(m.get("e1")!)).toBe(false);
    expect(isThread(m.get("P")!)).toBe(false);
    expect(m.members("T").map((e) => e.id)).toEqual(["e1"]);
    expect(stanceOf(m.get("e1")!)).toBe(2);
  });

  it("an explicitly titled entry is a thread (even with no members) and demotes when untitled", () => {
    const m = run(
      { type: "create", data: { entry: "H", text: "# Ideas" } },
      { type: "title", data: { entry: "H", title: "Ideas" } },
    );
    expect(isThread(m.get("H")!)).toBe(true);
    expect(m.threads().map((e) => e.id)).toEqual(["H"]);
    expect(m.unfiled()).toEqual([]);
    m.apply(stamp({ type: "title", data: { entry: "H", title: null } }));
    expect(isThread(m.get("H")!)).toBe(false);
    expect(m.threads()).toEqual([]);
    expect(m.unfiled().map((e) => e.id)).toEqual(["H"]);
  });

  it("multi-filing puts one entry in several threads; unfile removes one", () => {
    const m = run(
      { type: "create", data: { entry: "A", text: "Blog" } },
      { type: "create", data: { entry: "B", text: "Apps" } },
      { type: "create", data: { entry: "x", text: "bridge" } },
      { type: "file", data: { entry: "x", thread: "A" } },
      { type: "file", data: { entry: "x", thread: "B" } },
      { type: "unfile", data: { entry: "x", thread: "A" } },
    );
    expect(m.members("A")).toEqual([]);
    expect(m.members("B").map((e) => e.id)).toEqual(["x"]);
    expect([...m.get("x")!.filings.keys()]).toEqual(["B"]);
  });

  it("a stance is the entry's: the felt one kept, the latest reading counting, wherever it's filed", () => {
    const m = run(
      { type: "create", data: { entry: "T", text: "T" } },
      { type: "create", data: { entry: "U", text: "U" } },
      { type: "create", data: { entry: "e", text: "e" } },
      { type: "file", data: { entry: "e", thread: "T" } },
      { type: "feel", data: { entry: "e", stance: 2 } },
      { type: "file", data: { entry: "e", thread: "U" } },
      { type: "feel", data: { entry: "e", stance: 4 } },
    );
    const e = m.get("e")!;
    expect(e.stance).toEqual({ felt: 2, read: 4 });
    expect(stanceOf(e)).toBe(4);
    m.apply({
      id: "z",
      at: "2026-10-10T00:00:00Z",
      actor: "you",
      device: "d",
      type: "feel",
      data: { entry: "e", stance: null },
    });
    expect(stanceOf(e)).toBeUndefined();
  });

  it("edits bump versions; a name that is the first line keeps it out of the notes", () => {
    const m = run(
      { type: "create", data: { entry: "T", text: "# PhD apps" } },
      { type: "edit", data: { entry: "T", text: "# PhD apps\n\nWhy: research I chose." } },
      { type: "title", data: { entry: "T", title: "PhD apps" } },
    );
    const t = m.get("T")!;
    expect(t.versions).toBe(2);
    expect(titleOf(t)).toBe("PhD apps");
    expect(bodyOf(t)).toBe("Why: research I chose.");
    expect(withTitle(t, "PhD applications")).toBe("PhD applications\n\nWhy: research I chose.");
  });

  it("open/resolve track pursuit state", () => {
    const m = run(
      { type: "create", data: { entry: "R", text: "Learn Rust" } },
      { type: "open", data: { entry: "R" } },
      { type: "resolve", data: { entry: "R", outcome: "let_go" } },
    );
    expect(m.get("R")!.state).toBe("resolved");
    expect(m.get("R")!.outcome).toBe("let_go");
  });

  it("tolerates unknown types and dangling references", () => {
    const m = localModel();
    m.apply(stamp({ type: "file", data: { entry: "nope", thread: "nada" } }));
    m.apply({ ...stamp({ type: "open", data: { entry: "x" } }), type: "frobnicate" } as unknown as Ev);
    expect(m.entries.size).toBe(0);
  });

  it("threads(): by activity, the latest first; unfiled() is the raw queue", () => {
    const m = run(
      { type: "create", data: { entry: "A", text: "A" } },
      { type: "create", data: { entry: "B", text: "B" } },
      { type: "create", data: { entry: "C", text: "C" } },
      { type: "open", data: { entry: "B" } },
      { type: "open", data: { entry: "C" } },
      { type: "open", data: { entry: "A" } },
      { type: "edit", data: { entry: "B", text: "B, edited" } },
      { type: "create", data: { entry: "raw", text: "loose thought" } },
    );
    expect(m.threads().map((e) => e.id)).toEqual(["B", "A", "C"]);
    expect(m.unfiled().map((e) => e.id)).toEqual(["raw"]);
  });
});

describe("sub-threads", () => {
  it("a thread filed into another is a member there and a thread itself, not unfiled", () => {
    const m = run(
      { type: "create", data: { entry: "R", text: "Research" } },
      { type: "open", data: { entry: "R" } },
      { type: "create", data: { entry: "F", text: "Replicate Fig. 3" } },
      { type: "file", data: { entry: "F", thread: "R" } },
      { type: "open", data: { entry: "F" } },
      { type: "create", data: { entry: "loose", text: "no thread" } },
    );
    expect(m.members("R").map((e) => e.id)).toEqual(["F"]);
    expect(isThread(m.get("F")!)).toBe(true);
    expect([...m.get("F")!.filings.keys()]).toEqual(["R"]);
    expect(m.unfiled().map((e) => e.id)).toEqual(["loose"]);
  });
});

describe("newId", () => {
  it("sorts by time", () => {
    expect(newId(1000) < newId(2000)).toBe(true);
    expect(newId()).toHaveLength(26);
  });
});
