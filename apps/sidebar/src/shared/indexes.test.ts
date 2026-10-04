// Properties for what the projection keeps so that views stay fast (fast-check, over random
// histories): each shortcut must answer exactly what working it out the long way would.
// - Lists the model keeps between facts (threads, the stack, members, no thread) are the lists a
//   model built afresh gives.
// - The plans' days by entry are the days the plans have, the other way round.
// - A day's focus minutes, found by halving the visits, are the minutes the whole scan finds.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { Model, type Draft, type Ev, type Id, type Visit } from "./model";
import { addDays, dayOf, dayStart } from "./plan";
import { alsoOn, focusMinutes } from "./record";
import { Timeline } from "./timeline";

fc.configureGlobal({ numRuns: Number(process.env.FC_RUNS ?? 100) });

const IDS = ["a", "b", "c", "d"] as const;
const id = fc.constantFrom(...IDS);
const DAYS = ["2026-10-01", "2026-10-02", "2026-10-03"] as const;
const day = fc.constantFrom(...DAYS);
const T0 = Date.parse("2026-10-01T06:00:00Z");

const change: fc.Arbitrary<Draft> = fc.oneof(
  fc.record({ type: fc.constant("file"), data: fc.record({ entry: id, thread: id }) }),
  fc.record({ type: fc.constant("unfile"), data: fc.record({ entry: id, thread: id }) }),
  fc.record({ type: fc.constantFrom("open", "delete", "restore"), data: fc.record({ entry: id }) }),
  fc.record({ type: fc.constant("resolve"), data: fc.record({ entry: id, outcome: fc.constant("done") }) }),
  fc.record({ type: fc.constant("edit"), data: fc.record({ entry: id, text: fc.constantFrom("x", "y") }) }),
  fc.record({ type: fc.constant("focus"), data: fc.record({ thread: id }) }),
  fc.record({ type: fc.constant("unfocus"), data: fc.record({ thread: id }) }),
  fc.record({ type: fc.constantFrom("commit", "decline", "uncommit"), data: fc.record({ entry: id, day }) }),
  fc.record({ type: fc.constant("restance"), data: fc.record({ entry: id, thread: id, stance: fc.constant(2) }) }),
  fc.record({ type: fc.constant("track"), data: fc.record({ on: fc.boolean() }) }),
  fc.record({
    type: fc.constant("pin"),
    data: fc.record({ entry: id, thread: fc.constant(null), until: fc.constant(null) }),
  }),
  fc.record({ type: fc.constant("schedule"), data: fc.record({ entry: id, opens: day }) }),
  fc.record({ type: fc.constant("mark"), data: fc.record({ entry: id, day, outcome: fc.constant("done") }) }),
  fc.record({
    type: fc.constant("create"),
    data: fc.record({ entry: fc.constantFrom("e", "f"), text: fc.constant("new") }),
  }),
);

/** Focus moving about, over days: switching, leaving, going idle (ended when you went away). */
const moving: fc.Arbitrary<Draft> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ type: fc.constant("focus" as const), data: fc.record({ thread: id }) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant("unfocus" as const), data: fc.record({ thread: id }) }) },
  { weight: 1, arbitrary: fc.record({ type: fc.constant("delete" as const), data: fc.record({ entry: id }) }) },
);

const creates: Draft[] = IDS.map((entry) => ({ type: "create", data: { entry, text: entry } }));

/** Events from one device, `step` apart (minutes), some going idle with an earlier `since`. */
function stamp(drafts: Draft[], device: string, steps: number[]): Ev[] {
  let t = T0;
  return drafts.map((d, i) => {
    t += (steps[i] ?? 0) * 60_000;
    const idle = d.type === "unfocus" && (steps[i] ?? 0) % 3 === 0;
    const data = idle ? { ...d.data, reason: "idle", since: new Date(t - 40 * 60_000).toISOString() } : d.data;
    return {
      id: `${device}${String(i).padStart(4, "0")}`,
      v: 1,
      at: new Date(t).toISOString(),
      actor: "you",
      device,
      ...d,
      data,
    } as Ev;
  });
}

