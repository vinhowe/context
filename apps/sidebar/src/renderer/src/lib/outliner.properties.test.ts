// Property-based & integration invariants for the unified visual outliner:
// exercises real buildRows + groupOutline + newRowPreview + newrow + nesting + folding
// over both targeted regressions and random fast-check command sequences.
import fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { localModel } from "$shared/model";
import type { Draft, Entry, Id, Model } from "$shared/model";
import { inThreadOrder } from "$shared/threadorder";
import { groupOutline, newRowPreview, otherParentsOf, sameParents } from "./crossposts";
import { buildRows, isGroup, isRow, type GroupLine, type Line, type Row, type Section } from "./outline";
import type { NewRow } from "./ui.svelte";

const state = vi.hoisted(() => ({
  today: "2026-12-01",
  at: "2026-12-01T15:00:00.000Z",
  model: null as unknown as Model,
  seq: 0,
  current: undefined as Entry | undefined,
  outline: {
    expanded: [] as string[],
    shut: [] as string[],
    selectedKey: null as string | null,
    moving: null as { from: string; to: string; near: string } | null,
    logged: true,
    found: undefined,
    peeked: [] as string[],
    setPeek(key: string, open: boolean) {
      state.outline.peeked = open
        ? state.outline.peeked.includes(key)
          ? state.outline.peeked
          : [...state.outline.peeked, key]
        : state.outline.peeked.filter((k) => k !== key);
    },
    clearPeeks() {
      state.outline.peeked = [];
    },
  },
  ui: { editing: null as NewRow | null, vimMode: "insert" },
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
    selectedRoots: {
      get: () => {
        const l = computeRows()[selIndexOf(computeRows())];
        return isRow(l) ? [l] : [];
      },
    },
  }),
  move: (delta: number) => {
    const rows = computeRows();
    const next = rows[Math.max(0, Math.min(rows.length - 1, selIndexOf(rows) + delta))];
    if (next) state.outline.selectedKey = next.key;
  },
}));

vi.mock("./history", () => ({
  perform: (_label: string, drafts: Draft[]) => {
    applyDrafts(drafts);
    return Promise.resolve();
  },
}));

vi.mock("./ui.svelte", () => ({ ui: state.ui, flash: () => {}, focusComposer: () => {}, focusRoot: () => {} }));

vi.mock("./edit", () => ({
  editableFrom: () => undefined,
  editInto: () => {},
  handoff: () => {},
  saveEdit: async () => {},
}));

import { closeAll, closeFold, openAllVisible, openFold } from "./folding";
import { indent, outdent } from "./nesting";
import { keepNew, openNew, shiftNew } from "./newrow";

function apply(...drafts: Draft[]): void {
  applyDrafts(drafts);
}

function seedTodayWithParents(): void {
  state.model = localModel();
  state.seq = 0;
  state.outline.expanded = [];
  state.outline.shut = [];
  state.outline.selectedKey = null;
  state.outline.moving = null;
  state.ui.editing = null;
  apply(
    { type: "create", data: { entry: "day", text: "Today" } },
    { type: "buffer", data: { thread: "day", span: "day", of: state.today } },
    { type: "create", data: { entry: "res", text: "research" } },
    { type: "open", data: { entry: "res" } },
    { type: "create", data: { entry: "des", text: "design" } },
    { type: "open", data: { entry: "des" } },
  );
  state.current = state.model.get("day");
}

function parentRowOf(rows: readonly Line[], index: number, depth: number): Row | undefined {
  for (let i = index - 1; i >= 0; i--) {
    const l = rows[i];
    if (isRow(l) && l.depth === depth - 1) return l;
  }
  return undefined;
}

function assertUniqueKeysAndGroups(rows: readonly Line[]): Map<string, GroupLine> {
  const keys = new Set<string>();
  const groupsByKey = new Map<string, GroupLine>();
  for (const l of rows) {
    expect(keys.has(l.key), `duplicate key: ${l.key}`).toBe(false);
    keys.add(l.key);
    if (!isGroup(l)) continue;
    expect(l.count).toBeGreaterThan(0);
    expect(l.parents.length).toBeGreaterThan(0);
    groupsByKey.set(l.key, l);
  }
  return groupsByKey;
}

