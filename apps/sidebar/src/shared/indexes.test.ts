// Properties for what the projection keeps so that views stay fast (fast-check, over random
// histories): each shortcut must answer exactly what working it out the long way would.
// - Lists the model keeps between facts (threads, members, no thread) are the lists a model built
//   afresh gives.
// - The plans' days by entry are the days the plans have, the other way round.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Model, type Draft, type Ev, type Id } from "./model";
import { localModel, modelOf } from "$shared/livestore/local";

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
  fc.record({ type: fc.constantFrom("commit", "decline", "uncommit"), data: fc.record({ entry: id, day }) }),
  fc.record({ type: fc.constant("feel"), data: fc.record({ entry: id, stance: fc.constant(2) }) }),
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

const creates: Draft[] = IDS.map((entry) => ({ type: "create", data: { entry, text: entry } }));

/** Events from one device, `step` apart (minutes). */
function stamp(drafts: Draft[], device: string, steps: number[]): Ev[] {
  let t = T0;
  return drafts.map((d, i) => {
    t += (steps[i] ?? 0) * 60_000;
    return { id: `${device}${String(i).padStart(4, "0")}`, at: new Date(t).toISOString(), actor: "you", device, ...d };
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
    unfiled: ids(m.unfiled()),
    members: all.map((t) => ids(m.members(t))),
  };
}

describe("kept lists", () => {
  it("are what a model built afresh from the same facts says, after every fact", () => {
    fc.assert(
      fc.property(stream("laptop", change), (evs) => {
        const all = [...stamp(creates, "seed", [0, 0, 0, 0]), ...evs];
        const m = localModel();
        all.forEach((e, i) => {
          lists(m); // asked before the fact, so a stale list would show
          m.apply(e);
          const fresh = localModel();
          for (const f of all.slice(0, i + 1)) fresh.apply(f);
          expect(lists(m)).toEqual(lists(fresh));
        });
      }),
    );
  }, 20_000);
});

describe("plans by entry", () => {
  it("has each entry's days and choices, as the days have them", () => {
    fc.assert(
      fc.property(stream("laptop", change), (evs) => {
        const { plans } = modelOf([...stamp(creates, "seed", [0, 0, 0, 0]), ...evs]);
        for (const entry of IDS) {
          const want = [...plans.days].flatMap(([d, items]) =>
            items.has(entry) ? [[d, items.get(entry)] as const] : [],
          );
          expect([...plans.daysOf(entry)].sort(([a], [b]) => a.localeCompare(b))).toEqual(
            want.sort(([a], [b]) => a.localeCompare(b)),
          );
        }
      }),
    );
  });
});
