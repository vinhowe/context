// Unit & fast-check invariant tests for subtree-aware VISUAL mode (V), uniform batch operators
// (Tab/⇧Tab, J/K, dd, D, x, 1-5, yy), single-undo atomicity, and leaf/parent shape invariance.
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { localModel } from "$shared/model";
import { stanceOf, type Draft, type Entry, type Id, type Model } from "$shared/model";
import { inThreadOrder } from "$shared/threadorder";
import { groupOutline } from "./crossposts";
import { buildRows, isGroup, isRow, type Line, type Section } from "./outline";
import { computeVisualRange } from "./range";
import { movedBlockIn } from "./reorder";

const state = vi.hoisted(() => ({
  today: "2026-12-01",
  at: "2026-12-01T15:00:00.000Z",
  model: null as unknown as Model,
  seq: 0,
  performs: 0,
  copied: "",
  current: undefined as Entry | undefined,
  outline: {
    expanded: [] as string[],
    shut: [] as string[],
    selectedKey: null as string | null,
    anchor: null as string | null,
    moving: null as { from: string; to: string; near: string } | null,
    logged: true,
    found: undefined,
  },
}));

function computeRows(): Line[] {
  const raw = buildRows(
    {
      members: (thread: Id) => state.model.members(thread),
      inOrder: (thread: Id, entries: readonly Entry[]) => inThreadOrder(state.model, thread, entries),
    },
    state.current,
    [],
    { expanded: state.outline.expanded, shut: state.outline.shut },
  );
  return groupOutline(raw, { model: state.model, shut: state.outline.shut, atGlance: false });
}

function selIndexOf(rows: readonly Line[]): number {
  if (!rows.length) return -1;
  const i = state.outline.selectedKey ? rows.findIndex((r) => r.key === state.outline.selectedKey) : -1;
  return i >= 0 ? i : rows.length - 1;
}

const nextAt = (): string => new Date(Date.parse(state.at) + ++state.seq * 1000).toISOString();

function applyDrafts(drafts: readonly Draft[]): Id[] {
  return drafts.map((d) => {
    const at = nextAt();
    const id = `EV${String(state.seq)}`;
    state.model.apply({ id, at, actor: "you", device: "test", ...d });
    return id;
  });
}

vi.mock("./store.svelte", () => ({
  store: {
    get model() {
      return state.model;
    },
    append: applyDrafts,
  },
}));

vi.mock("./sections.svelte", () => ({
  folds: { folded: [] as Section[], has: () => false, set: () => {} },
}));

vi.mock("./view.svelte", () => ({
  view: {
    get current() {
      return state.current;
    },
    get id() {
      return state.current?.id ?? null;
    },
    get inThread() {
      return state.current;
    },
    atGlance: false,
    over: null,
    span: "day" as const,
    date: state.today,
    today: state.today,
    seen: {
      members: (thread: Id) => state.model.members(thread),
      inOrder: (thread: Id, entries: readonly Entry[]) => inThreadOrder(state.model, thread, entries),
    },
  },
}));

vi.mock("./selection.svelte", () => ({
  outline: Object.defineProperties(state.outline, {
    view: { get: () => ({ current: state.current }) },
    rows: { get: computeRows },
    allRows: { get: computeRows },
    selIndex: { get: () => selIndexOf(computeRows()) },
    selLine: { get: () => computeRows()[selIndexOf(computeRows())] },
    selRow: {
      get: () => {
        const l = computeRows()[selIndexOf(computeRows())];
        return isRow(l) ? l : undefined;
      },
    },
    visual: { get: () => computeVisualRange(computeRows(), state.outline.anchor, selIndexOf(computeRows())) },
    range: { get: () => computeVisualRange(computeRows(), state.outline.anchor, selIndexOf(computeRows())).keys },
    inVisual: {
      get: () => computeVisualRange(computeRows(), state.outline.anchor, selIndexOf(computeRows())).roots.length > 0,
    },
    selectedRoots: {
      get: () => {
        const rows = computeRows();
        const idx = selIndexOf(rows);
        const vis = computeVisualRange(rows, state.outline.anchor, idx);
        if (vis.roots.length) return vis.roots;
        const l = rows[idx];
        return isRow(l) ? [l] : [];
      },
    },
    selected: {
      get: () => {
        const l = computeRows()[selIndexOf(computeRows())];
        return isRow(l) ? l.entry : undefined;
      },
    },
  }),
  keepSelected: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  selectNeighbor: () => {},
}));

