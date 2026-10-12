// Properties over random histories (fast-check), for the two places where a subtle bug costs
// most: every device must see the same thing whatever order events arrive in, and undo must put
// back exactly what was there.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Model, stanceOf, type Draft, type Ev, type Stance } from "./model";
import { aimDrafts } from "./aim";
import { pinsAll } from "./pins";
import { carryOver, planFor, suggestions } from "./plan";
import { Timeline } from "./timeline";
import { inverseOf } from "./undo";

// 100 random histories per property by default (milliseconds); FC_RUNS=20000 searches deeper.
fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 100) });

const IDS = ["a", "b", "c", "d"] as const;
const id = fc.constantFrom(...IDS);
const stance = fc.constantFrom<Stance>(1, 2, 3, 4, 5);
const DAYS = ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"] as const;
const day = fc.constantFrom(...DAYS);
/** Breaks are facts of their own, with ids of their own. */
const BREAKS = ["use-1", "use-2"] as const;
const brk = fc.constantFrom(...BREAKS);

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
        app: fc.constantFrom("instagram"),
        into: fc.constantFrom(15, 45),
        with: id,
        habit: fc.constant(true),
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
    data: fc.record({ day, order: fc.shuffledSubarray([...IDS, ...BREAKS]) }),
  }),
  fc.record({
    type: fc.constant("break"),
    data: fc.record(
      {
        id: brk,
        day,
        app: fc.constantFrom("Instagram", "YouTube"),
        minutes: fc.constantFrom(15, 30),
        at: fc.constantFrom("09:00", "15:30"),
        into: fc.constantFrom(15, 45),
        why: fc.constantFrom("bored"),
        ended: fc.constantFrom("09:10"),
      },
      { requiredKeys: ["id", "day", "app", "minutes"] },
    ),
  }),
  fc.record({ type: fc.constant("unbreak"), data: fc.record({ id: brk }) }),
  fc.record({
    type: fc.constant("habit"),
    data: fc.record({ entry: id, from: day, per: fc.constantFrom("day", "week", null) }),
  }),
  fc.record({
    type: fc.constant("stand"),
    data: fc.record({ entry: id, from: day, until: fc.option(day, { nil: null }) }),
  }),
  fc.record({ type: fc.constant("withdraw"), data: fc.record({ entry: id, from: day }) }),
  fc.record({
    type: fc.constantFrom("start", "stop"),
    data: fc.record({ entry: id, day, at: fc.constantFrom("09:00", "10:30", "10:30", "12:00") }),
  }),
  fc.record({
    type: fc.constant("estimate"),
    data: fc.record({
      entry: id,
      day,
      left: fc.option(fc.constantFrom(30, 90), { nil: null }),
      at: fc.constant("11:00"),
    }),
  }),
  fc.record({ type: fc.constant("close"), data: fc.record({ day, on: fc.boolean() }, { requiredKeys: ["day"] }) }),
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
    data: fc.record(
      { entry: id, thread: id, stance: fc.option(stance, { nil: undefined }), day },
      { requiredKeys: ["entry", "thread"] },
    ),
  }),
  fc.record({ type: fc.constant("unfile"), data: fc.record({ entry: id, thread: id }) }),
  fc.record({
    type: fc.constant("restance"),
    data: fc.record({ entry: id, thread: id, stance: fc.option(stance, { nil: null }) }),
  }),
  fc.record({ type: fc.constant("open"), data: fc.record({ entry: id }) }),
  fc.record({
    type: fc.constant("resolve"),
    data: fc.record({ entry: id, outcome: fc.constantFrom("done", "let_go") }),
  }),
  fc.record({ type: fc.constant("delete"), data: fc.record({ entry: id }) }),
  fc.record({ type: fc.constant("restore"), data: fc.record({ entry: id }) }),
  planning,
);

/** Navigation too: focus, leaving, tracking. */
const anything: fc.Arbitrary<Draft> = fc.oneof(
  { weight: 4, arbitrary: change },
  { weight: 1, arbitrary: fc.record({ type: fc.constant("focus" as const), data: fc.record({ thread: id }) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant("unfocus" as const), data: fc.record({ thread: id }) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant("track" as const), data: fc.record({ on: fc.boolean() }) }) },
);

const T0 = Date.parse("2026-10-03T09:00:00Z");
const creates: Draft[] = IDS.map((entry) => ({ type: "create", data: { entry, text: entry.toUpperCase() } }));

function stamp(drafts: Draft[], device: string, seconds: number[]): Ev[] {
  return drafts.map((d, i) => ({
    id: `${device}${String(i).padStart(4, "0")}`,
    v: 1,
    at: new Date(T0 + (seconds[i] ?? 0) * 1000).toISOString(),
    actor: "you",
    device,
    ...d,
  }));
}

