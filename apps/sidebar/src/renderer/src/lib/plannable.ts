// What C's finder lists to plan (planpicker.ts), and what :today plans by its name, in this
// order: what needs a start (Canvas's, docs/due.md), what's due soon, what was put off until
// today, what's been on the plan in the last two weeks (the latest day first), what's unsorted
// (in no thread, from the last week), then the threads, most recently in first. Each says why it's
// there; Today's choosing line counts them. Not what's finished, a break or a habit (a habit asks
// for itself), nor what's out of sight (private), nor a thread kept out of planning (+).
import { isBreak, addDays, suggestions } from "$shared/plan";
import { titleOf, type Entry, type Id, type Model } from "$shared/model";
import { dayName } from "$shared/when";
import { standingFor } from "./canvasview";
import { dueSoon, needsStart } from "./duesoon";
import { store } from "./store.svelte";
import { unsortedOf } from "./unsorted";
import { view } from "./view.svelte";

/** How far back a day's plan offers its rows again. */
const BACK_DAYS = 14;

function plannedLately(m: Model, day: string): Id[] {
  const out: Id[] = [];
  for (let back = 1; back <= BACK_DAYS; back++)
    for (const [id, item] of m.plans.days.get(addDays(day, -back)) ?? [])
      if (item.choice === "in" && !item.habit && !item.app) out.push(id);
  return out;
}

/** Each kind, how many: what Today's choosing line says. */
interface PoolCounts {
  start: number;
  soon: number;
  up: number;
  lately: number;
  unsorted: number;
}

export interface Pool {
  entries: Entry[];
  /** Why some are there: "needs a start, due Thu", "due Thu, starting Mon", "unsorted". */
  why: Map<Id, string>;
  counts: PoolCounts;
  /** When each due one is due (C's ⌥↵ starts :due on it). */
  due: Map<Id, string>;
}

interface Group {
  kind: keyof PoolCounts | "threads";
  rows: { entry: Entry; why?: string; due?: string }[];
}

function groupsOf(m: Model, day: string): Group[] {
  const today = view.today;
  const get = (id: Id): Entry[] => {
    const e = m.get(id);
    return e ? [e] : [];
  };
  const name = (d: string): string => dayName(d, today);
  return [
    {
      kind: "start",
      rows: needsStart(m, today).map((r) => ({
        ...r,
        why: [`needs a start, due ${name(r.due)}`, r.course].join(", "),
      })),
    },
    {
      kind: "soon",
      rows: dueSoon(m, today).map((r) => ({ ...r, why: `due ${name(r.due)}, starting ${name(r.start)}` })),
    },
    { kind: "up", rows: suggestions(m, day).flatMap((s) => get(s.entry).map((entry) => ({ entry, why: "up today" }))) },
    { kind: "lately", rows: plannedLately(m, day).flatMap((id) => get(id).map((entry) => ({ entry }))) },
    { kind: "unsorted", rows: unsortedOf(m, Date.now()).map((entry) => ({ entry, why: "unsorted" })) },
    { kind: "threads", rows: view.topThreads.map((entry) => ({ entry })) },
  ];
}

/** Offered: not finished, a break, private or nameless; something standing in for Canvas's, only
 *  to offer. */
function offerable(m: Model, e: Entry, onDay: boolean): boolean {
  if (standingFor(e.id) !== undefined) return !onDay;
  // (Kept out of planning, +: not offered, but still planned when named with :today.)
  if (e.state === "closed" && !onDay) return false;
  return !e.deleted && e.state !== "resolved" && !view.hidden.has(e.id) && !isBreak(m, e.id) && !!titleOf(e).trim();
}

function add(pool: Pool, kind: Group["kind"], r: Group["rows"][number]): void {
  pool.entries.push(r.entry);
  if (r.why) pool.why.set(r.entry.id, r.why);
  if (r.due) pool.due.set(r.entry.id, r.due);
  if (kind !== "threads") pool.counts[kind]++;
}

/** What can be planned on `day`, with what's on it already (`onDay`: to plan again by name, not
 *  to offer; and then only entries, nothing standing in for Canvas's). */
export function plannable(day: string, { onDay = false } = {}): Pool {
  const m = store.model;
  const seen = new Set<Id>();
  const counts = { start: 0, soon: 0, up: 0, lately: 0, unsorted: 0 };
  const pool: Pool = { entries: [], why: new Map(), due: new Map(), counts };
  for (const g of groupsOf(m, day))
    for (const r of g.rows) {
      const id = r.entry.id;
      const onIt = !onDay && m.plans.item(day, id)?.choice === "in";
      if (seen.has(id) || onIt || !offerable(m, r.entry, onDay)) continue;
      seen.add(id);
      add(pool, g.kind, r);
    }
  return pool;
}
