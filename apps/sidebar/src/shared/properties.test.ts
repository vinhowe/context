// Properties over random histories (fast-check), for the two places where a subtle bug costs
// most: every device must see the same thing whatever order events arrive in, and undo must put
// back exactly what was there.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Model, stanceOf, type Draft, type Ev, type Stance } from "./model";
import { aimDrafts } from "./aim";
import { pinsAll } from "./pins";
import { planFor, suggestions } from "./plan";
import { FactFeed, type ReadRows } from "./livestore/feed";
import { LocalProjection } from "./livestore/local";
import { inverseOf } from "./undo";
import { localModel, modelOf } from "$shared/livestore/local";

// 100 random histories per property by default (milliseconds); FC_RUNS=20000 searches deeper.
fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 100) });

const IDS = ["a", "b", "c", "d"] as const;
const id = fc.constantFrom(...IDS);
const stance = fc.constantFrom<Stance>(1, 2, 3, 4, 5);
const DAYS = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"] as const;
const day = fc.constantFrom(...DAYS);

/** Planning: day choices, outcomes, deferrals. */
const planning: fc.Arbitrary<Draft> = fc.oneof(
  fc.record({
    type: fc.constant("commit"),
    data: fc.record(
      {
        entry: id,
        day,
        limit: fc.constantFrom(15, 60),
        at: fc.constantFrom("09:00", "15:30"),
        aim: id,
        part: fc.constantFrom("morning", "evening"),
        with: id,
      },
      { requiredKeys: ["entry", "day"] },
    ),
  }),
  fc.record({ type: fc.constantFrom("decline", "uncommit"), data: fc.record({ entry: id, day }) }),
  fc.record({
    type: fc.constant("mark"),
    data: fc.record({ entry: id, day, outcome: fc.constantFrom("done", "skipped", "slipped", null) }),
  }),
  fc.record({ type: fc.constant("schedule"), data: fc.record({ entry: id, opens: fc.option(day, { nil: null }) }) }),
  fc.record({
    type: fc.constant("arrange"),
    data: fc.record({ day, order: fc.shuffledSubarray([...IDS]) }),
  }),
  fc.record({
    type: fc.constant("divide"),
    data: fc.record({
      from: day,
      morning: fc.constantFrom("07:00", "08:30"),
      afternoon: fc.constant("12:00"),
      evening: fc.constantFrom("17:00", "18:00"),
      end: fc.constant("22:00"),
    }),
  }),
  fc.record({
    type: fc.constant("pin"),
    data: fc.record({ entry: id, thread: fc.option(id, { nil: null }), until: fc.option(day, { nil: null }) }),
  }),
  fc.record({ type: fc.constant("unpin"), data: fc.record({ entry: id, thread: fc.option(id, { nil: null }) }) }),
);

/** Any change to existing entries (all of IDS exist; any of them can act as a thread). */
const change: fc.Arbitrary<Draft> = fc.oneof(
  fc.record({ type: fc.constant("edit"), data: fc.record({ entry: id, text: fc.string({ maxLength: 6 }) }) }),
  fc.record({
    type: fc.constant("file"),
    data: fc.record({ entry: id, thread: id, day }, { requiredKeys: ["entry", "thread"] }),
  }),
  fc.record({ type: fc.constant("unfile"), data: fc.record({ entry: id, thread: id }) }),
  fc.record({ type: fc.constant("feel"), data: fc.record({ entry: id, stance: fc.option(stance, { nil: null }) }) }),
  fc.record({ type: fc.constant("open"), data: fc.record({ entry: id }) }),
  fc.record({
    type: fc.constant("resolve"),
    data: fc.record({ entry: id, outcome: fc.constantFrom("done", "let_go") }),
  }),
  fc.record({ type: fc.constant("delete"), data: fc.record({ entry: id }) }),
  fc.record({ type: fc.constant("restore"), data: fc.record({ entry: id }) }),
  planning,
);

/** Moving between tasks too: a task begun (in a thread, or named by one), or leaving tasks. */
const anything: fc.Arbitrary<Draft> = fc.oneof(
  { weight: 4, arbitrary: change },
  {
    weight: 1,
    arbitrary: fc.record({
      type: fc.constant("task" as const),
      data: fc.record(
        { color: fc.constantFrom(0, 1), from: fc.option(id, { nil: null }), name: id },
        { requiredKeys: ["color", "from"] },
      ),
    }),
  },
  { weight: 1, arbitrary: fc.record({ type: fc.constant("back" as const), data: fc.constant({}) }) },
);

const T0 = Date.parse("2026-10-03T09:00:00Z");
const creates: Draft[] = IDS.map((entry) => ({ type: "create", data: { entry, text: entry.toUpperCase() } }));

function stamp(drafts: Draft[], device: string, seconds: number[]): Ev[] {
  return drafts.map((d, i) => ({
    id: `${device}${String(i).padStart(4, "0")}`,
    at: new Date(T0 + (seconds[i] ?? 0) * 1000).toISOString(),
    actor: "you",
    device,
    ...d,
  }));
}

