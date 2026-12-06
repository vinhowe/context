// Shrinking fast-check property suite mined from sidebar bug history:
// - Extended event-log replay & inverse-undo algebra (title, cross, order, private, due,
//   predict, report, remind, agent, mergeThreadDrafts)
// - Filing/member symmetry, thread ordering permutations, and Backlinks / `[[id]]` ref parsing
// - Outline path resolution (`resolvePath`, cycle immunity, visibility/exclusion filtering)
// - Subtree-aware Visual selection & `visualStep` j/k stepping invariants (commit 09872118)
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { exactMatch } from "./fuzzy";
import { mergeThreadDrafts } from "./merge";
import { localModel, titleOf, type Draft, type Entry, type Ev, type Id, type Model } from "./model";
import { pinsAll } from "./pins";
import { Backlinks, refsIn, refTo } from "./refs";
import { inThreadOrder } from "./threadorder";
import { inverseOf } from "./undo";
import { isRow, type GroupLine, type Line, type Row } from "../renderer/src/lib/outline";
import { ancestorTrail, isAddressable, resolvePath } from "../renderer/src/lib/outlinepath";
import { computeVisualRange, visualStep } from "../renderer/src/lib/range";

fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 150) });

const IDS = ["a", "b", "c", "d", "e"] as const;
const DAYS = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"] as const;
const T0 = Date.parse("2026-10-03T09:00:00Z");

const idArb = fc.constantFrom<Id>(...IDS);
const dayArb = fc.constantFrom(...DAYS);
const shortWord = fc.constantFrom("alpha", "beta", "gamma", "ideas", "notes", "work", "ctx");

const extendedDraft: fc.Arbitrary<Draft> = fc.oneof(
  fc.record({ type: fc.constant("edit"), data: fc.record({ entry: idArb, text: fc.string({ maxLength: 16 }) }) }),
  fc.record({
    type: fc.constant("title"),
    data: fc.record({ entry: idArb, title: fc.option(shortWord, { nil: null }) }),
  }),
  fc.record({ type: fc.constant("file"), data: fc.record({ entry: idArb, thread: idArb }) }),
  fc.record({ type: fc.constant("unfile"), data: fc.record({ entry: idArb, thread: idArb }) }),
  fc.record({ type: fc.constant("cross"), data: fc.record({ entry: idArb, on: fc.boolean() }) }),
  fc.record({ type: fc.constant("open"), data: fc.record({ entry: idArb }) }),
  fc.record({
    type: fc.constant("resolve"),
    data: fc.record({ entry: idArb, outcome: fc.constantFrom<"done" | "let_go">("done", "let_go") }),
  }),
  fc.record({
    type: fc.constant("pin"),
    data: fc.record({
      entry: idArb,
      thread: fc.option(idArb, { nil: null }),
      until: fc.option(dayArb, { nil: null }),
    }),
  }),
  fc.record({
    type: fc.constant("unpin"),
    data: fc.record({ entry: idArb, thread: fc.option(idArb, { nil: null }) }),
  }),
  fc.record({ type: fc.constant("delete"), data: fc.record({ entry: idArb }) }),
  fc.record({ type: fc.constant("restore"), data: fc.record({ entry: idArb }) }),
  fc.record({
    type: fc.constant("order"),
    data: fc.record({ thread: idArb, order: fc.uniqueArray(idArb, { maxLength: 5 }) }),
  }),
  fc.record({ type: fc.constant("private"), data: fc.record({ thread: idArb, on: fc.boolean() }) }),
  fc.record({
    type: fc.constant("due"),
    data: fc.oneof(
      fc.record({ entry: idArb, day: fc.constant(null) }),
      fc.record({ entry: idArb, day: dayArb, lead: fc.constantFrom(1, 3, 5) }, { requiredKeys: ["entry", "day"] }),
    ),
  }),
  fc.record({
    type: fc.constant("predict"),
    data: fc.record({ entry: idArb, words: fc.constantFrom("", "tricky", "fast") }),
  }),
  fc.record({
    type: fc.constant("report"),
    data: fc.record(
      {
        entry: idArb,
        day: dayArb,
        words: fc.constantFrom("", "went well", "blocked"),
        matched: fc.constantFrom<"yes" | "partly" | "no">("yes", "partly", "no"),
      },
      { requiredKeys: ["entry", "day", "words"] },
    ),
  }),
  fc.record({
    type: fc.constant("remind"),
    data: fc.record({
      entry: idArb,
      at: fc.option(fc.constantFrom("2026-10-03T12:00:00Z", "2026-10-04T09:00:00Z"), { nil: null }),
    }),
  }),
  fc.record({
    type: fc.constant("agent"),
    data: fc.record({
      entry: idArb,
      session: fc.option(fc.record({ environmentId: fc.constant("env-1"), threadId: fc.constantFrom("t1", "t2") }), {
        nil: null,
      }),
    }),
  }),
);

