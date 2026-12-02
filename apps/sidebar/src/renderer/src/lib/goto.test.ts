import { beforeEach, describe, expect, it, vi } from "vitest";
import { localModel } from "$shared/livestore/local";
import type { Draft, Id, Model } from "$shared/model";
import { otherParentsOf } from "./crossposts";
import type { Row } from "./outline";
import type { Switch } from "./ui.svelte";

type Overlay = ({ kind: "switcher"; back: "root" | "composer" } & Switch) | null;

const state = vi.hoisted(() => ({
  model: null as unknown as Model,
  seq: 0,
  currentId: null as Id | null,
  selectedEntry: null as Id | null,
  selRow: undefined as Row | undefined,
  overlay: null as Overlay,
  flashed: [] as { text: string; tone?: string }[],
  focused: 0,
  used: [] as string[],
}));

vi.mock("svelte", () => ({
  tick: () => Promise.resolve(),
}));

vi.mock("./store.svelte", () => ({
  store: {
    get model() {
      return state.model;
    },
  },
}));

vi.mock("./view.svelte", () => ({
  view: {
    get current() {
      return state.currentId ? state.model.get(state.currentId) : undefined;
    },
    get threads() {
      return state.model.threads();
    },
    get inThread() {
      return state.currentId ? state.model.get(state.currentId) : undefined;
    },
    parents: [],
    stack: [],
    pins: false,
    over: null,
    looking: null,
  },
  switchTo(id: Id) {
    state.currentId = id;
    // Simulate Outline.svelte arriving at the tail of the new thread before selectEntry runs.
    const members = state.model.members(id);
    state.selectedEntry = members.at(-1)?.id ?? null;
  },
  leave() {
    state.currentId = null;
  },
  createAndGo: vi.fn(),
}));

vi.mock("./selection.svelte", () => ({
  outline: {
    get selRow() {
      return state.selRow;
    },
    rows: [],
    selectedKey: null,
    found: undefined,
  },
  selectEntry(id: Id) {
    state.selectedEntry = id;
  },
}));

vi.mock("./ui.svelte", () => ({
  ui: {
    get overlay() {
      return state.overlay;
    },
    set overlay(v: Overlay) {
      state.overlay = v;
    },
  },
  flash(text: string, tone?: string) {
    state.flashed.push({ text, tone });
  },
  focusRoot() {
    state.focused += 1;
  },
  closeOverlay() {
    state.overlay = null;
    state.focused += 1;
  },
}));

vi.mock("./usage", () => ({
  used(feature: string) {
    state.used.push(feature);
  },
}));

vi.mock("./copy", () => ({
  copyPlain: (id: string) => id,
  copyRef: (id: string, params?: Record<string, string | number>, variant?: string) => ({
    copy: id,
    ...(params ? { params } : {}),
    ...(variant ? { variant } : {}),
  }),
}));

vi.mock("./actions", () => ({
  newThread: vi.fn(),
  fileInto: vi.fn(),
}));

vi.mock("./changes", () => ({
  moveEntryTo: vi.fn(),
}));

vi.mock("./compose.svelte", () => ({
  addDest: vi.fn(),
  compose: { dests: [] },
}));

vi.mock("./parents", () => ({
  inAll: vi.fn(),
  inItemsFor: vi.fn(),
  threadsForIn: vi.fn(),
  toggleInAll: vi.fn(),
}));

import { goToOtherParent } from "./goto";
import { pickerFor } from "./pickers";

function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    const n = ++state.seq;
    const at = new Date(Date.UTC(2026, 10, 21, 10, 0, n)).toISOString();
    m.apply({ id: `EV${String(n).padStart(4, "0")}`, at, actor: "you", device: "test", ...d });
  }
}

const thread = (id: Id, title: string): Draft[] => [
  { type: "create", data: { entry: id, text: title } },
  { type: "title", data: { entry: id, title } },
  { type: "open", data: { entry: id } },
];
const note = (id: Id, text: string): Draft => ({ type: "create", data: { entry: id, text } });
const file = (entry: Id, parent: Id): Draft => ({ type: "file", data: { entry, thread: parent } });

function rowOf(m: Model, entryId: Id, context: Id | null): Row {
  const entry = m.get(entryId);
  if (!entry) throw new Error(`missing entry ${entryId}`);
  return {
    key: `${context ?? ""}/${entryId}`,
    entry,
    depth: 0,
    visualDepth: 0,
    context,
    thread: false,
    expanded: false,
    section: null,
  };
}

function reset(): Model {
  const m = localModel();
  state.model = m;
  state.seq = 0;
  state.currentId = null;
  state.selectedEntry = null;
  state.selRow = undefined;
  state.overlay = null;
  state.flashed = [];
  state.focused = 0;
  state.used = [];
  return m;
}