function assertSingleRow(rows: readonly Line[], i: number, l: Row, groupsByKey: Map<string, GroupLine>): void {
  const actualOther = otherParentsOf(state.model, l.entry, l.context)
    .map((t) => t.id)
    .sort();
  const group = l.groupKey ? groupsByKey.get(l.groupKey) : undefined;
  const shownOther = (group?.parents ?? []).map((p) => p.id).sort();
  expect(shownOther, `filing mismatch on ${l.key} (thread=${String(l.thread)})`).toEqual(actualOther);

  const parent = l.depth > 0 ? parentRowOf(rows, i, l.depth) : undefined;
  const expectedBase = parent ? parent.visualDepth + 1 : 0;
  expect(l.visualDepth, `visualDepth mismatch on ${l.key}`).toBe(group ? group.visualDepth + 1 : expectedBase);
  if (group) expect(group.visualDepth).toBe(expectedBase);
}

function assertRowTruthAndDepth(rows: readonly Line[], groupsByKey: Map<string, GroupLine>): void {
  for (let i = 0; i < rows.length; i++) {
    const l = rows[i]!;
    if (isGroup(l)) {
      const parent = l.depth > 0 ? parentRowOf(rows, i, l.depth) : undefined;
      expect(l.visualDepth).toBe(parent ? parent.visualDepth + 1 : 0);
    } else if (isRow(l)) {
      assertSingleRow(rows, i, l, groupsByKey);
    }
  }
}

function endOfGroupSpan(rows: readonly Line[], start: number, g1: GroupLine): number {
  let j = start + 1;
  while (j < rows.length) {
    const next = rows[j]!;
    const inside =
      (isRow(next) && (next.groupKey === g1.key || next.depth > g1.depth)) || (isGroup(next) && next.depth > g1.depth);
    if (!inside) break;
    j++;
  }
  return j;
}

function assertCoalescedGroups(rows: readonly Line[]): void {
  for (let i = 0; i < rows.length; i++) {
    const g1 = rows[i];
    if (!isGroup(g1)) continue;
    const after = rows[endOfGroupSpan(rows, i, g1)];
    const sameLevel =
      isGroup(after) && after.depth === g1.depth && after.parentKey === g1.parentKey && after.context === g1.context;
    if (sameLevel) {
      expect(sameParents(g1.parents, after.parents), `uncoalesced adjacent groups ${g1.key} and ${after.key}`).toBe(
        false,
      );
    }
  }
}

/** Universal invariants that MUST hold after every outliner action. */
function assertOutlineInvariants(rows: readonly Line[]): void {
  const groupsByKey = assertUniqueKeysAndGroups(rows);
  assertRowTruthAndDepth(rows, groupsByKey);
  assertCoalescedGroups(rows);
}

function liveEntries(): Entry[] {
  return [...state.model.entries.values()].filter((e) => !e.deleted);
}

function filingsSnapshot(): Record<string, string[]> {
  const snap: Record<string, string[]> = {};
  for (const e of liveEntries()) {
    snap[e.id] = [...e.filings.keys()].sort();
  }
  return snap;
}

function visualSnapshot(rows: readonly Line[]): string[] {
  return rows.map((l) =>
    isGroup(l)
      ? `G:${String(l.visualDepth)}:${l.parents
          .map((p) => p.id)
          .sort()
          .join(",")}:${String(l.expanded)}:${String(l.count)}`
      : isRow(l)
        ? `R:${String(l.visualDepth)}:${l.entry.id}`
        : `O:${String(l.visualDepth)}:${l.key}`,
  );
}

function addNote(id: Id, text: string, parents: readonly Id[]): void {
  apply(
    { type: "create", data: { entry: id, text } },
    ...parents.map((thread) => ({ type: "file" as const, data: { entry: id, thread } })),
  );
}