function stamp(drafts: readonly Draft[], offset = 0): Ev[] {
  return drafts.map((d, i) => ({
    id: `ev-${String(offset + i).padStart(5, "0")}`,
    at: new Date(T0 + (offset + i) * 1000).toISOString(),
    actor: "you",
    device: "laptop",
    ...d,
  }));
}

const seedCreates: Draft[] = IDS.map((entry, i) => ({
  type: "create",
  data: { entry, text: `${entry.toUpperCase()} title\nbody ${String(i)}` },
}));

function snapshotModel(m: Model) {
  const entries = [...m.entries.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((e) => ({
      id: e.id,
      text: e.text,
      title: e.title ?? null,
      deleted: e.deleted === true,
      crossed: e.crossed === true,
      state: e.state,
      outcome: e.outcome ?? null,
      filings: [...e.filings.keys()].sort(),
      members: [...e.members].sort(),
      backlinks: [...m.backlinks.of(e.id)].sort(),
    }));
  const orders = IDS.map((id) => [id, [...(m.orders.of(id) ?? [])]]);
  const priv = IDS.filter((id) => m.privacy.has(id));
  const dues = IDS.map((id) => [id, m.dues.get(id) ?? null]);
  const predictions = IDS.map((id) => [id, m.predictions.of(id)]);
  const reports = IDS.map((id) => [id, m.reports.of(id)]);
  const reminders = IDS.map((id) => [id, m.reports.reminder(id) ?? null]);
  const agents = IDS.map((id) => [id, m.agents.get(id) ?? null]);
  const pins = pinsAll(m)
    .map(({ entry, thread, until }) => `${String(thread)}:${entry}:${String(until)}`)
    .sort();
  return { entries, orders, priv, dues, predictions, reports, reminders, agents, pins };
}

function buildModel(history: readonly Draft[]): { model: Model; log: Ev[] } {
  const model = localModel();
  const log = stamp([...seedCreates, ...history]);
  for (const ev of log) model.apply(ev);
  return { model, log };
}

function assertFilingSymmetry(m: Model): void {
  for (const e of m.entries.values()) {
    expect(e.filings.has(e.id)).toBe(false);
    expect(e.members.has(e.id)).toBe(false);
    for (const threadId of e.filings.keys()) {
      expect(m.entries.get(threadId)?.members.has(e.id)).toBe(true);
    }
    for (const memberId of e.members) {
      expect(m.entries.get(memberId)?.filings.has(e.id)).toBe(true);
    }
  }
}

describe("sidebar extended event-log replay, undo algebra, and merge", () => {
  it("deterministic replay reproduces identical projection state and symmetric filings", () => {
    fc.assert(
      fc.property(fc.array(extendedDraft, { maxLength: 24 }), (history) => {
        const { model, log } = buildModel(history);
        assertFilingSymmetry(model);

        const replayed = localModel();
        for (const ev of log) replayed.apply(ev);
        expect(snapshotModel(replayed)).toEqual(snapshotModel(model));
      }),
    );
  });

  it("inverseOf undoes and redoes every extended draft and mergeThreadDrafts batch cleanly", () => {
    fc.assert(
      fc.property(
        fc.array(extendedDraft, { maxLength: 14 }),
        fc.oneof(
          extendedDraft.map((d) => ({ kind: "single" as const, draft: d })),
          fc.tuple(idArb, idArb).map(([src, dst]) => ({ kind: "merge" as const, src, dst })),
        ),
        (history, step) => {
          const { model } = buildModel(history);
          const batch: Draft[] = step.kind === "single" ? [step.draft] : mergeThreadDrafts(model, step.src, step.dst);
          if (batch.length === 0) return;
          const inverse = inverseOf(batch, model);
          if (!inverse) return;

          const before = snapshotModel(model);
          for (const ev of stamp(batch, 1000)) model.apply(ev);
          const after = snapshotModel(model);
          assertFilingSymmetry(model);

          const redo = inverseOf(inverse, model);
          for (const ev of stamp(inverse, 2000)) model.apply(ev);
          expect(snapshotModel(model)).toEqual(before);

          if (!redo) return;
          for (const ev of stamp(redo, 3000)) model.apply(ev);
          expect(snapshotModel(model)).toEqual(after);
        },
      ),
    );
  });

  it("inThreadOrder is always an exact permutation honoring declared order first", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(idArb, { maxLength: 5 }),
        fc.uniqueArray(idArb, { maxLength: 5 }),
        (orderIds, memberIds) => {
          const { model } = buildModel([{ type: "order", data: { thread: "a", order: orderIds } }]);
          const entries = memberIds.map((id) => model.get(id)).filter((e): e is Entry => e !== undefined);
          const ordered = inThreadOrder(model, "a", entries);
          expect(ordered.map((e) => e.id).sort()).toEqual(entries.map((e) => e.id).sort());
          const named = ordered.filter((e) => orderIds.includes(e.id)).map((e) => e.id);
          const expectedNamed = orderIds.filter((id) => memberIds.includes(id));
          expect(named).toEqual(expectedNamed);
        },
      ),
    );
  });
});

