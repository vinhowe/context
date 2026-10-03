import { describe, expect, it } from "vitest";
import { Model, bodyOf, isThread, stanceIn, titleOf, withTitle, type Draft, type Ev } from "./model";
import { fuzzyScore } from "./fuzzy";
import { newId } from "./ids";

let clock = Date.parse("2026-10-02T09:00:00Z");
function stamp(d: Draft): Ev {
  clock += 1000;
  return { id: newId(clock), v: 1, at: new Date(clock).toISOString(), actor: "you", device: "test", ...d } as Ev;
}
function run(...drafts: Draft[]): Model {
  const m = new Model();
  for (const d of drafts) m.apply(stamp(d));
  return m;
}

describe("Model", () => {
  it("a thread is an entry with members, an open state, or a focus", () => {
    const m = run(
      { type: "create", data: { entry: "T", text: "Job apps" } },
      { type: "create", data: { entry: "e1", text: "uneasy" } },
      { type: "create", data: { entry: "P", text: "Plain" } },
      { type: "file", data: { entry: "e1", thread: "T", stance: 2 } },
    );
    expect(isThread(m.get("T")!)).toBe(true);
    expect(isThread(m.get("e1")!)).toBe(false);
    expect(isThread(m.get("P")!)).toBe(false);
    expect(m.members("T").map((e) => e.id)).toEqual(["e1"]);
    expect(stanceIn(m.get("e1")!, "T")).toBe(2);
  });

  it("focus maintains an MRU stack with the current thread on top", () => {
    const m = run(
      { type: "create", data: { entry: "A", text: "A" } },
      { type: "create", data: { entry: "B", text: "B" } },
      { type: "create", data: { entry: "C", text: "C" } },
      { type: "focus", data: { thread: "A" } },
      { type: "focus", data: { thread: "B" } },
      { type: "focus", data: { thread: "C" } },
      { type: "focus", data: { thread: "A" } },
    );
    expect(m.mru).toEqual(["A", "C", "B"]);
    expect(m.current?.id).toBe("A");
  });

  it("multi-filing puts one entry in several threads; unfile removes one", () => {
    const m = run(
      { type: "create", data: { entry: "A", text: "Blog" } },
      { type: "create", data: { entry: "B", text: "Apps" } },
      { type: "create", data: { entry: "x", text: "bridge" } },
      { type: "file", data: { entry: "x", thread: "A", stance: 5 } },
      { type: "file", data: { entry: "x", thread: "B", stance: 2 } },
      { type: "unfile", data: { entry: "x", thread: "A" } },
    );
    expect(m.members("A")).toEqual([]);
    expect(m.members("B").map((e) => e.id)).toEqual(["x"]);
    expect([...m.get("x")!.filings.keys()]).toEqual(["B"]);
  });

  it("restance keeps the felt stance and records the later reading", () => {
    const m = run(
      { type: "create", data: { entry: "T", text: "T" } },
      { type: "create", data: { entry: "e", text: "e" } },
      { type: "file", data: { entry: "e", thread: "T", stance: 2 } },
      { type: "restance", data: { entry: "e", thread: "T", stance: 4 } },
    );
    const f = m.get("e")!.filings.get("T")!;
    expect(f.felt).toBe(2);
    expect(f.read).toBe(4);
    expect(stanceIn(m.get("e")!, "T")).toBe(4);
  });

  it("edits bump versions; title and body split on the first line", () => {
    const m = run(
      { type: "create", data: { entry: "T", text: "# PhD apps" } },
      { type: "edit", data: { entry: "T", text: "# PhD apps\n\nWhy: research I chose." } },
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
    const m = new Model();
    m.apply(stamp({ type: "file", data: { entry: "nope", thread: "nada" } }));
    m.apply({ ...stamp({ type: "open", data: { entry: "x" } }), type: "frobnicate" } as unknown as Ev);
    expect(m.entries.size).toBe(0);
    expect(m.count).toBe(2);
  });

  it("threads(): stack first, then the rest by activity; unfiled() is the raw queue", () => {
    const m = run(
      { type: "create", data: { entry: "A", text: "A" } },
      { type: "create", data: { entry: "B", text: "B" } },
      { type: "create", data: { entry: "C", text: "C" } },
      { type: "open", data: { entry: "B" } },
      { type: "open", data: { entry: "C" } },
      { type: "focus", data: { thread: "A" } },
      { type: "create", data: { entry: "raw", text: "loose thought" } },
    );
    expect(m.threads().map((e) => e.id)).toEqual(["A", "C", "B"]);
    expect(m.unfiled().map((e) => e.id)).toEqual(["raw"]);
  });
});

describe("unfocus", () => {
  it("leaves the current thread but keeps the stack; the next focus re-enters", () => {
    const m = run(
      { type: "create", data: { entry: "A", text: "A" } },
      { type: "focus", data: { thread: "A" } },
      { type: "unfocus", data: { thread: "A" } },
    );
    expect(m.current).toBeUndefined();
    expect(m.mru).toEqual(["A"]);
    m.apply(stamp({ type: "focus", data: { thread: "A" } }));
    expect(m.current?.id).toBe("A");
  });
});

describe("visits", () => {
  const at = (s: number) => new Date(Date.parse("2026-10-02T09:00:00Z") + s * 1000).toISOString();
  const ev = (s: number, d: Draft): Ev => ({ id: newId(s), v: 1, at: at(s), actor: "you", device: "test", ...d }) as Ev;
  function timeline(...steps: [number, Draft][]): Model {
    const m = new Model();
    m.apply(ev(0, { type: "create", data: { entry: "A", text: "A" } }));
    m.apply(ev(0, { type: "create", data: { entry: "B", text: "B" } }));
    for (const [s, d] of steps) m.apply(ev(s, d));
    return m;
  }

  it("each focus is a span, ended by the next thread, leaving, or going away", () => {
    const m = timeline(
      [60, { type: "focus", data: { thread: "A" } }],
      [600, { type: "focus", data: { thread: "A" } }], // already in it: same span
      [1200, { type: "focus", data: { thread: "B" } }],
      [1800, { type: "unfocus", data: { thread: "B" } }],
      [2400, { type: "focus", data: { thread: "A" } }],
      [9000, { type: "unfocus", data: { thread: "A", reason: "idle", since: at(4200) } }],
      [9600, { type: "focus", data: { thread: "B" } }],
    );
    expect(m.visits).toMatchObject([
      { thread: "A", start: at(60), end: at(1200), how: "switch", to: "B" },
      { thread: "B", start: at(1200), end: at(1800), how: "leave" },
      { thread: "A", start: at(2400), end: at(4200), how: "idle" }, // ended when you went away
      { thread: "B", start: at(9600) }, // still in it
    ]);
  });

  it("a quick look elsewhere and back is one span in the thread's log", () => {
    const m = timeline(
      [0, { type: "focus", data: { thread: "A" } }],
      [600, { type: "focus", data: { thread: "B" } }],
      [630, { type: "focus", data: { thread: "A" } }],
      [1200, { type: "focus", data: { thread: "B" } }],
    );
    expect(m.spansIn("A")).toMatchObject([{ thread: "A", start: at(0), end: at(1200), how: "switch", to: "B" }]);
    expect(m.spansIn("B").length).toBe(2);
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
      { type: "focus", data: { thread: "F" } },
      { type: "create", data: { entry: "loose", text: "no thread" } },
    );
    expect(m.members("R").map((e) => e.id)).toEqual(["F"]);
    expect(isThread(m.get("F")!)).toBe(true);
    expect([...m.get("F")!.filings.keys()]).toEqual(["R"]);
    expect(m.unfiled().map((e) => e.id)).toEqual(["loose"]);
  });
});