describe("outliner regressions & GroupLine folding", () => {
  beforeEach(seedTodayWithParents);

  it("keeps the research GroupLine when tabbing the second item under the first, with monotonic visualDepth and exact Shift+Tab inverse", async () => {
    addNote("a", "First research note", ["day", "res"]);
    addNote("b", "Second research note", ["day", "res"]);

    const beforeRows = computeRows();
    const beforeFilings = filingsSnapshot();
    const beforeVisual = visualSnapshot(beforeRows);
    assertOutlineInvariants(beforeRows);
    expect(beforeVisual).toEqual(["G:0:res:true:2", "R:1:a", "R:1:b"]);

    state.outline.selectedKey = "day/b";
    await indent();
    const afterTab = computeRows();
    assertOutlineInvariants(afterTab);
    expect(visualSnapshot(afterTab)).toEqual(["G:0:res:true:1", "R:1:a", "R:2:b"]);
    expect([...state.model.get("a")!.filings.keys()].sort()).toEqual(["day", "res"]);
    expect([...state.model.get("b")!.filings.keys()]).toEqual(["a"]);

    await outdent();
    const afterOutdent = computeRows();
    assertOutlineInvariants(afterOutdent);
    expect(filingsSnapshot()).toEqual(beforeFilings);
    expect(visualSnapshot(afterOutdent)).toEqual(beforeVisual);

    await outdent();
    const afterPlain = computeRows();
    assertOutlineInvariants(afterPlain);
    expect(visualSnapshot(afterPlain)).toEqual(["G:0:res:true:1", "R:1:a", "R:0:b"]);
  });

  it("folds and unfolds a GroupLine with h/zc, l/zo, zM, zR, and o/O on GroupLine", () => {
    addNote("a", "First", ["day", "res"]);
    addNote("b", "Child", ["a"]);
    addNote("p", "Plain", ["day"]);

    state.outline.selectedKey = "day/a/b";
    closeFold();
    expect(state.outline.selectedKey).toBe("day/a");
    closeFold();
    expect(computeRows().some((l) => isRow(l) && l.entry.id === "b")).toBe(false);
    closeFold();
    const g = computeRows().find(isGroup)!;
    expect(state.outline.selectedKey).toBe(g.key);
    closeFold();
    expect(visualSnapshot(computeRows())).toEqual(["G:0:res:false:1", "R:0:p"]);

    openNew(false);
    expect(state.outline.shut).not.toContain(g.key);
    expect(state.ui.editing?.at).toBe(g.key);
    expect(state.ui.editing?.above).toBe(false);
    expect(state.ui.editing?.choices?.extra).toEqual(["res"]);
    expect(keepNew("Added at top of group", false)).toBe(true);
    assertOutlineInvariants(computeRows());

    closeAll();
    expect(computeRows().find(isGroup)?.expanded).toBe(false);
    openAllVisible();
    expect(computeRows().find(isGroup)?.expanded).toBe(true);
    state.outline.selectedKey = computeRows().find(isGroup)!.key;
    openFold();
    expect(isRow(computeRows().find((l) => l.key === state.outline.selectedKey))).toBe(true);
  });

  it("pops NewRow above GroupLine on Shift+Tab after O on the first row in a group", () => {
    addNote("a", "First", ["day", "res"]);
    const g = computeRows().find(isGroup)!;
    state.outline.selectedKey = "day/a";
    openNew(true);
    expect(state.ui.editing?.at).toBe("day/a");
    expect(state.ui.editing?.choices?.extra).toEqual(["res"]);
    shiftNew(state.ui.editing!, "Plain above", -1);
    expect(state.ui.editing?.at).toBe(g.key);
    expect(state.ui.editing?.above).toBe(true);
    expect(state.ui.editing?.choices).toBeUndefined();
    const slot = {
      at: state.ui.editing!.at,
      above: state.ui.editing!.above,
      depth: state.ui.editing!.depth,
      context: "day",
      extra: [],
    };
    expect(newRowPreview(computeRows(), state.model, slot, false)).toEqual({
      baseDepth: 0,
      rowDepth: 0,
      previewParents: [],
    });
  });
});

type Op =
  | { kind: "new"; before: boolean; extra: Id[]; tabs: number }
  | { kind: "select"; idx: number }
  | { kind: "indent" }
  | { kind: "outdent" }
  | { kind: "closeFold" }
  | { kind: "openFold" };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("new" as const),
      before: fc.boolean(),
      extra: fc.subarray(["res", "des"] as Id[]),
      tabs: fc.integer({ min: -2, max: 2 }),
    }),
  },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("select" as const), idx: fc.integer({ min: 0, max: 12 }) }) },
  { weight: 3, arbitrary: fc.constant({ kind: "indent" as const }) },
  { weight: 3, arbitrary: fc.constant({ kind: "outdent" as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: "closeFold" as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: "openFold" as const }) },
);

function previewOfEditing(ed: NewRow) {
  const context = ed.into && "thread" in ed.into ? ed.into.thread : null;
  const slot = {
    at: ed.at,
    above: ed.above,
    depth: ed.depth,
    ...(ed.parent ? { parent: ed.parent } : {}),
    context,
    extra: ed.choices?.extra ?? [],
  };
  return newRowPreview(computeRows(), state.model, slot, false);
}

function runNewOp(op: Extract<Op, { kind: "new" }>, step: number): void {
  openNew(op.before);
  const current = state.ui.editing;
  if (current && op.extra.length > 0 && !current.choices?.extra.length) {
    state.ui.editing = { ...current, choices: { stance: null, pin: null, today: false, extra: op.extra } };
  }
  const dir: 1 | -1 = op.tabs >= 0 ? 1 : -1;
  for (let k = 0; k < Math.abs(op.tabs) && state.ui.editing; k++) {
    shiftNew(state.ui.editing, `Item ${String(step)}`, dir);
  }
  const ed = state.ui.editing;
  if (!ed) return;
  const preview = previewOfEditing(ed);
  expect(preview.rowDepth).toBeGreaterThanOrEqual(preview.baseDepth);
  keepNew(`Item ${String(step)}`, false);
}