describe("refs & Backlinks invariants", () => {
  it("refsIn round-trips refTo(id) and yields non-overlapping spans on arbitrary text", () => {
    const validId = fc.stringMatching(/^[A-Za-z0-9_-]{1,24}$/);
    fc.assert(
      fc.property(validId, fc.string({ maxLength: 40 }), (id, raw) => {
        const token = refTo(id);
        const parsed = refsIn(`prefix ${token} suffix`);
        expect(parsed).toEqual([{ from: 7, to: 7 + token.length, entry: id }]);

        const spans = refsIn(raw);
        for (let i = 0; i < spans.length; i++) {
          const s = spans[i]!;
          expect(s.from).toBeGreaterThanOrEqual(0);
          expect(s.to).toBeGreaterThan(s.from);
          expect(s.to).toBeLessThanOrEqual(raw.length);
          expect(raw.slice(s.from, s.to)).toBe(`[[${s.entry}]]`);
          if (i > 0) expect(s.from).toBeGreaterThanOrEqual(spans[i - 1]!.to);
        }
      }),
    );
  });

  it("Backlinks incremental updates match from-scratch rebuild and forbid self-links", () => {
    const textWithRefs = fc
      .array(fc.oneof(idArb.map(refTo), fc.constantFrom("hello", " ", "[[bad id]]", "world")), { maxLength: 8 })
      .map((parts) => parts.join(" "));
    fc.assert(
      fc.property(fc.array(fc.tuple(idArb, textWithRefs), { maxLength: 20 }), (edits) => {
        const live = new Backlinks();
        const latest = new Map<Id, string>();
        for (const [id, text] of edits) {
          live.set(id, text);
          latest.set(id, text);
        }
        const fresh = new Backlinks();
        for (const [id, text] of latest) fresh.set(id, text);
        for (const id of IDS) {
          expect([...live.of(id)].sort()).toEqual([...fresh.of(id)].sort());
          expect(live.of(id)).not.toContain(id);
        }
      }),
    );
  });
});