describe("roots", () => {
  it("lists threads inside no other thread", () => {
    const m = run(
      { type: "create", data: { entry: "R", text: "Research" } },
      { type: "open", data: { entry: "R" } },
      { type: "create", data: { entry: "C", text: "Child" } },
      { type: "file", data: { entry: "C", thread: "R" } },
      { type: "open", data: { entry: "C" } },
      { type: "create", data: { entry: "loose", text: "x" } },
    );
    expect(m.roots().map((e) => e.id)).toEqual(["R"]);
  });
});

describe("ancestors", () => {
  it("walks containment transitively and tolerates cycles", () => {
    const m = run(
      { type: "create", data: { entry: "G", text: "Grand" } },
      { type: "create", data: { entry: "P", text: "Parent" } },
      { type: "create", data: { entry: "C", text: "Child" } },
      { type: "create", data: { entry: "Q", text: "Other parent" } },
      { type: "file", data: { entry: "P", thread: "G" } },
      { type: "file", data: { entry: "C", thread: "P" } },
      { type: "file", data: { entry: "C", thread: "Q" } },
      { type: "file", data: { entry: "G", thread: "C" } }, // a cycle
    );
    expect([...m.ancestors("C")].sort()).toEqual(["G", "P", "Q"]);
    expect(m.ancestors("Q").size).toBe(0);
  });
});

describe("fuzzyScore", () => {
  it("matches subsequences and prefers word starts and prefixes", () => {
    expect(fuzzyScore("pa", "PhD apps")).toBeGreaterThan(0);
    expect(fuzzyScore("xyz", "PhD apps")).toBe(0);
    expect(fuzzyScore("ph", "PhD apps")).toBeGreaterThan(fuzzyScore("ph", "Graphs"));
  });
});

describe("newId", () => {
  it("sorts by time", () => {
    expect(newId(1000) < newId(2000)).toBe(true);
    expect(newId()).toHaveLength(26);
  });
});
