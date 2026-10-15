// Names find, ids identify, for threads too (agreed with the user 2026-10-15; the phone and the
// gateway follow the same rule). A thread's name is like an entry's title: whatever was written,
// two may share it, and nothing is refused or renamed for it. Nothing stored refers to a thread by
// its name. Where a typed name becomes a thread, the whole name is compared, case and spacing
// aside: one live thread called that is it; several, and the choice is offered, each told apart by
// where it lives and when it was last active; none, as before. Where nothing can be offered (a
// task named by what was written), the most recently active is taken.
import { titleOf, type Entry, type Model } from "./model";

/** A name as compared: case and spacing aside. */
export const nameKey = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase();

const live = (e: Entry): boolean => !e.deleted && e.state !== "resolved";
const byActive = (a: Entry, b: Entry): number => (a.activeAt < b.activeAt ? 1 : a.activeAt > b.activeAt ? -1 : 0);

/** The live ones called `name`, of `among` (every thread unless said), the most recently active
 *  first. */
export function named(m: Model, name: string, among: readonly Entry[] = m.threads()): Entry[] {
  const key = nameKey(name);
  return among.filter((e) => live(e) && nameKey(titleOf(e)) === key).sort(byActive);
}

export type ByName = { one: Entry } | { several: Entry[] } | { none: true };

/** A typed name, as one of `among` (every thread unless said). */
export function byName(m: Model, name: string, among?: readonly Entry[]): ByName {
  const [first, ...more] = named(m, name, among);
  if (!first) return { none: true };
  return more.length ? { several: [first, ...more] } : { one: first };
}

/** Where it lives: the thread it was first filed into, of those still there. */
export function homeOf(m: Model, e: Entry): Entry | undefined {
  const first = [...e.filings.values()]
    .filter((f) => !m.get(f.thread)?.deleted)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))[0];
  return first ? m.get(first.thread) : undefined;
}

/** The names that more than one of these share: those that need telling apart. */
export function sharedNames(items: readonly Entry[]): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const e of items) {
    const key = nameKey(titleOf(e));
    if (seen.has(key)) twice.add(key);
    seen.add(key);
  }
  return twice;
}

const plural = (n: number, unit: string): string => `${String(n)} ${unit}${n === 1 ? "" : "s"} ago`;

/** How long ago, in words: just now, 5 minutes ago, 3 hours ago, 3 days ago, 6 weeks ago. */
export function agoWords(iso: string, now: number): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return plural(Math.floor(s / 60), "minute");
  if (s < 86400) return plural(Math.floor(s / 3600), "hour");
  if (s < 86400 * 14) return plural(Math.floor(s / 86400), "day");
  return plural(Math.floor(s / (86400 * 7)), "week");
}

/** What tells a thread from another of its name: "in Home, 3 days ago" (where it lives, if
 *  anywhere, then when it was last active). */
export function nameContext(m: Model, e: Entry, now: number): string {
  const home = homeOf(m, e);
  const when = agoWords(e.activeAt, now);
  return home ? `in ${titleOf(home)}, ${when}` : when;
}
