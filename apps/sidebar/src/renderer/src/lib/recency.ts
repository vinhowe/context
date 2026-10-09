// When each thread last had your attention, worked out from facts the log already keeps (no fact
// of its own): you were focused in it, wrote or edited an entry in it (or the thread itself), it
// was on a day's plan, or something was pinned there. Today's Recent is the threads with the
// latest of it, ignoring structure; By area orders and quiets areas by it (areas.ts).
import { isThread, type Entry, type Id, type Model, type Visit } from "$shared/model";
import { pinsAll } from "$shared/pins";
import { dayStart } from "$shared/plan";

/** Recent: the threads with activity in the last RECENT_DAYS days, most recent first; at least
 *  RECENT_MIN (topped up with the most recently active), at most RECENT_MAX (the rest stay in By
 *  area). */
const RECENT_DAYS = 7;
export const RECENT_MIN = 5;
export const RECENT_MAX = 15;
/** An area with no activity, in it or anywhere inside it, for this many days is quiet: it folds
 *  into one line at the end of By area. */
export const QUIET_DAYS = 60;

const DAY_MS = 24 * 60 * 60_000;
/** A visit still going: later than any moment (times are ISO strings, compared as written). */
const NOW = "~";

/** The moment `days` days before `now`, as the times are written. */
export const daysBefore = (now: number, days: number): string => new Date(now - days * DAY_MS).toISOString();

/** When each live, unfinished thread last had your attention (an ISO time; "~": you're in it
 *  now). A day's plan counts from when it was made, and from the start of the day it was for
 *  once that day has come (a mark is on that day). */
export function activityOf(m: Model, today: string): Map<Id, string> {
  const out = new Map<Id, string>();
  for (const t of m.threads()) if (t.state !== "resolved") out.set(t.id, t.activeAt);
  const bump = (id: Id, at: string): void => {
    const was = out.get(id);
    if (was !== undefined && at > was) out.set(id, at);
  };
  for (const [thread, end] of lastVisits(m)) bump(thread, end);
  edited(m, bump);
  planned(m, today, [...out.keys()], bump);
  for (const p of pinsAll(m)) if (p.thread) bump(p.thread, p.since);
  return out;
}

type Bump = (thread: Id, at: string) => void;

/** Entries edited in a thread. (Writing one is already the thread's own activity: an entry is
 *  filed after it's made, and filing is. A thread filed in it is too. So only edits add to it.) */
function edited(m: Model, bump: Bump): void {
  for (const e of m.entries.values()) {
    if (e.versions < 2 || e.deleted || isThread(e)) continue;
    for (const thread of e.filings.keys()) bump(thread, e.activeAt);
  }
}

/** When each thread's latest visit ended ("~": it hasn't), kept per model and taken in as visits
 *  are added: they're only ever added, in time order, and only the last one ever ends later. */
const visitEnds = new WeakMap<Model, { seen: number; ends: Map<Id, string> }>();

function lastVisits(m: Model): ReadonlyMap<Id, string> {
  let kept = visitEnds.get(m);
  if (!kept) visitEnds.set(m, (kept = { seen: 0, ends: new Map() }));
  const { visits } = m;
  for (let i = Math.max(0, kept.seen - 1); i < visits.length; i++) {
    const v: Visit | undefined = visits[i];
    if (v) kept.ends.set(v.thread, v.end ?? NOW);
  }
  kept.seen = visits.length;
  return kept.ends;
}

/** On a day's plan: when it was chosen, and the day itself once it has come. */
function planned(m: Model, today: string, threads: Id[], bump: Bump): void {
  for (const id of threads) {
    let since = "";
    let last = "";
    for (const [day, item] of m.plans.daysOf(id)) {
      if (item.choice !== "in") continue;
      if (item.since > since) since = item.since;
      if (day <= today && day > last) last = day;
    }
    bump(id, since);
    if (last) bump(id, dayStart(last).toISOString());
  }
}

/** Most recent first by `latest` (ties: oldest made first, so the order holds still). */
export const newestFirst =
  (latest: (id: Id) => string) =>
  (a: Entry, b: Entry): number => {
    const x = latest(a.id);
    const y = latest(b.id);
    return x < y ? 1 : x > y ? -1 : a.id < b.id ? -1 : 1;
  };

/** Today's Recent, of the `threads` it may show: by attention, ignoring structure (`most`: as many
 *  as that, the most recently active first, whenever they were). */
export function recentOf(
  threads: readonly Entry[],
  activity: ReadonlyMap<Id, string>,
  now: number,
  most?: number,
): Entry[] {
  const latest = (id: Id): string => activity.get(id) ?? "";
  const sorted = [...threads].sort(newestFirst(latest));
  const since = daysBefore(now, RECENT_DAYS);
  const lately = sorted.filter((t) => latest(t.id) >= since).length;
  return sorted.slice(0, most ?? Math.max(RECENT_MIN, Math.min(RECENT_MAX, lately)));
}

/** Recent's shape: a thread with one parent, itself in Recent, shows under it (and that one under
 *  its own, and so on), the parent once, where the newest of them shows; a thread with several
 *  parents, or none in Recent, stays at the top. Where parents loop, none of the loop nests. The
 *  top threads and, for each thread, those under it, by the newest of each one's own. */
export function nestRecent(
  recent: readonly Entry[],
  parents: (id: Id) => readonly Id[],
): { tops: Entry[]; under: Map<Id, Entry[]> } {
  const index = new Map(recent.map((t, i) => [t.id, i]));
  const up = (id: Id): Id | undefined => {
    const ps = parents(id);
    return ps.length === 1 && ps[0] !== undefined && index.has(ps[0]) ? ps[0] : undefined;
  };
  /** Its one parent in Recent, unless the parents above it lead back to it. */
  const nestsIn = (id: Id): Id | undefined => {
    const p = up(id);
    for (let at = p, n = 0; at !== undefined && n <= recent.length; at = up(at), n++) if (at === id) return undefined;
    return p;
  };
  const under = new Map<Id, Entry[]>();
  const tops: Entry[] = [];
  for (const t of recent) {
    const p = nestsIn(t.id);
    if (p) under.set(p, [...(under.get(p) ?? []), t]);
    else tops.push(t);
  }
  const rank = (t: Entry): number => Math.min(index.get(t.id) ?? 0, ...(under.get(t.id) ?? []).map(rank));
  const byNewest = (a: Entry, b: Entry): number => rank(a) - rank(b);
  for (const kids of under.values()) kids.sort(byNewest);
  return { tops: tops.sort(byNewest), under };
}
