import { vi } from "vitest";
import { localModel, type Draft, type Entry, type Id, type Model } from "$shared/model";
import { inThreadOrder } from "$shared/threadorder";
import { groupOutline } from "$lib/crossposts";
import { FOLDED_ON_ARRIVAL, GLANCE, glanceSaid, glanceTop } from "$lib/glance";
import { withHeadings } from "$lib/headings";
import { buildRows, isRow, type Line, type Row, type Section, type Seen, type TopSection } from "$lib/outline";
import { computeOutlineSelection } from "$lib/range";
import type { NewRow, Switch } from "$lib/ui.svelte";

export type TestOverlay = ({ kind: "switcher"; back: "root" | "composer" } & Switch) | null;

export interface OutlinerHarnessOptions {
  readonly today?: string;
  readonly at?: string;
  readonly atGlance?: boolean;
  readonly stepSeconds?: boolean;
  readonly vimMode?: string;
}

/** Entries written at explicit ISO timestamps (for outline / break tests). */
export function modelAt(written: readonly [Id, string][]): Model {
  const m = localModel();
  written.forEach(([entry, at], i) =>
    m.apply({ id: `E${String(i)}`, at, actor: "you", device: "test", type: "create", data: { entry, text: entry } }),
  );
  return m;
}

/** Build a model + `Seen` adapter from `[entryId, parentThreadIds[]]` pairs. */
export function makeEntryModel(entries: readonly [Id, readonly Id[]][]): { model: Model; seen: Seen } {
  const model = localModel();
  let seq = 0;
  const put = (hour: number, draft: Draft) =>
    model.apply({
      id: `E${seq++}`,
      at: `2026-11-29T${String(hour)}:${String(seq).padStart(2, "0")}:00.000Z`,
      actor: "you",
      device: "test",
      ...draft,
    });
  for (const [entry] of entries) put(12, { type: "create", data: { entry, text: entry } });
  for (const [entry, parents] of entries)
    for (const thread of parents) put(13, { type: "file", data: { entry, thread } });
  return {
    model,
    seen: { members: (t) => model.members(t), inOrder: (t, items) => inThreadOrder(model, t, items) },
  };
}

/** Build a synthetic `Row` from a model (or standalone entry id) for outline/range/crosspost tests. */
export function makeRow(
  modelOrId: Model | Id,
  entryIdOrKey: Id,
  contextOrDepth: Id | null | number = null,
  extra: Partial<
    Pick<Row, "key" | "depth" | "visualDepth" | "section" | "thread" | "expanded" | "context" | "groupKey">
  > = {},
): Row {
  let entry: Entry | undefined;
  let key: string;
  let context: Id | null;
  let depth: number;
  if (typeof modelOrId === "string") {
    const m = localModel();
    m.apply({
      id: `e_${modelOrId}`,
      at: "2026-12-05T12:00:00.000Z",
      actor: "you",
      device: "t",
      type: "create",
      data: { entry: modelOrId, text: modelOrId },
    });
    entry = m.get(modelOrId);
    key = entryIdOrKey;
    depth = typeof contextOrDepth === "number" ? contextOrDepth : (extra.depth ?? 0);
    context = extra.context ?? "root";
  } else {
    entry = modelOrId.get(entryIdOrKey);
    context = typeof contextOrDepth === "number" ? null : contextOrDepth;
    key = extra.key ?? `${context ?? "today"}/${entryIdOrKey}`;
    depth = extra.depth ?? 0;
  }
  if (!entry) throw new Error(`missing entry ${typeof modelOrId === "string" ? modelOrId : entryIdOrKey}`);
  return {
    key,
    entry,
    depth,
    visualDepth: extra.visualDepth ?? depth,
    context,
    thread: extra.thread ?? false,
    expanded: extra.expanded ?? false,
    section: extra.section ?? null,
    ...(extra.groupKey ? { groupKey: extra.groupKey } : {}),
  };
}