const stream = (device: string, of: fc.Arbitrary<Draft>) =>
  fc
    .array(of, { maxLength: 25 })
    .chain((ds) =>
      fc
        .array(fc.integer({ min: 0, max: 400 }), { minLength: ds.length, maxLength: ds.length })
        .map((s) => stamp(ds, device, s)),
    );

const ids = (list: readonly { id: Id }[]) => list.map((e) => e.id);

function lists(m: Model) {
  const all = [...IDS, "e", "f"];
  return {
    threads: ids(m.threads()),
    stack: ids(m.stack()),
    unfiled: ids(m.unfiled()),
    members: all.map((t) => ids(m.members(t))),
  };
}

describe("kept lists", () => {
  it("are what a model built afresh from the same facts says, after every fact", () => {
    fc.assert(
      fc.property(stream("laptop", change), (evs) => {
        const all = [...stamp(creates, "seed", [0, 0, 0, 0]), ...evs];
        const m = new Model();
        all.forEach((e, i) => {
          lists(m); // asked before the fact, so a stale list would show
          m.apply(e);
          const fresh = new Model();
          for (const f of all.slice(0, i + 1)) fresh.apply(f);
          expect(lists(m)).toEqual(lists(fresh));
        });
      }),
    );
  });
});

describe("plans by entry", () => {
  it("has each entry's days and choices, as the days have them", () => {
    fc.assert(
      fc.property(stream("laptop", change), (evs) => {
        const t = new Timeline();
        t.add([...stamp(creates, "seed", [0, 0, 0, 0]), ...evs]);
        const { plans } = t.model;
        for (const entry of IDS) {
          const want = [...plans.days].flatMap(([d, items]) => (items.has(entry) ? [[d, items.get(entry)]] : []));
          expect([...plans.daysOf(entry)].sort()).toEqual(want.sort());
        }
      }),
    );
  });
});

/** The whole scan, as it was before visits were halved. */
function scanned(m: Model, thread: Id, d: string, now: number): number {
  const from = dayStart(d).getTime();
  const to = dayStart(addDays(d, 1)).getTime();
  const within = (v: Visit) =>
    Math.max(0, Math.min(to, v.end ? Date.parse(v.end) : now) - Math.max(from, Date.parse(v.start)));
  const ms = m.visits.filter((v) => v.thread === thread).reduce((sum, v) => sum + within(v), 0);
  return Math.floor(ms / 60_000);
}

/** Also, the long way: every thread in the order first visited, most time first. */
function scannedAlso(m: Model, d: string, now: number) {
  const threads = [...new Set(m.visits.map((v) => v.thread))];
  return threads
    .map((entry) => ({ entry, minutes: scanned(m, entry, d, now) }))
    .filter((a) => a.minutes >= 10 && m.plans.item(d, a.entry)?.choice !== "in" && !m.get(a.entry)?.deleted)
    .sort((a, b) => b.minutes - a.minutes);
}

describe("a day's focus minutes", () => {
  it("and Also are what scanning every visit finds, whatever order focus arrived in", () => {
    fc.assert(
      fc.property(stream("laptop", moving), stream("phone", moving), fc.nat(), (laptop, phone, cut) => {
        const t = new Timeline();
        t.add(stamp(creates, "seed", [0, 0, 0, 0]));
        const c = cut % (laptop.length + 1);
        t.add([...laptop.slice(c), ...phone]);
        t.add(laptop.slice(0, c)); // late: replayed
        const m = t.model;
        const now = Date.parse(t.events.at(-1)?.at ?? "") + 3_600_000;
        for (const d of [addDays(DAYS[0], -1), ...DAYS, dayOf(now)]) {
          for (const thread of IDS) expect(focusMinutes(m, thread, d, now)).toBe(scanned(m, thread, d, now));
          expect(alsoOn(m, d, now)).toEqual(scannedAlso(m, d, now));
        }
      }),
    );
  });
});