vi.mock("./history", () => ({
  perform: (_label: string, drafts: Draft[]) => {
    state.performs++;
    applyDrafts(drafts);
    return Promise.resolve();
  },
  undo: () => Promise.resolve(null),
  redo: () => Promise.resolve(null),
}));

vi.mock("./ui.svelte", () => ({
  ui: { editing: null, vimMode: "normal" },
  flash: () => {},
  focusComposer: () => {},
  focusRoot: () => {},
}));

vi.mock("./edit", () => ({ saveEdit: async () => {} }));

import { deleteSelected, setSelectedStance, unfileSelected, yank } from "./changes";
import { toggleDoneSelected } from "./daykeys";
import { indent, outdent } from "./nesting";
import { moveInThread } from "./orderkeys";
import { swapRangeEnd, toggleRange } from "./threadof";

function addNote(id: Id, text: string, parents: readonly Id[]): void {
  applyDrafts([
    { type: "create", data: { entry: id, text } },
    ...parents.map((thread) => ({ type: "file" as const, data: { entry: id, thread } })),
  ]);
}

function seedThread(isDay = true): void {
  state.model = localModel();
  state.seq = 0;
  state.performs = 0;
  state.copied = "";
  state.outline.expanded = [];
  state.outline.shut = [];
  state.outline.selectedKey = null;
  state.outline.anchor = null;
  state.outline.moving = null;
  Object.defineProperty(globalThis, "window", {
    value: { sidebar: { copy: (s: string) => (state.copied = s) } },
    configurable: true,
  });
  applyDrafts([
    { type: "create", data: { entry: "root", text: isDay ? "Today" : "Research" } },
    ...(isDay
      ? [{ type: "buffer" as const, data: { thread: "root", span: "day" as const, of: state.today } }]
      : [{ type: "open" as const, data: { entry: "root" } }]),
    { type: "create", data: { entry: "res", text: "research" } },
    { type: "open", data: { entry: "res" } },
  ]);
  state.current = state.model.get("root");
}

function filingsSnap(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const e of state.model.entries.values()) {
    if (!e.deleted) out[e.id] = [...e.filings.keys()].sort();
  }
  return out;
}

function visualSnap(rows: readonly Line[]): string[] {
  return rows.map((l) =>
    isGroup(l)
      ? `G:${String(l.visualDepth)}:${l.parents
          .map((p) => p.id)
          .sort()
          .join(",")}`
      : isRow(l)
        ? `R:${String(l.visualDepth)}:${l.entry.id}`
        : l.key,
  );
}