/** Everything a person could see, the tasks included. */
function picture(m: Model) {
  return JSON.stringify({
    entries: [...m.entries.values()].map((e) => ({
      ...e,
      filings: [...e.filings.values()],
      members: [...e.members].sort(),
    })),
    tasks: m.tasks.list(),
    current: m.tasks.currents.map((t) => t.id),
    days: [...m.plans.days].sort().map(([d, items]) => [d, [...items.values()].sort(byEntry)]),
    waiting: [...m.plans.waiting].sort(),
    arranged: arranged(m),
    pins: m.pins.list().sort((a, b) => (`${a.thread} ${a.entry}` < `${b.thread} ${b.entry}` ? -1 : 1)),
  });
}

const byEntry = (a: { entry: string }, b: { entry: string }) => (a.entry < b.entry ? -1 : 1);

/** What undo answers for: the entries in view, their text, filings and stances, pursuit state
 *  (not navigation). Undoing a create deletes it: still in the log, gone from view. */
function content(m: Model) {
  const visible = (entry: string) => m.get(entry)?.deleted !== true && m.entries.has(entry);
  const days = [...m.plans.days].sort().map(([d, items]) => [
    d,
    [...items.values()]
      .filter((i) => visible(i.entry))
      .sort(byEntry)
      .map(({ entry, choice, limit, at, aim, part, outcome }) => ({ entry, choice, limit, at, aim, part, outcome })),
  ]);
  const waiting = [...m.plans.waiting].filter(([entry]) => visible(entry)).sort();
  const pins = pinsAll(m)
    .map(({ entry, thread, until }) => `${thread} ${entry} ${until ?? "always"}`)
    .sort();
  return { entries: entries(m), days, waiting, pins, arranged: arranged(m) };
}

/** Each day's order and where its parts start. */
function arranged(m: Model) {
  return DAYS.map((d) => [d, m.arrangement.orderOf(d), m.arrangement.divisionOn(d)]);
}

function entries(m: Model) {
  return [...m.entries.values()]
    .filter((e) => !e.deleted)
    .map((e) => ({
      id: e.id,
      text: e.text,
      state: e.state,
      outcome: e.outcome,
      members: m
        .members(e.id)
        .map((x) => x.id)
        .sort(),
      stance: stanceOf(e) ?? null,
    }));
}

/** A stand-in for the store's `facts` table (feed.ts): rows by rowid, a rebase taking this device's
 *  unconfirmed rows out and putting them back after what came between. */
function factsTable() {
  const rows: { r: number; e: Ev }[] = [];
  const read: ReadRows = (sql, bind) => {
    const r = bind.r ?? 0;
    const pick = sql.includes("rowid = $r") ? rows.filter((x) => x.r === r) : rows.filter((x) => x.r > r);
    return pick.map((x) => ({
      r: x.r,
      id: x.e.id,
      type: x.e.type,
      at: x.e.at,
      actor: x.e.actor,
      device: x.e.device,
      data: JSON.stringify(x.e.data),
    }));
  };
  const next = () => (rows.at(-1)?.r ?? 0) + 1;
  return {
    read,
    order: () => rows.map((x) => x.e),
    add: (e: Ev) => rows.push({ r: next(), e }),
    /** `theirs` came between: the last `mine` rows go after it. */
    rebase: (mine: number, theirs: Ev[]) => {
      const moved = rows.splice(Math.max(0, rows.length - mine));
      for (const e of [...theirs, ...moved.map((x) => x.e)]) rows.push({ r: next(), e });
    },
  };
}

describe("the store's facts, read as they come", () => {
  it("rebases at any moment give the picture of the final order", () => {
    const step = fc.record({
      mine: fc.array(anything, { maxLength: 3 }),
      theirs: fc.array(anything, { maxLength: 3 }),
      rebase: fc.boolean(),
      read: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
        const table = factsTable();
        const feed = new FactFeed(table.read, () => new LocalProjection());
        for (const e of stamp(creates, "seed", [0, 0, 0, 0])) table.add(e);
        let n = 0;
        for (const s of steps) {
          // (Each fact its own id: one id twice is a fact the hub already has, never a second.)
          const own = (evs: Ev[]) => evs.map((e) => ({ ...e, id: `${e.device}-${e.at}` }));
          const mine = own(
            stamp(
              s.mine,
              "laptop",
              s.mine.map(() => ++n),
            ),
          );
          for (const e of mine) table.add(e);
          const theirs = own(
            stamp(
              s.theirs,
              "phone",
              s.theirs.map(() => ++n),
            ),
          );
          if (s.rebase) table.rebase(mine.length, theirs);
          else for (const e of theirs) table.add(e);
          if (s.read) feed.catchUp();
        }
        feed.catchUp();
        expect(picture(feed.model)).toBe(picture(modelOf(table.order())));
      }),
    );
  });
});

function modelFrom(history: Draft[]): Model {
  const m = localModel();
  for (const e of stamp(
    [...creates, ...history],
    "laptop",
    [...creates, ...history].map((_, i) => i),
  ))
    m.apply(e);
  return m;
}

