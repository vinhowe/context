// Where attention was counted on a day, moment by moment (docs/the-model.md; W11, W12): seen
// beats vouched for. While a visit is open (the thread in the sidebar, while it has the keyboard)
// it has the clock alone, and so does a look (time on an app, looks.ts; a visit wins over one);
// otherwise the current tasks (started, a pedal, the box, a message to Claude) share it (W3). A
// row's stretches are where its thread was counted (ranOf).
import type { Id } from "./events";
import type { Model } from "./model";
import { minuteOf } from "./daytime";
import { addDays, dayStart } from "./plan";
import type { Stretch } from "./working";

/** A stretch of a day, in minutes of it (an open one, still going), and where attention was
 *  counted then: the threads (a task's name, or the visit's), and how many shared the clock (a task
 *  with no name shares it too, with no thread); or an app looked at (no thread: an app isn't one). */
export interface Piece {
  from: number;
  to?: number;
  threads: Id[];
  n: number;
  app?: string;
}

/** A task's, a visit's or a look's stretch within a day, in minutes of it. */
interface Within {
  thread?: Id;
  app?: string;
  from: number;
  to?: number;
}

/** A day's bounds (ms), its midnight, where its evening ends (a minute of it), and whether it's over. */
interface Bounds {
  begin: number;
  end: number;
  midnight: number;
  evening: number;
  over: boolean;
}

function boundsOf(m: Model, day: string, over: boolean): Bounds {
  return {
    begin: dayStart(day).getTime(),
    end: dayStart(addDays(day, 1)).getTime(),
    midnight: new Date(dayStart(day)).setHours(0, 0, 0, 0),
    evening: minuteOf(m.arrangement.divisionOn(day).end) ?? 22 * 60,
    over,
  };
}

/** A minute of the day a moment (ms) is. */
const minuteIn = (t: number, b: Bounds): number => Math.floor((t - b.midnight) / 60_000);

/** Where a stretch that's on a day ends there (a minute; none: still going). W8: when the day is
 *  `over`, one still going is left at the end of its evening. */
function endIn(to: number | undefined, from: number, b: Bounds): number | undefined {
  if (to !== undefined) return minuteIn(Math.min(to, b.end), b);
  return b.over ? Math.max(from, b.evening) : undefined;
}

/** A stretch (ms) within a day, in minutes of it, if it's on it at all. W8: one still going from an
 *  earlier day was left at the end of that day's evening, so it's not on this one. */
function clipped(thread: Id | undefined, s: { from: number; to?: number }, b: Bounds): Within[] {
  if (s.to === undefined && s.from < b.begin) return [];
  const from = Math.max(s.from, b.begin);
  if (from >= b.end || (s.to !== undefined && s.to <= from)) return [];
  const a = minuteIn(from, b);
  const z = endIn(s.to, a, b);
  if (z !== undefined && z <= a) return [];
  return [{ ...(thread === undefined ? {} : { thread }), from: a, ...(z === undefined ? {} : { to: z }) }];
}

/** The visits that count as seen: from the first time the sidebar gave up the keyboard on (an
 *  unfocus said so). Before that a visit lasted until the next focus, whatever you did meanwhile,
 *  and the focus was a task switch besides, so it's the tasks that say where you were. */
function seenVisits(m: Model, b: Bounds): Within[] {
  const first = m.visits.find((v) => v.how === "yield")?.end;
  if (first === undefined) return [];
  const begin = new Date(b.begin).toISOString();
  const end = new Date(b.end).toISOString();
  return m.visits
    .filter((v) => v.start >= first && v.start < end && (v.end === undefined || v.end > begin))
    .flatMap((v) => {
      const to = v.end === undefined ? undefined : Date.parse(v.end);
      return clipped(v.thread, { from: Date.parse(v.start), ...(to === undefined ? {} : { to }) }, b);
    });
}

/** Looks on a day (time on an app, seen); one still going is open. */
function seenLooks(m: Model, b: Bounds): Within[] {
  return m.looks
    .all()
    .flatMap((l) =>
      clipped(undefined, { from: l.from, ...(l.going ? {} : { to: l.to }) }, b).map((w) => ({ ...w, app: l.app })),
    );
}

/** Every task's stretches on a day, each with its name (none: not named yet). */
function taskStretches(m: Model, b: Bounds): Within[] {
  return m.tasks.list().flatMap((t) => m.tasks.stretchesOf(t.id).flatMap((s) => clipped(t.name, s, b)));
}

const covers = (s: Within, at: number): boolean => s.from <= at && (s.to === undefined || at < s.to);

/** Where attention was counted on a day, piece by piece, in order (`over`: the day has ended, W8). */
export function counted(m: Model, day: string, over = false): Piece[] {
  const b = boundsOf(m, day, over);
  const seen = [...seenVisits(m, b), ...seenLooks(m, b)]; // (a visit first: it wins over a look)
  const tasks = taskStretches(m, b);
  const all = [...seen, ...tasks];
  const cuts = [...new Set(all.flatMap((s) => (s.to === undefined ? [s.from] : [s.from, s.to])))].sort((x, y) => x - y);
  const out: Piece[] = [];
  cuts.forEach((from, i) => {
    const looking = seen.find((s) => covers(s, from)); // a visit, or a look
    const on = looking ? [looking] : tasks.filter((s) => covers(s, from));
    if (on.length === 0) return;
    const to = cuts[i + 1]; // (none: only what's still going covers the last cut)
    const threads = on.flatMap((s) => (s.thread === undefined ? [] : [s.thread]));
    const app = looking?.app;
    out.push({ from, ...(to === undefined ? {} : { to }), threads, n: on.length, ...(app ? { app } : {}) });
  });
  return out;
}

/** A row's stretches on a day, from where attention was counted (`pieces`, counted's): where its
 *  thread was, each with how many shared the clock then, if more than one (W3). */
export function stretchesIn(pieces: readonly Piece[], entry: Id): Stretch[] {
  const out: Stretch[] = [];
  for (const p of pieces) {
    if (!p.threads.includes(entry)) continue;
    const share = p.n > 1 ? p.n : undefined;
    const last = out.at(-1);
    if (last?.to === p.from && last.share === share) {
      if (p.to === undefined) delete last.to;
      else last.to = p.to;
    } else out.push({ from: p.from, ...(p.to === undefined ? {} : { to: p.to }), ...(share ? { share } : {}) });
  }
  return out;
}

/** W11: a row's stretches on a day (one row; for a whole day's, count once: dayrows.ts). */
export const ranOf = (m: Model, day: string, entry: Id, over = false): Stretch[] =>
  stretchesIn(counted(m, day, over), entry);