describe("outlinepath resolution invariants (cycle & visibility safety)", () => {
  it("resolvePath terminates on cyclic graphs, respects visibility/exclusions, and returns valid trails", () => {
    const edgeArb = fc.tuple(idArb, idArb);
    const titleArb = fc.tuple(idArb, shortWord);
    const queryArb = fc
      .array(fc.constantFrom("", "a", "b", "alpha", "beta", "ideas", "ctx", "missing"), {
        minLength: 2,
        maxLength: 4,
      })
      .map((segs) => segs.join("/"));

    const scenarioArb = fc.record({
      edges: fc.array(edgeArb, { maxLength: 10 }),
      titles: fc.array(titleArb, { maxLength: 5 }),
      hiddenList: fc.array(idArb, { maxLength: 2 }),
      excludeId: fc.option(idArb, { nil: undefined }),
      currentId: fc.option(idArb, { nil: undefined }),
      query: queryArb,
    });

    const assertCreateOffer = (
      model: ReturnType<typeof buildModel>["model"],
      create: NonNullable<NonNullable<ReturnType<typeof resolvePath>>["create"]>,
      hidden: ReadonlySet<Id>,
      excludeId: Id | undefined,
    ) => {
      expect(create.names.length).toBeGreaterThan(0);
      for (const seg of create.names) expect(seg.trim().length).toBeGreaterThan(0);
      if (create.parent && create.names.length === 1) {
        const kids = model
          .members(create.parent.id)
          .filter((e) => !e.deleted && !hidden.has(e.id) && e.id !== excludeId);
        expect(exactMatch(create.names[0] ?? "", kids, titleOf)).toBeUndefined();
      }
    };

    const assertAncestorTrails = (model: ReturnType<typeof buildModel>["model"]) => {
      for (const e of model.entries.values()) {
        const ids = ancestorTrail(model, e).map((a) => a.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).not.toContain(e.id);
        if (e.deleted) expect(isAddressable(model, e)).toBe(false);
      }
    };

    fc.assert(
      fc.property(scenarioArb, ({ edges, titles, hiddenList, excludeId, currentId, query }) => {
        const drafts: Draft[] = [
          ...titles.map(([entry, title]): Draft => ({ type: "title", data: { entry, title } })),
          ...edges.map(([entry, thread]): Draft => ({ type: "file", data: { entry, thread } })),
        ];
        const { model } = buildModel(drafts);
        const hidden = new Set(hiddenList);
        const roots = [...model.entries.values()].filter((e) => !e.deleted && !hidden.has(e.id));
        const current = currentId ? model.get(currentId) : undefined;
        const res = resolvePath(model, query, { roots, current, hidden, exclude: excludeId, limit: 8 });
        expect(res).not.toBeNull();
        if (!res) return;

        const seenIds = new Set<Id>();
        for (const m of res.matches) {
          expect(seenIds.has(m.entry.id)).toBe(false);
          seenIds.add(m.entry.id);
          expect(m.entry.deleted).not.toBe(true);
          expect(hidden.has(m.entry.id)).toBe(false);
          expect(m.entry.id).not.toBe(excludeId);
          expect(m.trail.length).toBeGreaterThan(0);
          const trailIds = m.trail.map((t) => t.id);
          expect(new Set(trailIds).size).toBe(trailIds.length);
          expect(trailIds).not.toContain(m.entry.id);
          expect(m.trail.at(-1)?.members.has(m.entry.id)).toBe(true);
        }

        if (res.create) assertCreateOffer(model, res.create, hidden, excludeId);
        assertAncestorTrails(model);
      }),
    );
  });
});

