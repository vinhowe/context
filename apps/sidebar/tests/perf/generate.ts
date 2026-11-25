// A log that looks like long use, for measuring: threads made as life goes on (some inside
// others, a few used far more than the rest, so some hold hundreds of entries), the day's thread
// most mornings with a few lines on it, settled most evenings, writing moving between threads,
// things put off, pins made, renewed and let go. Seeded, so every run makes the same log.
//
//   node tests/perf/generate.ts [realistic|heavy] > log.jsonl    (or import generate())
import type { Ev, Id } from "../../src/shared/events.ts";
import { addDays, dayOf, dayStart } from "../../src/shared/plan.ts";
import { words } from "./random.ts";
import { World } from "./world.ts";

export interface Shape {
  days: number;
  /** About how many entries are written a day, and how many times focus moves. */
  entries: number;
  visits: number;
  /** Chance of a new thread on a day. */
  newThread: number;
}

/** About a year of use (~200 threads, ~10k entries, ~4k visits), and a heavier, longer one. */
export const SHAPES: Record<"realistic" | "heavy", Shape> = {
  realistic: { days: 365, entries: 28, visits: 12, newThread: 0.55 },
  heavy: { days: 600, entries: 30, visits: 16, newThread: 0.6 },
};

/** The day's thread (docs/day-threads.md), with these on it, and now and then a note of its own. */
function dayThread(w: World, day: string, lines: Iterable<Id>): void {
  const thread = w.newId();
  w.emit("create", { entry: thread, text: day });
  w.emit("buffer", { thread, span: "day", of: day });
  for (const entry of lines) w.emit("file", { entry, thread });
  if (w.r.chance(0.3)) {
    const note = w.newId();
    w.emit("create", { entry: note, text: words(w.r, w.r.int(3, 7)) });
    w.emit("file", { entry: note, thread });
  }
}

/** The morning: maybe a new thread, then the day's thread with two to four pursuits on it (most
 *  days, and always the last: the one measured). */
function morning(w: World, day: string, shape: Shape, last: boolean): Id[] {
  if (!w.threads.length || w.r.chance(shape.newThread)) w.newThread();
  const pursuits = [...w.pursuits];
  if (!pursuits.length || (w.r.chance(0.15) && !last)) return [];
  const plan = new Set(Array.from({ length: w.r.int(2, 4) }, () => w.r.skewed(pursuits, 1.5)));
  dayThread(w, day, plan);
  return [...plan];
}

/** The day itself: focus moving between threads (planned ones more), writing as it goes. */
function sittings(w: World, plan: Id[], shape: Shape): void {
  const perVisit = shape.entries / shape.visits;
  for (let v = 0; v < shape.visits && !w.done; v++) {
    const thread = plan.length && w.r.chance(0.5) ? w.r.pick(plan) : w.r.skewed(w.threads);
    if (thread) w.focus(thread);
    const n = w.r.int(0, Math.round(perVisit * 2));
    for (let i = 0; i < n; i++) {
      w.write();
      w.wait(4);
    }
    if (w.r.chance(0.15)) w.leave();
    w.wait(25);
  }
}

/** Pins: made in a thread for a week (some overall, a few always), renewed, or let go. */
function pinning(w: World, day: string): void {
  if (w.r.chance(0.3)) {
    const f = w.filed();
    const overall = w.r.chance(0.15);
    const until = w.r.chance(0.1) ? null : addDays(day, w.r.pick([3, 7, 7, 14]));
    if (f) {
      w.emit("pin", { entry: f.entry, thread: overall ? null : f.thread, until });
      w.pins.push({ entry: f.entry, thread: overall ? null : f.thread });
    }
  }
  const pin = w.pins.length && w.r.chance(0.25) ? w.r.pick(w.pins) : undefined;
  if (!pin) return;
  if (w.r.chance(0.5)) w.emit("pin", { ...pin, until: addDays(day, 7) });
  else {
    w.emit("unpin", pin);
    w.pins.splice(w.pins.indexOf(pin), 1);
  }
}

/** The evening: most of the plan settled, things put off, now and then a thread finished. */
function evening(w: World, day: string, plan: Id[]): void {
  for (const entry of plan)
    if (w.r.chance(0.8)) w.emit("mark", { entry, day, outcome: w.r.chance(0.75) ? "done" : "skipped" });
  const pursuits = [...w.pursuits];
  if (pursuits.length && w.r.chance(0.4))
    w.emit("schedule", { entry: w.r.pick(pursuits), opens: addDays(day, w.r.int(1, 14)) });
  if (pursuits.length > 25 && w.r.chance(0.3)) w.resolve(w.r.pick(pursuits));
  pinning(w, day);
  if (w.r.chance(0.02)) {
    const f = w.filed();
    if (f) w.emit("delete", { entry: f.entry });
  }
  w.leave();
}

/** The log of `shape`'s days, ending a minute or so before `now` (at Today, in no thread). */
export function generate(shape: Shape, now: number, seed = 1): Ev[] {
  const first = addDays(dayOf(now), -shape.days);
  const w = new World(seed, dayStart(first).getTime(), now - 60_000);
  for (let d = 0; d <= shape.days && !w.done; d++) {
    const day = addDays(first, d);
    w.t = Math.max(w.t, dayStart(day).getTime() + 4 * 3_600_000); // 8am
    const plan = morning(w, day, shape, d === shape.days);
    sittings(w, plan, shape);
    evening(w, day, plan);
  }
  // And then you left, so it opens at Today.
  w.t = Math.min(w.t, w.end);
  w.end += 50_000;
  w.leave();
  return w.evs;
}

if (import.meta.main) {
  const name = process.argv[2] === "heavy" ? "heavy" : "realistic";
  for (const e of generate(SHAPES[name], Date.now())) process.stdout.write(JSON.stringify(e) + "\n");
}
