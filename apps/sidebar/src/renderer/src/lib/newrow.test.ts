import { beforeEach, describe, expect, it, vi } from "vitest";
import { localModel } from "$shared/livestore/local";
import type { Draft, Entry, Id, Model } from "$shared/model";
import { inThreadOrder } from "$shared/threadorder";
import { FOLDED_ON_ARRIVAL, GLANCE, glanceSaid, glanceTop } from "./glance";
import { withHeadings } from "./headings";
import { buildRows, isRow, type Line, type Section, type TopSection } from "./outline";
import type { NewRow } from "./ui.svelte";

const state = vi.hoisted(() => ({
  today: "2026-11-21",
  at: "2026-11-21T15:00:00.000Z",
  model: null as unknown as Model,
  seq: 0,
  folded: [] as Section[],
  expanded: [] as string[],
  shut: [] as string[],
  selectedKey: null as string | null,
  current: undefined as Entry | undefined,
  atGlance: true,
  editing: null as NewRow | null,
}));

let cachedSig = "";
let cachedRows: Line[] = [];

function computeRows(): Line[] {
  const sig = `${state.seq}|${state.folded.join()}|${state.expanded.join()}|${state.shut.join()}|${state.current?.id ?? ""}|${String(state.atGlance)}`;
  if (sig === cachedSig) return cachedRows;
  const top: TopSection[] = state.current ? [] : glanceTop(state.model, state.today);
  const counts: Partial<Record<Section, number>> = {};
  const sections = top.map((s) => {
    if (!state.folded.includes(s.section)) return s;
    counts[s.section] = s.entries.length;
    return { ...s, entries: [] };
  });
  const built = buildRows(state.model, state.current, sections, { expanded: state.expanded, shut: state.shut });
  cachedSig = sig;
  cachedRows = state.current
    ? built
    : withHeadings(built, {
        folded: counts,
        kept: state.atGlance ? GLANCE : [],
        waiting: {},
        said: state.atGlance ? glanceSaid(state.model, state.today, state.today) : undefined,
      });
  return cachedRows;
}

const selLineOf = (): Line | undefined => {
  const rows = computeRows();
  return rows.find((r) => r.key === state.selectedKey) ?? rows.at(-1);
};

vi.mock("./store.svelte", () => ({
  store: {
    get model() {
      return state.model;
    },
    append: (drafts: Draft[]) =>
      drafts.map((d) => {
        const id = `EV${String(++state.seq)}`;
        state.model.apply({ id, at: state.at, actor: "you", device: "test", ...d });
        return id;
      }),
  },
}));

vi.mock("./sections.svelte", () => ({
  folds: {
    get folded() {
      return state.folded;
    },
    has: (s: Section | null) => s !== null && state.folded.includes(s),
    set(s: Section, fold: boolean) {
      state.folded = fold ? [...new Set([...state.folded, s])] : state.folded.filter((x) => x !== s);
    },
  },
}));

