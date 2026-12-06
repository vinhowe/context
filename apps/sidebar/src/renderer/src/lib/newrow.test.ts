import { beforeEach, describe, expect, it, vi } from "vitest";
import { localModel } from "$shared/model";
import type { Draft, Entry, Id, Model } from "$shared/model";
import { inThreadOrder } from "$shared/threadorder";
import { FOLDED_ON_ARRIVAL, GLANCE, glanceSaid, glanceTop } from "./glance";
import { groupOutline } from "./crossposts";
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
  const raw = state.current
    ? built
    : withHeadings(built, {
        folded: counts,
        kept: state.atGlance ? GLANCE : [],
        waiting: {},
        said: state.atGlance ? glanceSaid(state.model, state.today, state.today) : undefined,
      });
  cachedSig = sig;
  cachedRows = groupOutline(raw, { model: state.model, shut: state.shut, atGlance: state.atGlance });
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

  it("o on collapsed yesterday heading + commit text expands yesterday and files there", () => {
    expect(GLANCE.indexOf("yesterday")).toBe(GLANCE.indexOf("today") - 1);
    expect(state.folded).toContain("yesterday");
    state.selectedKey = "section:yesterday";
    openNew(false);
    expect(keepNew("Yesterday recap", false)).toBe(true);

    expect(state.folded).not.toContain("yesterday");
    const row = computeRows().find((l) => isRow(l) && l.entry.text === "Yesterday recap");
    expect(row?.section).toBe("yesterday");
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

  it("o + Tab into a shut row in Glance reopens it (clears shut) on commit", () => {
    apply(
      { type: "create", data: { entry: "daybuf", text: "Today" } },
      { type: "buffer", data: { thread: "daybuf", span: "day", of: state.today } },
      { type: "create", data: { entry: "task", text: "Parent task" } },
      { type: "file", data: { entry: "task", thread: "daybuf" } },
    );
    state.shut = ["today/task"];
    state.selectedKey = "today/task";

    openNew(false);
    shiftNew(state.editing!, "Subtask", 1);
    expect(keepNew("Subtask", false)).toBe(true);

    expect(state.shut).not.toContain("today/task");
    const sub = computeRows().find((l) => isRow(l) && l.entry.text === "Subtask");
    expect(sub?.key).toMatch(/^today\/task\//);
    expect(state.selectedKey).toBe(sub?.key);
  });
});

function seedCrossPostedToday(): void {
  apply(
    { type: "create", data: { entry: "daybuf", text: "Today" } },
    { type: "buffer", data: { thread: "daybuf", span: "day", of: state.today } },
    { type: "create", data: { entry: "ctx", text: "context app" } },
    { type: "open", data: { entry: "ctx" } },
    { type: "create", data: { entry: "note1", text: "First sidebar idea" } },
    { type: "file", data: { entry: "note1", thread: "daybuf" } },
    { type: "file", data: { entry: "note1", thread: "ctx" } },
  );
  state.selectedKey = "today/note1";
}

describe("cross-post inheritance (o / O / Shift+Enter) and Tab / Shift+Tab stepping", () => {
  beforeEach(resetGlance);

  it("o starts under preceding cross-post group, Tab nests as child, Shift+Tab steps back through group to plain", () => {
    seedCrossPostedToday();
    const editing = (): NewRow => state.editing!;

    // o on cross-posted row starts at that row's visual column (daybuf + ctx)
    openNew(false);
    expect(editing().into).toEqual({ thread: "daybuf" });
    expect(editing().depth).toBe(0);
    expect(editing().choices?.extra).toEqual(["ctx"]);

    // Tab: indent under note1 as child, clearing adopted ctx so it is not double-filed
    shiftNew(editing(), "Child detail", 1);
    expect(editing().into).toEqual({ thread: "note1" });
    expect(editing().depth).toBe(1);
    expect(editing().choices).toBeUndefined();

    // Shift+Tab #1: back out to note1's cross-post group
    shiftNew(editing(), "Second sidebar idea", -1);
    expect(editing().into).toEqual({ thread: "daybuf" });
    expect(editing().depth).toBe(0);
    expect(editing().choices?.extra).toEqual(["ctx"]);

    // Shift+Tab #2: back out to plain Today
    shiftNew(editing(), "Plain today note", -1);
    expect(editing().into).toEqual({ thread: "daybuf" });
    expect(editing().depth).toBe(0);
    expect(editing().choices).toBeUndefined();

    // Tab from plain Today steps back into note1's cross-post group
    shiftNew(editing(), "Back in context app", 1);
    expect(editing().choices?.extra).toEqual(["ctx"]);

    // Shift+Tab back to plain Today and save
    shiftNew(editing(), "Plain today note", -1);
    expect(keepNew("Plain today note", false)).toBe(true);
    const created = [...state.model.entries.values()].find((e) => e.text === "Plain today note")!;
    expect([...created.filings.keys()]).toEqual(["daybuf"]);
  });

  it("Shift+Enter carries cross-post parents into the next row, and Shift+Tab drops back to plain Today", () => {
    seedCrossPostedToday();

    openNew(false);
    expect(state.editing?.choices?.extra).toEqual(["ctx"]);
    expect(keepNew("Second idea", true)).toBe(true);

    const second = [...state.model.entries.values()].find((e) => e.text === "Second idea");
    expect(new Set(second?.filings.keys())).toEqual(new Set(["daybuf", "ctx"]));

    // Next row opened by Shift+Enter inherits context app
    expect(state.editing?.choices?.extra).toEqual(["ctx"]);
    expect(keepNew("Third idea", true)).toBe(true);

    const third = [...state.model.entries.values()].find((e) => e.text === "Third idea");
    expect(new Set(third?.filings.keys())).toEqual(new Set(["daybuf", "ctx"]));

    // Shift+Tab drops inherited parents for a plain Today entry
    shiftNew(state.editing!, "Pick up milk", -1);
    expect(state.editing?.choices).toBeUndefined();
    expect(keepNew("Pick up milk", false)).toBe(true);

    const milk = [...state.model.entries.values()].find((e) => e.text === "Pick up milk");
    expect([...(milk?.filings.keys() ?? [])]).toEqual(["daybuf"]);
  });

  it("Shift+Tab clearing extra preserves stance, pin, and today choices", () => {
    seedCrossPostedToday();

    openNew(false);
    state.editing!.choices = { extra: ["ctx"], stance: 4, pin: "1w", today: false };
    shiftNew(state.editing!, "Still felt", -1);
    expect(state.editing?.choices).toEqual({ extra: [], stance: 4, pin: "1w", today: false });
  });

  it("O on a cross-posted row starts in its cross-post group and Shift+Tab steps out to plain Today", () => {
    seedCrossPostedToday();
    apply(
      { type: "create", data: { entry: "note2", text: "Second sidebar idea" } },
      { type: "file", data: { entry: "note2", thread: "daybuf" } },
      { type: "file", data: { entry: "note2", thread: "ctx" } },
    );
    state.selectedKey = "today/note2";

    openNew(true);
    expect(state.editing?.choices?.extra).toEqual(["ctx"]);
    expect(keepNew("Inserted in group", false)).toBe(true);

    const inserted = [...state.model.entries.values()].find((e) => e.text === "Inserted in group");
    expect(new Set(inserted?.filings.keys())).toEqual(new Set(["daybuf", "ctx"]));

    // Shift+Tab on O drops back to plain Today
    openNew(true);
    shiftNew(state.editing!, "Plain above", -1);
    expect(state.editing?.choices).toBeUndefined();
    expect(keepNew("Plain above", false)).toBe(true);

    const plain = [...state.model.entries.values()].find((e) => e.text === "Plain above");
    expect([...(plain?.filings.keys() ?? [])]).toEqual(["daybuf"]);
  });

  it("keptRow stays at the written thread when cross-posting into an expanded sub-thread above", () => {
    apply(
      { type: "create", data: { entry: "root", text: "Groceries" } },
      { type: "open", data: { entry: "root" } },
      { type: "create", data: { entry: "sub", text: "Recipes" } },
      { type: "file", data: { entry: "sub", thread: "root" } },
      { type: "create", data: { entry: "item", text: "milk" } },
      { type: "file", data: { entry: "item", thread: "root" } },
    );
    state.current = state.model.get("root");
    state.atGlance = false;
    state.selectedKey = "root/item";

    openNew(false);
    state.editing!.choices = { extra: ["sub"], stance: null, pin: null, today: false };
    expect(keepNew("yeast", true)).toBe(true);

    const yeast = [...state.model.entries.values()].find((e) => e.text === "yeast")!;
    expect(state.selectedKey).toBe(`root/${yeast.id}`);
    expect(state.editing?.into).toEqual({ thread: "root" });
    expect(state.editing?.choices?.extra).toEqual(["sub"]);
  });

  it("empty Enter steps out from cross-post group to plain Today, then exits on second empty Enter", () => {
    seedCrossPostedToday();

    openNew(false);
    expect(state.editing?.choices?.extra).toEqual(["ctx"]);

    // First empty Enter steps out from cross-post group to plain Today (stays open)
    expect(keepNew("", true)).toBe(false);
    expect(state.editing).not.toBeNull();
    expect(state.editing?.choices).toBeUndefined();
    expect(state.editing?.into).toEqual({ thread: "daybuf" });

    // Second empty Enter at top level exits to outline normal mode
    expect(keepNew("", true)).toBe(false);
    expect(state.editing).toBeNull();
  });

  it("empty Enter on a nested child row steps out to parent cross-post group, then plain, then exits", () => {
    seedCrossPostedToday();

    openNew(false);
    shiftNew(state.editing!, "", 1); // nested under note1
    expect(state.editing?.into).toEqual({ thread: "note1" });
    expect(state.editing?.depth).toBe(1);

    // Empty Enter #1: out of note1 to note1's cross-post group
    expect(keepNew("", true)).toBe(false);
    expect(state.editing?.into).toEqual({ thread: "daybuf" });
    expect(state.editing?.depth).toBe(0);
    expect(state.editing?.choices?.extra).toEqual(["ctx"]);

    // Empty Enter #2: out of cross-post group to plain Today
    expect(keepNew("", true)).toBe(false);
    expect(state.editing?.choices).toBeUndefined();

    // Empty Enter #3: exits to normal mode
    expect(keepNew("", true)).toBe(false);
    expect(state.editing).toBeNull();
  });
});