describe("subtree-aware Visual selection & visualStep j/k invariants", () => {
  interface TreeSpec {
    id: string;
    groupBefore: boolean;
    children: { id: string; grand: string[] }[];
  }

  function makeDummyEntry(id: string): Entry {
    return {
      id,
      text: id,
      attachments: [],
      createdAt: "2026-10-03T09:00:00Z",
      createdBy: "you",
      versions: 1,
      filings: new Map(),
      members: new Set(),
      state: "none",
      activeAt: "2026-10-03T09:00:00Z",
    };
  }

  function makeRow(key: string, id: string, depth: number, groupKey?: string): Row {
    return {
      key,
      entry: makeDummyEntry(id),
      depth,
      visualDepth: groupKey ? depth + 1 : depth,
      context: "root",
      thread: false,
      expanded: true,
      section: null,
      ...(groupKey ? { groupKey } : {}),
    };
  }

  function buildSyntheticLines(specs: readonly TreeSpec[]): Line[] {
    const lines: Line[] = [];
    for (const s of specs) {
      let groupKey: string | undefined;
      if (s.groupBefore) {
        groupKey = `g:${s.id}`;
        const g: GroupLine = {
          key: groupKey,
          depth: 0,
          visualDepth: 0,
          parentKey: null,
          context: "root",
          parents: [{ id: `p-${s.id}`, title: `P ${s.id}` }],
          count: 1,
          firstEntry: s.id,
          expanded: true,
          section: null,
        };
        lines.push(g);
      }
      const k0 = `root/${s.id}`;
      lines.push(makeRow(k0, s.id, 0, groupKey));
      for (const c of s.children) {
        const k1 = `${k0}/${c.id}`;
        lines.push(makeRow(k1, c.id, 1));
        for (const g of c.grand) {
          lines.push(makeRow(`${k1}/${g}`, g, 2));
        }
      }
    }
    return lines;
  }

  const treeArb: fc.Arbitrary<Line[]> = fc
    .array(
      fc.record({
        groupBefore: fc.boolean(),
        childCount: fc.integer({ min: 0, max: 3 }),
        grandCounts: fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 3, maxLength: 3 }),
      }),
      { minLength: 1, maxLength: 5 },
    )
    .map((items) =>
      buildSyntheticLines(
        items.map((it, i) => ({
          id: `n${String(i)}`,
          groupBefore: it.groupBefore,
          children: Array.from({ length: it.childCount }, (_, j) => ({
            id: `c${String(i)}_${String(j)}`,
            grand: Array.from({ length: it.grandCounts[j] ?? 0 }, (__, k) => `g${String(i)}_${String(j)}_${String(k)}`),
          })),
        })),
      ),
    );

  function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
    return a.size === b.size && [...a].every((k) => b.has(k));
  }

  function assertNoStepChangesKeys(
    rows: readonly Line[],
    ctx: { anchorKey: string; sIdx: number; dir: 1 | -1; baseKeys: ReadonlySet<string> },
  ): void {
    for (let i = ctx.sIdx + ctx.dir; i >= 0 && i < rows.length; i += ctx.dir) {
      if (!isRow(rows[i])) continue;
      expect(setsEqual(ctx.baseKeys, computeVisualRange(rows, ctx.anchorKey, i).keys)).toBe(true);
    }
  }

  it("computeVisualRange is minimal & symmetric, and visualStep always changes keys or sits at boundary", () => {
    fc.assert(
      fc.property(treeArb, fc.nat(), fc.nat(), fc.constantFrom<1 | -1>(1, -1), (rows, aSeed, sSeed, dir) => {
        const rowIndices = rows.flatMap((l, i) => (isRow(l) ? [i] : []));
        if (rowIndices.length === 0) return;
        const aIdx = rowIndices[aSeed % rowIndices.length]!;
        const sIdx = rowIndices[sSeed % rowIndices.length]!;
        const anchorKey = rows[aIdx]!.key;

        const range = computeVisualRange(rows, anchorKey, sIdx);
        for (const r of range.roots) {
          expect(range.roots.some((o) => o.key !== r.key && r.key.startsWith(`${o.key}/`))).toBe(false);
          expect(range.keys.has(r.key)).toBe(true);
        }

        const swapped = computeVisualRange(rows, rows[sIdx]!.key, aIdx);
        expect(swapped.roots.map((r) => r.key)).toEqual(range.roots.map((r) => r.key));
        expect([...swapped.keys].sort()).toEqual([...range.keys].sort());

        const nextIdx = visualStep(rows, anchorKey, sIdx, dir);
        expect(nextIdx).toBeGreaterThanOrEqual(0);
        expect(nextIdx).toBeLessThan(rows.length);
        expect(isRow(rows[nextIdx])).toBe(true);

        const nextKeys = computeVisualRange(rows, anchorKey, nextIdx).keys;
        if (nextIdx !== sIdx) {
          expect(setsEqual(range.keys, nextKeys)).toBe(false);
        } else {
          assertNoStepChangesKeys(rows, { anchorKey, sIdx, dir, baseKeys: range.keys });
        }
      }),
    );
  });
});
