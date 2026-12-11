import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDraft as note, fileDraft as file } from "$tests/test-helpers";
import { makeRow } from "$tests/test-outliner-harness";
import type { Draft, Id, Model } from "$shared/model";
import { otherParentsOf } from "./crossposts";
import type { Row } from "./outline";

const h = await vi.hoisted(async () =>
  (await import("$tests/test-outliner-harness")).createOutlinerHarness({
    today: "2026-11-21",
    at: "2026-11-21T10:00:00.000Z",
  }),
);
const { state } = h;

vi.mock("svelte", () => ({ tick: () => Promise.resolve() }));
vi.mock("./store.svelte", () => h.mocks.store);
vi.mock("./view.svelte", () => h.mocks.view);
vi.mock("./sections.svelte", () => h.mocks.sections);
vi.mock("./selection.svelte", () => h.mocks.selection);
vi.mock("./ui.svelte", () => h.mocks.ui);
vi.mock("./usage", () => h.mocks.usage);
vi.mock("./copy", () => h.mocks.copy);
vi.mock("./actions", () => ({ newThread: vi.fn(), fileInto: vi.fn() }));
vi.mock("./changes", () => ({ moveEntryTo: vi.fn() }));
vi.mock("./compose.svelte", () => ({ addDest: vi.fn(), compose: { dests: [] } }));
vi.mock("./parents", () => ({
  inAll: vi.fn(),
  inItemsFor: vi.fn(),
  threadsForIn: vi.fn(),
  toggleInAll: vi.fn(),
}));

import { goToOtherParent, goToRef, linkedTargetsOf } from "./goto";
import { pickerFor } from "./pickers";

function apply(m: Model, ...drafts: Draft[]): void {
  for (const d of drafts) {
    const n = ++state.seq;
    const at = new Date(Date.UTC(2026, 10, 21, 10, 0, n)).toISOString();
    m.apply({ id: `EV${String(n).padStart(4, "0")}`, at, actor: "you", device: "test", ...d });
  }
}

const thread = (id: Id, title: string): Draft[] => [
  note(id, title),
  { type: "title", data: { entry: id, title } },
  { type: "open", data: { entry: id } },
];

const rowOf = (m: Model, entryId: Id, context: Id | null, section: Row["section"] = null): Row =>
  makeRow(m, entryId, context, { key: `${context ?? ""}/${entryId}`, section });

function reset(): Model {
  h.reset();
  return state.model;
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
    expect(state.flashed).toEqual([{ text: "Not filed or linked anywhere else", tone: undefined }]);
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
    expect(state.linksFolded).toBe(true);
  });

  it("jumps via #tag link into target's Linked from (unfolded) and bounces back to day origin", async () => {
    const m = state.model;
    apply(
      m,
      ...thread("tRes", "Research"),
      { type: "create", data: { entry: "dayBuf", text: "" } },
      { type: "buffer", data: { thread: "dayBuf", span: "day", of: "2026-11-21" } },
      note("e1", "read paper [[tRes]]"),
      file("e1", "dayBuf"),
    );
    state.currentId = "dayBuf";
    state.selRow = rowOf(m, "e1", "dayBuf");

    await goToOtherParent();
    expect(state.currentId).toBe("tRes");
    expect(state.selectedEntry).toBe("e1");
    expect(state.linksFolded).toBe(false);

    // Pressing gf again on the backlink in Linked from bounces back to the day buffer.
    state.selRow = rowOf(m, "e1", null, "links");
    await goToOtherParent();
    expect(state.currentId).toBe("dayBuf");
    expect(state.selectedEntry).toBe("e1");
    expect(state.linksFolded).toBe(true);
  });

  it("combines filed parents and #tag links into Switcher without duplicates", async () => {
    const m = state.model;
    apply(
      m,
      ...thread("tA", "Alpha"),
      ...thread("tB", "Beta"),
      ...thread("tRes", "Research"),
      note("e1", "note [[tB]] [[tRes]]"),
      file("e1", "tA"),
      file("e1", "tB"),
    );
    state.currentId = "tA";
    state.selRow = rowOf(m, "e1", "tA");

    await goToOtherParent();
    expect(state.overlay).toEqual({
      kind: "switcher",
      purpose: "parent",
      entry: "e1",
      parents: ["tB", "tRes"],
      back: "root",
    });

    if (!state.overlay) throw new Error("expected switcher overlay");
    const picker = pickerFor(state.overlay);
    await picker.choose("tRes");
    expect(state.currentId).toBe("tRes");
    expect(state.selectedEntry).toBe("e1");
    expect(state.linksFolded).toBe(false);
  });
});

describe("gr (goToRef)", () => {
  beforeEach(() => {
    reset();
  });

  it("deduplicates live refs and skips deleted, self, and excluded ids", () => {
    const m = state.model;
    apply(
      m,
      ...thread("tRes", "Research"),
      ...thread("tDel", "Deleted"),
      { type: "delete", data: { entry: "tDel" } },
      note("leaf", "plain leaf"),
      note("e1", "[[tRes]] [[tDel]] [[e1]] [[leaf]] [[tRes]] [[missing]]"),
    );
    const ids = linkedTargetsOf(m, m.get("e1")!, "tRes").map((e) => e.id);
    expect(ids).toEqual(["leaf"]);
  });

  it("flashes when a row has no links or only links the current thread", async () => {
    const m = state.model;
    apply(m, ...thread("tRes", "Research"), note("e0", "plain"), note("e1", "only [[tRes]]"));
    state.currentId = "tRes";
    state.selRow = rowOf(m, "e0", "tRes");
    await goToRef();
    expect(state.flashed).toEqual([{ text: "No links on this row", tone: undefined }]);

    state.flashed = [];
    state.selRow = rowOf(m, "e1", null, "links");
    await goToRef();
    expect(state.flashed).toEqual([{ text: "No other links on this row", tone: undefined }]);
  });

  it("jumps directly to a single #tag ref with Linked from unfolded and source selected", async () => {
    const m = state.model;
    apply(m, ...thread("tA", "Alpha"), ...thread("tRes", "Research"), note("e1", "idea [[tRes]]"), file("e1", "tA"));
    state.currentId = "tA";
    state.selRow = rowOf(m, "e1", "tA");
    state.shut = ["section:links/@group:tA", "tOther/@group:tB"];

    await goToRef();
    expect(state.currentId).toBe("tRes");
    expect(state.selectedEntry).toBe("e1");
    expect(state.linksFolded).toBe(false);
    expect(state.shut).toEqual(["tOther/@group:tB"]);
  });

  it("opens Switcher for 2+ refs including non-thread entries and lands with Linked from open", async () => {
    const m = state.model;
    apply(
      m,
      ...thread("tA", "Alpha"),
      ...thread("tRes", "Research"),
      note("leaf", "non-thread target"),
      note("e1", "see [[tRes]] and [[leaf]]"),
      file("e1", "tA"),
    );
    state.currentId = "tA";
    state.selRow = rowOf(m, "e1", "tA");

    await goToRef();
    expect(state.overlay).toEqual({
      kind: "switcher",
      purpose: "parent",
      entry: "e1",
      parents: ["tRes", "leaf"],
      back: "root",
    });

    if (!state.overlay) throw new Error("expected switcher overlay");
    const picker = pickerFor(state.overlay);
    expect(picker.items.map((t) => t.id)).toEqual(["tRes", "leaf"]);

    await picker.choose("leaf");
    expect(state.currentId).toBe("leaf");
    expect(state.selectedEntry).toBe("e1");
    expect(state.linksFolded).toBe(false);
  });
});