/** Apply, undo, redo: undo restores what was there; redo restores what the change made. */
function roundTrip(history: Draft[], batch: Draft[]): void {
  const m = modelFrom(history);
  const inverse = inverseOf(batch, m);
  if (!inverse) return; // not undoable (and the app doesn't offer it)
  const before = content(m);
  const apply = (drafts: Draft[]) => {
    for (const e of stamp(
      drafts,
      "laptop",
      drafts.map(() => 9999),
    ))
      m.apply(e);
  };
  apply(batch);
  const after = content(m);
  const redo = inverseOf(inverse, m);
  apply(inverse);
  expect(content(m)).toEqual(before);
  if (!redo) return;
  apply(redo);
  expect(content(m)).toEqual(after);
}

describe("Today", () => {
  it("shows each entry in one place at most: plan or suggested", () => {
    fc.assert(
      fc.property(fc.array(anything, { maxLength: 25 }), day, (h, today) => {
        const m = modelFrom(h);
        const shown = [...planFor(m, today).map((i) => i.entry), ...suggestions(m, today).map((s) => s.entry)];
        expect(new Set(shown).size).toBe(shown.length);
      }),
    );
  });
});

describe("undo", () => {
  const history = fc.array(anything, { maxLength: 15 });

  it("any single change undoes and redoes exactly", () => {
    fc.assert(
      fc.property(history, change, (h, d) => {
        roundTrip(h, [d]);
      }),
    );
  });

  // Inverses are computed draft by draft against the state before the batch, so arbitrary
  // batches aren't promised to undo exactly; these are the batches the app actually makes.
  it("the batches the app makes (new entry, move, new thread, plans) undo and redo exactly", () => {
    // (Pinned on send, in the first thread, with #pin.)
    const newEntry = fc
      .tuple(fc.uniqueArray(id, { maxLength: 2 }), fc.option(stance, { nil: undefined }), fc.boolean())
      .map(([dests, s, pinned]): Draft[] => [
        { type: "create", data: { entry: "n", text: "new" } },
        ...dests.map((thread): Draft => ({ type: "file", data: { entry: "n", thread } })),
        ...(s ? [{ type: "feel", data: { entry: "n", stance: s } } as Draft] : []),
        ...(pinned && dests[0]
          ? [{ type: "pin", data: { entry: "n", thread: dests[0], until: "2026-10-11" } } as Draft]
          : []),
      ]);
    const move = fc.tuple(id, id, id).map(([entry, from, to]): Draft[] => [
      { type: "file", data: { entry, thread: to } },
      { type: "unfile", data: { entry, thread: from } },
    ]);
    const newThread = fc
      .option(id, { nil: undefined })
      .map((parent): Draft[] => [
        { type: "create", data: { entry: "t", text: "Thread" } },
        ...(parent ? [{ type: "file", data: { entry: "t", thread: parent } } as Draft] : []),
        { type: "open", data: { entry: "t" } },
      ]);
    // `x` on something not planned: on the plan and done, in one step.
    // (X: with what happened written into it first.)
    const logDone = fc
      .tuple(id, day, fc.boolean(), fc.boolean())
      .map(([entry, d, early, said]): Draft[] => [
        ...(said
          ? [
              { type: "create", data: { entry: "w", text: "what happened" } } as Draft,
              { type: "file", data: { entry: "w", thread: entry } } as Draft,
            ]
          : []),
        { type: "commit", data: { entry, day: d } },
        ...(early ? [{ type: "schedule", data: { entry, opens: null } } as Draft] : []),
        { type: "mark", data: { entry, day: d, outcome: "done" } },
      ]);
    // `>` from the plan, with a reason filed in the thread.
    const defer = fc
      .tuple(id, day, day, fc.boolean())
      .map(([entry, d, opens, reason]): Draft[] => [
        ...(reason
          ? [
              { type: "create", data: { entry: "r", text: "waiting on Sam" } } as Draft,
              { type: "file", data: { entry: "r", thread: entry } } as Draft,
            ]
          : []),
        { type: "uncommit", data: { entry, day: d } },
        { type: "schedule", data: { entry, opens } },
      ]);
    // c with an aim's words: a new aim entry, the day's aim edited, or one reused.
    const withAim = (m: Model) =>
      fc.tuple(id, day, fc.constantFrom("", "A", "outline", "draft")).map(([entry, d, words]): Draft[] => {
        const { aim, drafts } = aimDrafts(m, { entry, day: d, words }, () => "aim");
        return [...drafts, { type: "commit", data: { entry, day: d, ...(aim ? { aim } : {}) } }];
      });
    fc.assert(
      fc.property(
        history.chain((h) => withAim(modelFrom(h)).map((batch) => ({ h, batch }))),
        ({ h, batch }) => {
          roundTrip(h, batch);
        },
      ),
    );
    fc.assert(
      fc.property(history, fc.oneof(newEntry, move, newThread, logDone, defer), (h, batch) => {
        roundTrip(h, batch);
      }),
    );
  });
});