vi.mock("./view.svelte", () => ({
  view: {
    get current() {
      return state.current;
    },
    get id() {
      return state.current?.id ?? null;
    },
    get atGlance() {
      return state.atGlance;
    },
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
  outline: {
    get view() {
      return { current: state.current };
    },
    found: undefined,
    get rows() {
      return computeRows();
    },
    get expanded() {
      return state.expanded;
    },
    set expanded(v: string[]) {
      state.expanded = v;
    },
    get shut() {
      return state.shut;
    },
    set shut(v: string[]) {
      state.shut = v;
    },
    get selectedKey() {
      return state.selectedKey;
    },
    set selectedKey(v: string | null) {
      state.selectedKey = v;
    },
    get selLine() {
      return selLineOf();
    },
    get selIndex() {
      return computeRows().findIndex((r) => r.key === selLineOf()?.key);
    },
  },
  move: vi.fn(),
}));

vi.mock("./ui.svelte", () => ({
  ui: {
    get editing() {
      return state.editing;
    },
    set editing(v: NewRow | null) {
      state.editing = v;
    },
  },
  flash: vi.fn(),
  focusComposer: vi.fn(),
  focusRoot: vi.fn(),
}));

vi.mock("./edit", () => ({ editableFrom: vi.fn(), editInto: vi.fn(), handoff: vi.fn() }));

import { keepNew, openNew, shiftNew } from "./newrow";

const apply = (...drafts: Draft[]): void => {
  for (const d of drafts)
    state.model.apply({ id: `S${String(++state.seq)}`, at: state.at, actor: "you", device: "test", ...d });
};

function resetGlance(): void {
  cachedSig = "";
  state.model = localModel();
  state.seq = 0;
  state.folded = [...FOLDED_ON_ARRIVAL];
  state.expanded = [];
  state.shut = [];
  state.current = undefined;
  state.atGlance = true;
  state.editing = null;
  state.selectedKey = "section:next";
}

function seedCollapsedSubthread(): void {
  apply(
    { type: "create", data: { entry: "root", text: "root" } },
    { type: "open", data: { entry: "root" } },
    { type: "create", data: { entry: "sub", text: "Parent thread" } },
    { type: "file", data: { entry: "sub", thread: "root" } },
    { type: "create", data: { entry: "old", text: "Existing child" } },
    { type: "file", data: { entry: "old", thread: "sub" } },
  );
  state.current = state.model.get("root");
  state.atGlance = false;
  state.shut = ["root/sub"];
  state.selectedKey = "root/sub";
}

describe("o / O inside collapsed containers", () => {
  beforeEach(resetGlance);

  it("o on collapsed day heading + commit text expands parent and selects new entry", () => {
    expect(state.folded).toContain("next");
    openNew(false);
    expect(keepNew("Write inside collapsed day", false)).toBe(true);

    expect(state.folded).not.toContain("next");
    const row = computeRows().find((l) => isRow(l) && l.entry.text === "Write inside collapsed day");
    expect(row?.section).toBe("next");
    expect(state.selectedKey).toBe(row?.key);
  });

  it("O on collapsed month heading + commit text expands parent and selects new entry", () => {
    state.selectedKey = "section:month";
    openNew(true);
    expect(keepNew("Monthly goal", false)).toBe(true);

    expect(state.folded).not.toContain("month");
    const row = computeRows().find((l) => isRow(l) && l.entry.text === "Monthly goal");
    expect(row?.section).toBe("month");
    expect(state.selectedKey).toBe(row?.key);
  });

  it("o on collapsed day heading + empty Esc remains collapsed and keeps heading selected", () => {
    openNew(false);
    expect(keepNew("   ", false)).toBe(false);

    expect(state.folded).toContain("next");
    expect(state.selectedKey).toBe("section:next");
    expect(computeRows().filter(isRow)).toHaveLength(0);
  });

  it("Shift+Enter on collapsed day heading expands parent and opens next sibling after new entry", () => {
    openNew(false);
    expect(keepNew("First tomorrow item", true)).toBe(true);

    expect(state.folded).not.toContain("next");
    const first = computeRows().find((l) => isRow(l) && l.entry.text === "First tomorrow item");
    expect(state.selectedKey).toBe(first?.key);
    expect(state.editing?.at).toBe(first?.key);

    expect(keepNew("", false)).toBe(false);
    expect(state.folded).not.toContain("next");
    expect(state.selectedKey).toBe(first?.key);
  });

  it("o + Tab into collapsed thread row expands it on commit and selects new child", () => {
    seedCollapsedSubthread();
    openNew(false);
    shiftNew(state.editing!, "New child", 1);
    expect(keepNew("New child", false)).toBe(true);

    expect(state.shut).not.toContain("root/sub");
    const child = computeRows().find((l) => isRow(l) && l.entry.text === "New child");
    expect(child?.key).toMatch(/^root\/sub\//);
    expect(state.selectedKey).toBe(child?.key);
  });

  it("o + Tab into collapsed thread row + empty Esc keeps it collapsed", () => {
    seedCollapsedSubthread();
    openNew(false);
    shiftNew(state.editing!, "", 1);
    expect(keepNew("", false)).toBe(false);

    expect(state.shut).toContain("root/sub");
    expect(state.selectedKey).toBe("root/sub");
  });

  it("o + Tab then Shift+Tab out keeps collapsed thread row collapsed on commit", () => {
    seedCollapsedSubthread();
    openNew(false);
    shiftNew(state.editing!, "Sibling after", 1);
    shiftNew(state.editing!, "Sibling after", -1);
    expect(keepNew("Sibling after", false)).toBe(true);

    expect(state.shut).toContain("root/sub");
    const sib = computeRows().find((l) => isRow(l) && l.entry.text === "Sibling after");
    expect(sib?.key).toMatch(/^root\/(?!sub\/)/);
    expect(state.selectedKey).toBe(sib?.key);
  });

  it("o + Tab into a collapsed row in Glance adds it to expanded on commit", () => {
    apply(
      { type: "create", data: { entry: "daybuf", text: "Today" } },
      { type: "buffer", data: { thread: "daybuf", span: "day", of: state.today } },
      { type: "create", data: { entry: "task", text: "Parent task" } },
      { type: "file", data: { entry: "task", thread: "daybuf" } },
    );
    state.selectedKey = "today/task";

    openNew(false);
    shiftNew(state.editing!, "Subtask", 1);
    expect(keepNew("Subtask", false)).toBe(true);

    expect(state.expanded).toContain("today/task");
    const sub = computeRows().find((l) => isRow(l) && l.entry.text === "Subtask");
    expect(sub?.key).toMatch(/^today\/task\//);
    expect(state.selectedKey).toBe(sub?.key);
  });
});