/** Composable test harness for renderer outliner tests (`outliner.properties`, `visual.properties`, `goto`, `newrow`). */
export function createOutlinerHarness(opts: OutlinerHarnessOptions = {}) {
  const today = opts.today ?? "2026-12-01";
  const at = opts.at ?? `${today}T15:00:00.000Z`;
  const stepSeconds = opts.stepSeconds ?? true;

  const outlineState = {
    expanded: [] as string[],
    shut: [] as string[],
    selectedKey: null as string | null,
    anchor: null as string | null,
    toggledKeys: [] as readonly string[],
    moving: null as { from: string; to: string; near: string } | null,
    logged: true,
    found: undefined,
    peeked: [] as string[],
    setPeek(key: string, open: boolean) {
      outlineState.peeked = open
        ? outlineState.peeked.includes(key)
          ? outlineState.peeked
          : [...outlineState.peeked, key]
        : outlineState.peeked.filter((k) => k !== key);
    },
    clearPeeks() {
      outlineState.peeked = [];
    },
  };
  const uiState = { editing: null as NewRow | null, vimMode: opts.vimMode ?? "insert" };

  const state = {
    today,
    at,
    model: localModel(),
    seq: 0,
    performs: 0,
    copied: "",
    current: undefined as Entry | undefined,
    currentId: null as Id | null,
    atGlance: opts.atGlance ?? false,
    folded: [] as Section[],
    linksFolded: true,
    selectedEntry: null as Id | null,
    selRow: undefined as Row | undefined,
    overlay: null as TestOverlay,
    flashed: [] as { text: string; tone?: string }[],
    focused: 0,
    used: [] as string[],
    outline: outlineState,
    ui: uiState,
    get expanded() {
      return outlineState.expanded;
    },
    set expanded(v: string[]) {
      outlineState.expanded = v;
    },
    get shut() {
      return outlineState.shut;
    },
    set shut(v: string[]) {
      outlineState.shut = v;
    },
    get selectedKey() {
      return outlineState.selectedKey;
    },
    set selectedKey(v: string | null) {
      outlineState.selectedKey = v;
    },
    get editing() {
      return uiState.editing;
    },
    set editing(v: NewRow | null) {
      uiState.editing = v;
    },
  };

  let cachedModel: Model | null = null;
  let cachedSig = "";
  let cachedRows: Line[] = [];

  const resolveCurrent = (): Entry | undefined =>
    state.current ?? (state.currentId ? state.model.get(state.currentId) : undefined);

  function computeRows(): Line[] {
    const current = resolveCurrent();
    const sig = `${state.seq}|${state.folded.join()}|${outlineState.expanded.join()}|${outlineState.shut.join()}|${current?.id ?? ""}|${String(state.atGlance)}`;
    if (state.model === cachedModel && sig === cachedSig) return cachedRows;

    const top: TopSection[] = current || !state.atGlance ? [] : glanceTop(state.model, state.today);
    const counts: Partial<Record<Section, number>> = {};
    const sections = top.map((s) =>
      state.folded.includes(s.section) ? ((counts[s.section] = s.entries.length), { ...s, entries: [] }) : s,
    );
    const source = state.atGlance
      ? state.model
      : {
          members: (thread: Id) => state.model.members(thread),
          inOrder: (thread: Id, entries: readonly Entry[]) => inThreadOrder(state.model, thread, entries),
        };
    const built = buildRows(source, current, sections, { expanded: outlineState.expanded, shut: outlineState.shut });
    const raw =
      current || !state.atGlance
        ? built
        : withHeadings(built, {
            folded: counts,
            kept: GLANCE,
            waiting: {},
            said: glanceSaid(state.model, state.today, state.today, state.model.privacy.scope(state.model)),
          });
    cachedModel = state.model;
    cachedSig = sig;
    cachedRows = groupOutline(raw, { model: state.model, shut: outlineState.shut, atGlance: state.atGlance });
    return cachedRows;
  }

  function selIndexOf(rows: readonly Line[]): number {
    if (!rows.length) return -1;
    const i = outlineState.selectedKey ? rows.findIndex((r) => r.key === outlineState.selectedKey) : -1;
    return i >= 0 ? i : rows.length - 1;
  }

  function applyDrafts(drafts: readonly Draft[], prefix = "EV"): Id[] {
    return drafts.map((d) => {
      const seq = ++state.seq;
      const evAt = stepSeconds ? new Date(Date.parse(state.at) + seq * 1000).toISOString() : state.at;
      const id = `${prefix}${String(seq)}`;
      state.model.apply({ id, at: evAt, actor: "you", device: "test", ...d });
      return id;
    });
  }

  function reset(overrides?: {
    readonly atGlance?: boolean;
    readonly folded?: Section[];
    readonly selectedKey?: string | null;
  }): void {
    cachedSig = "";
    state.model = localModel();
    state.seq = 0;
    state.performs = 0;
    state.copied = "";
    state.current = undefined;
    state.currentId = null;
    state.atGlance = overrides?.atGlance ?? opts.atGlance ?? false;
    state.folded = overrides?.folded ? [...overrides.folded] : state.atGlance ? [...FOLDED_ON_ARRIVAL] : [];
    state.linksFolded = true;
    state.selectedEntry = null;
    state.selRow = undefined;
    state.overlay = null;
    state.flashed = [];
    state.focused = 0;
    state.used = [];
    outlineState.expanded = [];
    outlineState.shut = [];
    outlineState.selectedKey = overrides?.selectedKey ?? null;
    outlineState.anchor = null;
    outlineState.toggledKeys = [];
    outlineState.moving = null;
    uiState.editing = null;
    uiState.vimMode = opts.vimMode ?? "insert";
  }

  const selLine = () => computeRows()[selIndexOf(computeRows())];
  const visualOf = () => {
    const rows = computeRows();
    return computeOutlineSelection(rows, selIndexOf(rows), {
      anchor: outlineState.anchor,
      toggledKeys: outlineState.toggledKeys,
    });
  };

  const outlineMock = Object.defineProperties(outlineState, {
    view: { get: () => ({ current: resolveCurrent() }) },
    rows: { get: computeRows },
    allRows: { get: computeRows },
    selIndex: { get: () => selIndexOf(computeRows()) },
    selLine: { get: selLine },
    selRow: {
      get: () => {
        if (state.selRow !== undefined) return state.selRow;
        const l = selLine();
        return isRow(l) ? l : undefined;
      },
    },
    visual: { get: visualOf },
    range: { get: () => visualOf().keys },
    inVisual: { get: () => visualOf().roots.length > 0 },
    selectedRoots: {
      get: () => {
        const vis = visualOf();
        if (vis.roots.length) return vis.roots;
        const l = selLine();
        return isRow(l) ? [l] : [];
      },
    },
    selected: {
      get: () => {
        const l = selLine();
        return isRow(l) ? l.entry : undefined;
      },
    },
  });

  const mocks = {
    store: {
      store: {
        get model() {
          return state.model;
        },
        append: (drafts: readonly Draft[]) => applyDrafts(drafts),
      },
    },
    sections: {
      folds: {
        get folded() {
          return state.folded;
        },
        has: (s: Section | null) => s !== null && state.folded.includes(s),
        set(s: Section, fold: boolean) {
          if (s === "links") state.linksFolded = fold;
          state.folded = fold ? [...new Set([...state.folded, s])] : state.folded.filter((x) => x !== s);
        },
      },
    },
    view: {
      view: {
        get current() {
          return resolveCurrent();
        },
        get id() {
          return resolveCurrent()?.id ?? null;
        },
        get inThread() {
          return resolveCurrent();
        },
        get threads() {
          return state.model.threads();
        },
        get atGlance() {
          return state.atGlance;
        },
        parents: [],
        stack: [],
        pins: false,
        over: null,
        looking: null,
        span: "day" as const,
        date: state.today,
        today: state.today,
        seen: {
          members: (thread: Id) => state.model.members(thread),
          inOrder: (thread: Id, entries: readonly Entry[]) => inThreadOrder(state.model, thread, entries),
        },
      },
      switchTo(id: Id) {
        state.currentId = id;
        state.current = undefined;
        state.linksFolded = true;
        state.selectedEntry = state.model.members(id).at(-1)?.id ?? null;
      },
      leave() {
        state.currentId = null;
        state.current = undefined;
      },
      createAndGo: vi.fn(),
    },
    selection: {
      outline: outlineMock,
      move(delta: number) {
        const rows = computeRows();
        const next = rows[Math.max(0, Math.min(rows.length - 1, selIndexOf(rows) + delta))];
        if (next) outlineState.selectedKey = next.key;
      },
      selectEntry(id: Id) {
        state.selectedEntry = id;
      },
      keepSelected: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
      selectNeighbor: () => {},
    },
    history: {
      perform: (_label: string, drafts: Draft[]) => {
        state.performs += 1;
        applyDrafts(drafts);
        return Promise.resolve();
      },
      undo: () => Promise.resolve(null),
      redo: () => Promise.resolve(null),
    },
    ui: {
      ui: Object.defineProperties(uiState, {
        overlay: {
          get: () => state.overlay,
          set: (v: TestOverlay) => {
            state.overlay = v;
          },
        },
      }),
      flash(text: string, tone?: string) {
        state.flashed.push({ text, tone });
      },
      focusComposer: vi.fn(),
      focusRoot() {
        state.focused += 1;
      },
      closeOverlay() {
        state.overlay = null;
        state.focused += 1;
      },
    },
    edit: { editableFrom: vi.fn(), editInto: vi.fn(), handoff: vi.fn(), saveEdit: async () => {} },
    usage: {
      used(feature: string) {
        state.used.push(feature);
      },
    },
    copy: {
      copyPlain: (id: string) => id,
      copyRef: (id: string, params?: Record<string, string | number>, variant?: string) => ({
        copy: id,
        ...(params ? { params } : {}),
        ...(variant ? { variant } : {}),
      }),
    },
  };

  return { state, computeRows, selIndexOf, applyDrafts, reset, mocks };
}