/** Everything a person could see, navigation included. */
function picture(m: Model) {
  return JSON.stringify({
    entries: [...m.entries.values()].map((e) => ({
      ...e,
      filings: [...e.filings.values()],
      members: [...e.members].sort(),
    })),
    mru: m.mru,
    current: m.current?.id,
    tracking: m.tracking,
    visits: m.visits,
    days: [...m.plans.days].sort().map(([d, items]) => [d, [...items.values()].sort(byEntry)]),
    waiting: [...m.plans.waiting].sort(),
    arranged: arranged(m),
    breaks: breaks(m),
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
      .map(({ entry, choice, limit, at, aim, part, app, into, habit, outcome }) => ({
        entry,
        choice,
        limit,
        at,
        aim,
        part,
        app,
        into,
        habit,
        outcome,
      })),
  ]);
  const waiting = [...m.plans.waiting].filter(([entry]) => visible(entry)).sort();
  const pins = pinsAll(m)
    .map(({ entry, thread, until }) => `${thread} ${entry} ${until ?? "always"}`)
    .sort();
  const work = m.works.all().filter(([k]) => visible(k.split(" ")[1] ?? ""));
  return { entries: entries(m), days, waiting, pins, arranged: arranged(m), work, breaks: breaks(m) };
}

/** Each day's breaks, as they read in its plan. */
const breaks = (m: Model) => DAYS.map((d) => [d, m.plans.breaks.on(d).sort(byEntry)]);

/** Each day's order and where its parts start; each habit's rhythm and standing, and what's closed. */
function arranged(m: Model) {
  return DAYS.map((d) => [
    d,
    m.arrangement.orderOf(d),
    m.arrangement.divisionOn(d),
    IDS.map((i) => [m.habits.perOn(i, d), m.habits.standingOn(i, d)]),
    m.habits.isClosed(d),
  ]);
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

/** One device's events: times that only move forward, often tied (a batch shares a time). */
const deviceStream = (device: string) =>
  fc.array(anything, { maxLength: 12 }).chain((drafts) =>
    fc.array(fc.integer({ min: 0, max: 3 }), { minLength: drafts.length, maxLength: drafts.length }).map((steps) => {
      let t = 1;
      return stamp(
        drafts,
        device,
        steps.map((s) => (t += s)),
      );
    }),
  );

/** A random arrival: device streams interleaved (each kept in its own order), cut into batches,
 *  with some events delivered twice. */
function arrivals(streams: Ev[][], picks: number[], cuts: number[], repeats: number[]): Ev[][] {
  const queues = streams.map((s) => [...s]);
  const order: Ev[] = [];
  for (const p of picks) {
    const live = queues.filter((q) => q.length);
    const next = live[p % Math.max(1, live.length)]?.shift();
    if (next) order.push(next);
  }
  for (const q of queues) order.push(...q);
  for (const r of repeats) {
    const dup = order[r % Math.max(1, order.length)];
    if (dup) order.push(dup);
  }
  const batches: Ev[][] = [];
  let from = 0;
  for (const c of [...cuts.map((c) => c % (order.length + 1)), order.length].sort((x, y) => x - y)) {
    batches.push(order.slice(from, c));
    from = Math.max(from, c);
  }
  return batches;
}

describe("sync convergence", () => {
  it("any arrival order (interleaved, batched, repeated) gives the same picture", () => {
    fc.assert(
      fc.property(
        fc.record({
          laptop: deviceStream("laptop"),
          phone: deviceStream("phone"),
          picks: fc.array(fc.nat(), { maxLength: 30 }),
          cuts: fc.array(fc.nat(), { maxLength: 4 }),
          repeats: fc.array(fc.nat(), { maxLength: 3 }),
        }),
        ({ laptop, phone, picks, cuts, repeats }) => {
          const base = stamp(creates, "seed", [0, 0, 0, 0]);
          const once = new Timeline();
          once.add([...base, ...laptop, ...phone]);
          const trickled = new Timeline();
          trickled.add(base);
          for (const batch of arrivals([laptop, phone], picks, cuts, repeats)) trickled.add(batch);
          expect(picture(trickled.model)).toBe(picture(once.model));
        },
      ),
    );
  });
});

function modelFrom(history: Draft[]): Model {
  const m = new Model();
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
  it("shows each entry in one place at most: plan, carried over, or suggested", () => {
    fc.assert(
      fc.property(fc.array(anything, { maxLength: 25 }), day, (h, today) => {
        const m = modelFrom(h);
        const shown = [
          ...planFor(m, today).map((i) => i.entry),
          ...carryOver(m, today).map((c) => c.entry),
          ...suggestions(m, today).map((s) => s.entry),
        ];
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
        ...dests.map((thread): Draft => ({ type: "file", data: { entry: "n", thread, ...(s ? { stance: s } : {}) } })),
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
        { type: "focus", data: { thread: "t" } },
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