describe("otherParentsOf", () => {
  it("returns 0, 1, and 2+ live non-buffer parents excluding context", () => {
    const m = reset();
    apply(
      m,
      ...thread("tA", "Alpha"),
      ...thread("tB", "Beta"),
      ...thread("tC", "Gamma"),
      ...thread("tDel", "Deleted"),
      { type: "delete", data: { entry: "tDel" } },
      { type: "create", data: { entry: "dayBuf", text: "" } },
      { type: "buffer", data: { thread: "dayBuf", span: "day", of: "2026-11-21" } },
      note("e0", "only in alpha and today"),
      file("e0", "tA"),
      file("e0", "dayBuf"),
      file("e0", "tDel"),
      note("e1", "in alpha and beta"),
      file("e1", "tA"),
      file("e1", "tB"),
      note("e2", "in three threads"),
      file("e2", "tA"),
      file("e2", "tB"),
      file("e2", "tC"),
    );

    const ids = (entryId: Id, ctx: Id | null): Id[] => otherParentsOf(m, m.get(entryId)!, ctx).map((e) => e.id);

    expect(ids("e0", "tA")).toEqual([]);
    expect(ids("e0", "dayBuf")).toEqual(["tA"]);
    expect(ids("e1", "tA")).toEqual(["tB"]);
    expect(ids("e1", "tB")).toEqual(["tA"]);
    expect(ids("e2", "tA")).toEqual(["tB", "tC"]);
    expect(ids("e2", null)).toEqual(["tA", "tB", "tC"]);
  });
});

describe("gf (goToOtherParent)", () => {
  beforeEach(() => {
    reset();
  });

  it("flashes plain-word notice when entry has 0 other parents (ignoring day buffers)", async () => {
    const m = state.model;
    apply(
      m,
      ...thread("tA", "Alpha"),
      { type: "create", data: { entry: "dayBuf", text: "" } },
      { type: "buffer", data: { thread: "dayBuf", span: "day", of: "2026-11-21" } },
      note("e1", "just alpha"),
      file("e1", "tA"),
      file("e1", "dayBuf"),
    );
    state.currentId = "tA";
    state.selRow = rowOf(m, "e1", "tA");

    await goToOtherParent();

    expect(state.currentId).toBe("tA");
    expect(state.overlay).toBeNull();
    expect(state.flashed).toEqual([{ text: "Not cross-posted anywhere else", tone: undefined }]);
  });

  it("jumps directly to the single other parent with that entry selected, and gf bounces back", async () => {
    const m = state.model;
    apply(
      m,
      ...thread("tA", "Alpha"),
      ...thread("tB", "Beta"),
      note("shared", "shared note"),
      file("shared", "tA"),
      file("shared", "tB"),
      // Later entries in both threads ensure selection isn't merely landing at the tail.
      note("aTail", "alpha tail"),
      file("aTail", "tA"),
      note("bTail", "beta tail"),
      file("bTail", "tB"),
    );
    state.currentId = "tA";
    state.selRow = rowOf(m, "shared", "tA");

    await goToOtherParent();
    expect(state.currentId).toBe("tB");
    expect(state.selectedEntry).toBe("shared");
    expect(state.overlay).toBeNull();

    // Pressing gf again from tB with `shared` selected bounces right back to tA.
    state.selRow = rowOf(m, "shared", "tB");
    await goToOtherParent();
    expect(state.currentId).toBe("tA");
    expect(state.selectedEntry).toBe("shared");
  });

  it("opens Switcher scoped to 2+ other parents and selects the entry in the chosen parent", async () => {
    const m = state.model;
    apply(
      m,
      ...thread("tA", "Alpha"),
      ...thread("tB", "Beta"),
      ...thread("tC", "Gamma"),
      ...thread("tOther", "Unrelated"),
      note("multi", "in three"),
      file("multi", "tA"),
      file("multi", "tB"),
      file("multi", "tC"),
      note("cTail", "gamma tail"),
      file("cTail", "tC"),
    );
    state.currentId = "tA";
    state.selRow = rowOf(m, "multi", "tA");

    await goToOtherParent();

    expect(state.currentId).toBe("tA");
    expect(state.overlay).toEqual({
      kind: "switcher",
      purpose: "parent",
      entry: "multi",
      parents: ["tB", "tC"],
      back: "root",
    });

    const sw = state.overlay;
    if (!sw) throw new Error("expected switcher overlay");
    const picker = pickerFor(sw);
    expect(picker.items.map((t) => t.id).sort()).toEqual(["tB", "tC"]);

    await picker.choose("tC");
    expect(state.currentId).toBe("tC");
    expect(state.selectedEntry).toBe("multi");
    expect(state.overlay).toBeNull();
    expect(state.used).toContain("finder.parent.pick");
  });

  it("from a day buffer, jumps straight to the entry's non-buffer parent with it selected", async () => {
    const m = state.model;
    apply(
      m,
      ...thread("tA", "Alpha"),
      { type: "create", data: { entry: "dayBuf", text: "" } },
      { type: "buffer", data: { thread: "dayBuf", span: "day", of: "2026-11-21" } },
      note("e1", "planned task"),
      file("e1", "tA"),
      file("e1", "dayBuf"),
      note("aTail", "alpha tail"),
      file("aTail", "tA"),
    );
    state.currentId = "dayBuf";
    state.selRow = rowOf(m, "e1", "dayBuf");

    await goToOtherParent();

    expect(state.currentId).toBe("tA");
    expect(state.selectedEntry).toBe("e1");
  });
});
