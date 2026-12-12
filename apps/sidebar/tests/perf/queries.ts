// The shared code's cost, in Node: reading the log and replaying it, taking in an event, and each
// query Today and a thread derive per store revision (everything that reads `store.rev` runs again
// on every new event).
import type { Ev, Model } from "../../src/shared/model.ts";
import { pinsDue } from "../../src/shared/pins.ts";
import { linesOn } from "../../src/shared/daythreads.ts";
import { dayOf } from "../../src/shared/plan.ts";
import { modelOf } from "../../src/shared/model.ts";
import { areasIn } from "../../src/renderer/src/lib/areas.ts";
import { buildLayout, buildRows } from "../../src/renderer/src/lib/outline.ts";
import { pinGroups, stripPins } from "../../src/renderer/src/lib/pinview.ts";
import { UNMASKED } from "../../src/renderer/src/lib/refchips.ts";
import { logOf, threadsTop, type DayAt } from "../../src/renderer/src/lib/today.ts";
import { stat, time, type Stat } from "./stats.ts";

const replayed = (evs: Ev[]): Model => modelOf(evs);

/** One more event, at the end. */
function arriving(evs: Ev[], now: number, back: number): Ev {
  const last = evs.at(-1);
  if (!last) throw new Error("empty log");
  const at = new Date(now - back).toISOString();
  return {
    ...last,
    id: `ZZ${String(back)}${String(Math.random()).slice(2, 10)}`,
    at,
    type: "feel",
    data: { entry: last.id, stance: null },
  };
}

/** Taking one event into a model that has the whole log (a fresh one each time). */
function taking(name: string, evs: Ev[], ev: Ev): Stat {
  const samples: number[] = [];
  for (let i = 0; i < 6; i++) {
    const m = replayed(evs);
    const start = performance.now();
    m.apply(ev);
    samples.push(performance.now() - start);
  }
  return stat(name, samples.slice(1));
}

function loading(evs: Ev[], now: number): Stat[] {
  const jsonl = evs.map((e) => JSON.stringify(e)).join("\n");
  return [
    time("log: parse JSONL", () => jsonl.split("\n").map((l) => JSON.parse(l) as unknown), 5),
    time("log: structured clone (IPC)", () => structuredClone(evs), 5),
    time("log: replay", () => replayed(evs), 5),
    taking("event: apply at the end", evs, arriving(evs, now, 0)),
  ];
}

function biggestThread(m: Model): string {
  const t = m.threads().reduce((a, b) => (b.members.size > a.members.size ? b : a));
  return t.id;
}

function todayQueries(m: Model, at: DayAt): Stat[] {
  const day = at.day;
  const areas = areasIn(m, day);
  const top = threadsTop(m, at, areas).sections;
  const open = top.flatMap((s) => (s.section === "areas" ? s.entries.map((e) => `areas/${e.id}`) : []));
  return [
    time("model.threads()", () => m.threads()),
    time("model.unfiled()", () => m.unfiled()),
    time("day: linesOn", () => linesOn(m, day)),
    time("day: logOf", () => logOf(m, day)),
    time("pins: pinsDue", () => pinsDue(m, day)),
    time("today: areasIn", () => areasIn(m, day)),
    time("threads: threadsTop", () => threadsTop(m, at, areas)),
    time("pins: stripPins", () => stripPins(m, null, day, UNMASKED)),
    time("pins: pinGroups", () => pinGroups(m, day)),
    time("outline: rows in the threads view", () => buildRows(m, undefined, top, [])),
    time("outline: rows in the threads view, every area open", () =>
      buildRows(m, undefined, top, [...open, "areas/quiet"]),
    ),
  ];
}

function threadQueries(m: Model): Stat[] {
  const id = biggestThread(m);
  const t = m.get(id);
  const rows = buildRows(m, t, [], []);
  return [
    time("model.members (biggest)", () => m.members(id)),
    time("outline: thread rows", () => buildRows(m, t, [], [])),
    time("outline: thread layout", () => buildLayout(rows)),
  ];
}

/** What Today works out again on every new fact: the model's lists, the day's lines and its log
 *  (one fact applied first, so nothing kept from before counts). */
function perRevision(evs: Ev[], m: Model, at: DayAt): Stat {
  const fact = arriving(evs, at.now, 0);
  let n = 0;
  return time("Today: every query, per new fact", () => {
    m.apply({ ...fact, id: `ZZREV${String(n++)}` });
    return [m.unfiled().length, linesOn(m, at.day), logOf(m, at.day), stripPins(m, null, at.day, UNMASKED)];
  });
}

export function queries(evs: Ev[], now: number): Stat[] {
  const m = replayed(evs);
  const at: DayAt = { day: dayOf(now), today: dayOf(now), now };
  return [...loading(evs, now), perRevision(evs, m, at), ...todayQueries(m, at), ...threadQueries(m)];
}
