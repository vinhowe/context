// The shared code's cost, in Node: reading the log and replaying it, taking in an event, and each
// query Today and a thread derive per store revision (everything that reads `store.rev` runs again
// on every new event).
import type { Ev, Model } from "../../src/shared/model.ts";
import { pinsDue } from "../../src/shared/pins.ts";
import { fromYesterday } from "../../src/shared/yesterday.ts";
import { dayOf, planFor, suggestions } from "../../src/shared/plan.ts";
import { alsoOn } from "../../src/shared/record.ts";
import { Timeline } from "../../src/shared/timeline.ts";
import { areasIn } from "../../src/renderer/src/lib/areas.ts";
import { buildLayout, buildRows } from "../../src/renderer/src/lib/outline.ts";
import { pinGroups, stripPins } from "../../src/renderer/src/lib/pinview.ts";
import { dayParts, threadsTop, topSections, type DayAt } from "../../src/renderer/src/lib/today.ts";
import { rowPlansOf } from "../../src/renderer/src/lib/dayrowplans.ts";
import { stat, time, type Stat } from "./stats.ts";

function replayed(evs: Ev[]): Timeline {
  const t = new Timeline();
  t.add(evs);
  return t;
}

/** One more event: at the end (applied), or an hour back (replayed). */
function arriving(evs: Ev[], now: number, back: number): Ev {
  const last = evs.at(-1);
  if (!last) throw new Error("empty log");
  const at = new Date(now - back).toISOString();
  return {
    ...last,
    id: `ZZ${String(back)}${String(Math.random()).slice(2, 10)}`,
    at,
    type: "track",
    data: { on: true },
  };
}

/** Taking one event into a timeline that has the whole log (a fresh one each time). */
function taking(name: string, evs: Ev[], ev: Ev): Stat {
  const samples: number[] = [];
  for (let i = 0; i < 6; i++) {
    const t = replayed(evs);
    const start = performance.now();
    t.add([ev]);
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
    taking("event: late, replays", evs, arriving(evs, now, 3_600_000)),
  ];
}

function biggestThread(m: Model): string {
  const t = m.threads().reduce((a, b) => (b.members.size > a.members.size ? b : a));
  return t.id;
}

function todayQueries(m: Model, at: DayAt): Stat[] {
  const day = at.day;
  const parts = dayParts(m, at);
  const areas = areasIn(m, day);
  const top = [...topSections(m, parts, at).sections, ...threadsTop(m, at, areas).sections];
  const open = top.flatMap((s) => (s.section === "areas" ? s.entries.map((e) => `areas/${e.id}`) : []));
  return [
    time("model.threads()", () => m.threads()),
    time("model.unfiled()", () => m.unfiled()),
    time("plan: fromYesterday", () => fromYesterday(m, day)),
    time("plan: planFor", () => planFor(m, day)),
    time("record: alsoOn", () => alsoOn(m, day, at.now)),
    time("plan: suggestions", () => suggestions(m, day)),
    time("pins: pinsDue", () => pinsDue(m, day)),
    time("today: dayParts", () => dayParts(m, at)),
    time("today: areasIn", () => areasIn(m, day)),
    time("today: topSections", () => topSections(m, parts, at)),
    time("threads: threadsTop", () => threadsTop(m, at, areas)),
    time("today: rowPlansOf", () => rowPlansOf(m, parts, at)),
    time("pins: stripPins", () => stripPins(m, null, day)),
    time("pins: pinGroups", () => pinGroups(m, day)),
    time("outline: rows at Today", () => buildRows(m, undefined, top, [])),
    time("outline: rows at Today, every area open", () => buildRows(m, undefined, top, [...open, "areas/quiet"])),
  ];
}

function threadQueries(m: Model): Stat[] {
  const id = biggestThread(m);
  const t = m.get(id);
  const rows = buildRows(m, t, [], []);
  return [
    time("model.members (biggest)", () => m.members(id)),
    time("outline: thread rows", () => buildRows(m, t, [], [])),
    time("model.spansIn (biggest)", () => m.spansIn(id)),
    time("outline: thread layout", () => buildLayout(m.spansIn(id), rows)),
  ];
}

/** What Today works out again on every new fact: the model's lists, the day's parts, its
 *  sections and rows (one fact applied first, so nothing kept from before counts). */
function perRevision(evs: Ev[], m: Model, at: DayAt): Stat {
  const fact = arriving(evs, at.now, 0);
  let n = 0;
  return time("Today: every query, per new fact", () => {
    m.apply({ ...fact, id: `ZZREV${String(n++)}` });
    const parts = dayParts(m, at);
    const top = topSections(m, parts, at).sections;
    return [m.unfiled().length, rowPlansOf(m, parts, at), stripPins(m, null, at.day), buildRows(m, undefined, top, [])];
  });
}

export function queries(evs: Ev[], now: number): Stat[] {
  const m = replayed(evs).model;
  const at: DayAt = { day: dayOf(now), today: dayOf(now), now };
  return [...loading(evs, now), perRevision(evs, m, at), ...todayQueries(m, at), ...threadQueries(m)];
}