describe("subtree-aware VISUAL range & batch operators", () => {
  beforeEach(() => seedThread(true));

  it("works at nested depths, deduplicates descendants into minimal roots, and supports o anchor swap", () => {
    addNote("p", "Parent", ["root"]);
    addNote("c1", "Child 1", ["p"]);
    addNote("c2", "Child 2", ["p"]);
    addNote("g1", "Grandchild", ["c1"]);
    const rows = computeRows();

    // Selecting nested c1..c2 works at depth 1 (not hardcoded depth 0), and g1 is covered by c1
    const nested = computeVisualRange(
      rows,
      "root/p/c1",
      rows.findIndex((l) => l.key === "root/p/c2"),
    );
    expect(nested.roots.map((r) => r.entry.id)).toEqual(["c1", "c2"]);
    expect([...nested.keys].sort()).toEqual(["root/p/c1", "root/p/c1/g1", "root/p/c2"]);

    // o swaps anchor and cursor without changing the selected roots
    state.outline.selectedKey = "root/p/c1";
    toggleRange();
    state.outline.selectedKey = "root/p/c2";
    swapRangeEnd();
    expect(state.outline.anchor).toBe("root/p/c2");
    expect(state.outline.selectedKey).toBe("root/p/c1");
  });

  it("V + Tab / Shift+Tab indents and outdents a multi-row sibling block in one undo while keeping VISUAL active", async () => {
    addNote("a", "Anchor in research", ["root", "res"]);
    addNote("b", "Plain 1", ["root"]);
    addNote("c", "Plain 2", ["root"]);

    state.outline.anchor = "root/b";
    state.outline.selectedKey = "root/c";

    // Tab #1: b & c join research in ONE undo; VISUAL stays on b..c
    state.performs = 0;
    await indent();
    expect(state.performs).toBe(1);
    expect(visualSnap(computeRows())).toEqual(["G:0:res", "R:1:a", "R:1:b", "R:1:c"]);
    expect(state.outline.anchor).toBe("root/b");
    expect(state.outline.selectedKey).toBe("root/c");

    // Tab #2: b & c nest under a in ONE undo (dropping shared res); VISUAL remaps to root/a/b..root/a/c!
    state.performs = 0;
    await indent();
    expect(state.performs).toBe(1);
    expect(visualSnap(computeRows())).toEqual(["G:0:res", "R:1:a", "R:2:b", "R:2:c"]);
    expect(state.outline.anchor).toBe("root/a/b");
    expect(state.outline.selectedKey).toBe("root/a/c");

    // Shift+Tab #1: b & c step back out into research in ONE undo, preserving order
    state.performs = 0;
    await outdent();
    expect(state.performs).toBe(1);
    expect(visualSnap(computeRows())).toEqual(["G:0:res", "R:1:a", "R:1:b", "R:1:c"]);
    expect(state.outline.anchor).toBe("root/b");
    expect(state.outline.selectedKey).toBe("root/c");

    // Shift+Tab #2: b & c step out to plain Today in ONE undo
    state.performs = 0;
    await outdent();
    expect(state.performs).toBe(1);
    expect(visualSnap(computeRows())).toEqual(["G:0:res", "R:1:a", "R:0:b", "R:0:c"]);
  });

  it("V + J / K glides a multi-row sibling block up and down in one undo, keeping VISUAL active", async () => {
    addNote("a", "One", ["root"]);
    addNote("b", "Two", ["root"]);
    addNote("c", "Three", ["root"]);
    addNote("d", "Four", ["root"]);

    state.outline.anchor = "root/b";
    state.outline.selectedKey = "root/c";

    state.performs = 0;
    await moveInThread(1);
    expect(state.performs).toBe(1);
    expect(visualSnap(computeRows())).toEqual(["R:0:a", "R:0:d", "R:0:b", "R:0:c"]);
    expect(state.outline.anchor).toBe("root/b");
    expect(state.outline.selectedKey).toBe("root/c");

    await moveInThread(-1);
    expect(visualSnap(computeRows())).toEqual(["R:0:a", "R:0:b", "R:0:c", "R:0:d"]);
  });

  it("J / K at the edge of a nested parent fold pops the row out after / before its parent", async () => {
    addNote("parent", "Parent", ["root"]);
    addNote("c1", "First child", ["parent"]);
    addNote("c2", "Second child", ["parent"]);
    state.outline.expanded.push("root/parent");

    // K on first child pops it out immediately before `parent`.
    state.outline.selectedKey = "root/parent/c1";
    await moveInThread(-1);
    expect(visualSnap(computeRows())).toEqual(["R:0:c1", "R:0:parent", "R:1:c2"]);
    expect(state.outline.selectedKey).toBe("root/c1");

    // J on remaining last child pops it out immediately after `parent`.
    state.outline.selectedKey = "root/parent/c2";
    await moveInThread(1);
    expect(visualSnap(computeRows())).toEqual(["R:0:c1", "R:0:parent", "R:0:c2"]);
    expect(state.outline.selectedKey).toBe("root/c2");
  });

  it("batch stance (1-5), cross-off (x), yank (yy), dd, and D work uniformly on leaf AND parent bullets in one undo", async () => {
    seedThread(false); // regular thread so x uses cross-off
    addNote("a", "Parent bullet", ["root"]);
    addNote("child", "Sub-item", ["a"]);
    addNote("b", "Leaf bullet", ["root"]);

    state.outline.anchor = "root/a";
    state.outline.selectedKey = "root/b";
    const roots = computeVisualRange(computeRows(), "root/a", 2).roots;
    expect(roots.map((r) => r.entry.id)).toEqual(["a", "b"]);

    // Stance works on parent bullet `a` AND leaf `b` in 1 undo
    state.performs = 0;
    setSelectedStance(4, roots);
    expect(state.performs).toBe(1);
    expect(stanceOf(state.model.get("a")!)).toBe(4);
    expect(stanceOf(state.model.get("b")!)).toBe(4);

    // x crosses off parent bullet `a` AND leaf `b` in 1 undo
    state.performs = 0;
    await toggleDoneSelected(roots);
    expect(state.performs).toBe(1);
    expect(state.model.get("a")?.crossed).toBe(true);
    expect(state.model.get("b")?.crossed).toBe(true);

    // yy copies both texts joined by newline
    yank(roots);
    expect(state.copied).toBe("Parent bullet\nLeaf bullet");

    // dd unfiles both in 1 undo
    state.performs = 0;
    await unfileSelected(roots);
    expect(state.performs).toBe(1);
    expect(state.model.get("a")?.filings.has("root")).toBe(false);
    expect(state.model.get("b")?.filings.has("root")).toBe(false);

    // D deletes both in 1 undo
    state.performs = 0;
    await deleteSelected(roots);
    expect(state.performs).toBe(1);
    expect(state.model.get("a")?.deleted).toBe(true);
    expect(state.model.get("b")?.deleted).toBe(true);
  });
});