async function runOp(op: Op, step: number): Promise<void> {
  if (op.kind === "select") {
    const rows = computeRows();
    const pick = rows[op.idx % Math.max(1, rows.length)];
    if (pick) state.outline.selectedKey = pick.key;
  } else if (op.kind === "indent") {
    await indent();
  } else if (op.kind === "outdent") {
    await outdent();
  } else if (op.kind === "closeFold") {
    closeFold();
  } else if (op.kind === "openFold") {
    openFold();
  } else {
    runNewOp(op, step);
  }
}

interface NoteSpec {
  extra: Id[];
  nestUnderPrev: boolean;
}

const specsArb = (minLength: number, maxLength: number) =>
  fc.array(fc.record({ extra: fc.subarray(["res", "des"] as Id[]), nestUnderPrev: fc.boolean() }), {
    minLength,
    maxLength,
  });

function seedSpecs(specs: readonly NoteSpec[]): void {
  seedTodayWithParents();
  let prevId: Id | null = null;
  specs.forEach((s, i) => {
    const id = `n${String(i)}`;
    addNote(id, `Note ${String(i)}`, s.nestUnderPrev && prevId ? [prevId] : ["day", ...s.extra]);
    prevId = id;
  });
}

describe("outliner fast-check invariants", () => {
  it("preserves filing truthfulness, monotonic visualDepth, and coalescing across random edit/indent/fold sequences", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 5, maxLength: 25 }), async (ops) => {
        seedTodayWithParents();
        for (let i = 0; i < ops.length; i++) {
          await runOp(ops[i]!, i);
          assertOutlineInvariants(computeRows());
        }
      }),
      { numRuns: Number(process.env.FC_RUNS ?? 60) },
    );
  });

  it("indent followed by outdent is an exact inverse whenever indent changes filings", async () => {
    await fc.assert(
      fc.asyncProperty(specsArb(2, 8), fc.integer({ min: 0, max: 12 }), async (specs, pickIdx) => {
        seedSpecs(specs);
        const rows = computeRows();
        const rowCandidates = rows.filter(isRow);
        const target = rowCandidates[pickIdx % rowCandidates.length];
        if (!target) return;

        state.outline.selectedKey = target.key;
        const beforeFilings = filingsSnapshot();
        const beforeVisual = visualSnapshot(rows);

        await indent();
        const afterIndent = computeRows();
        assertOutlineInvariants(afterIndent);

        if (JSON.stringify(filingsSnapshot()) !== JSON.stringify(beforeFilings)) {
          await outdent();
          const afterOutdent = computeRows();
          assertOutlineInvariants(afterOutdent);
          expect(filingsSnapshot()).toEqual(beforeFilings);
          expect(visualSnapshot(afterOutdent)).toEqual(beforeVisual);
        }
      }),
      { numRuns: Number(process.env.FC_RUNS ?? 80) },
    );
  });

  it("draft-vs-saved parity: o -> Tab/Shift+Tab -> save matches o -> save -> normal Tab/Shift+Tab", async () => {
    await fc.assert(
      fc.asyncProperty(
        specsArb(1, 5),
        fc.integer({ min: 0, max: 8 }),
        fc.constantFrom(-1 as const, 1 as const),
        async (specs, pickIdx, dir) => {
          seedSpecs(specs);
          const rowsA = computeRows().filter(isRow);
          const pick = rowsA[pickIdx % rowsA.length];
          if (!pick) return;
          state.outline.selectedKey = pick.key;
          openNew(false);
          if (state.ui.editing) shiftNew(state.ui.editing, "Probe", dir);
          keepNew("Probe", false);
          const probeA = liveEntries().find((e) => e.text === "Probe")!;
          const filingsA = [...probeA.filings.keys()].sort();
          const depthA = computeRows().find((l) => isRow(l) && l.entry.id === probeA.id)?.visualDepth;

          seedSpecs(specs);
          state.outline.selectedKey = pick.key;
          openNew(false);
          keepNew("Probe", false);
          const probeB = liveEntries().find((e) => e.text === "Probe")!;
          if (dir > 0) await indent();
          else await outdent();
          const filingsB = [...probeB.filings.keys()].sort();
          const depthB = computeRows().find((l) => isRow(l) && l.entry.id === probeB.id)?.visualDepth;

          expect(filingsA).toEqual(filingsB);
          expect(depthA).toBe(depthB);
        },
      ),
      { numRuns: Number(process.env.FC_RUNS ?? 60) },
    );
  });
});