describe("fast-check batch laws", () => {
  it("batch indent -> outdent is an exact inverse and 1 undo each across random sibling spans", async () => {
    const arb = fc.record({
      inRes: fc.array(fc.boolean(), { minLength: 2, maxLength: 6 }),
      from: fc.integer({ min: 0, max: 5 }),
      len: fc.integer({ min: 1, max: 4 }),
    });
    await fc.assert(
      fc.asyncProperty(arb, async ({ inRes, from, len }) => {
        seedThread(true);
        inRes.forEach((cross, i) => addNote(`n${String(i)}`, `Item ${String(i)}`, cross ? ["root", "res"] : ["root"]));
        const start = from % inRes.length;
        const end = Math.min(inRes.length - 1, start + len - 1);
        state.outline.anchor = `root/n${String(start)}`;
        state.outline.selectedKey = `root/n${String(end)}`;

        const beforeFilings = filingsSnap();
        const beforeVisual = visualSnap(computeRows());

        state.performs = 0;
        await indent();
        if (JSON.stringify(filingsSnap()) !== JSON.stringify(beforeFilings)) {
          expect(state.performs).toBe(1);
          state.performs = 0;
          await outdent();
          expect(state.performs).toBe(1);
          expect(filingsSnap()).toEqual(beforeFilings);
          expect(visualSnap(computeRows())).toEqual(beforeVisual);
        }
      }),
      { numRuns: Number(process.env.FC_RUNS ?? 100) },
    );
  });

  it("movedBlockIn down then up is an exact inverse for any contiguous block not at bottom", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 3, max: 8 }),
        fc.integer({ min: 0, max: 7 }),
        fc.integer({ min: 1, max: 4 }),
        (n, rawStart, rawLen) => {
          const all = Array.from({ length: n }, (_, i) => `e${String(i)}`);
          const start = rawStart % (n - 1);
          const end = Math.min(n - 2, start + rawLen - 1);
          const block = all.slice(start, end + 1);
          const down = movedBlockIn(all, all, block, 1);
          expect(down).toBeDefined();
          const back = movedBlockIn(down!, down!, block, -1);
          expect(back).toEqual(all);
        },
      ),
      { numRuns: 100 },
    );
  });
});
