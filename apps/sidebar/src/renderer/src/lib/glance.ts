// Collapsed glance, the strip's root (the user, 2026-11-18: "I want the default view on the panel
// to be collapsed glance"): the month's thread, the week's, the day's, the next day's and the one
// after, each a section that folds as vim's folds do, its heading saying how much is in it ("1 of
// 3 done", "2 lines", "nothing yet"). The week and the day are open when you arrive. Each row is
// its entry as filed in that thread, so the keys on a row act there (x, dd, J K, ww wm wd), and
// writing goes into the thread of the section you're in. gl opens the same five wide, as panes.
import { bufferName, bufferOf, queueOf, type Span } from "$shared/buffers";
import { linesOn } from "$shared/daythreads";
import type { Entry, Id, Model } from "$shared/model";
import { addDays } from "$shared/plan";
import type { DaySection, TopSection } from "./outline";
import { dayTitle } from "./plantext";

interface Part {
  section: DaySection;
  span: Span;
  /** Days after the one on screen. */
  after: number;
}

const PARTS: readonly Part[] = [
  { section: "month", span: "month", after: 0 },
  { section: "week", span: "week", after: 0 },
  { section: "today", span: "day", after: 0 },
  { section: "next", span: "day", after: 1 },
  { section: "after", span: "day", after: 2 },
];

/** Glance's sections, in order. */
export const GLANCE: readonly DaySection[] = PARTS.map((p) => p.section);

/** Closed until opened, each time you arrive (the user: "week and today" open). */
export const FOLDED_ON_ARRIVAL: readonly DaySection[] = ["month", "next", "after"];

/** Which thread a section is, for the day on screen: its span and its day. */
export function spotOf(section: DaySection, date: string): { span: Span; day: string } {
  const p = PARTS.find((x) => x.section === section) ?? { span: "day", after: 0 };
  return { span: p.span, day: addDays(date, p.after) };
}

const entriesOf = (m: Model, span: Span, day: string): Entry[] => [
  ...(span === "day" ? linesOn(m, day) : queueOf(m, span, day)),
];

/** Each section's entries, filed in its thread (made or not: none, then). */
export function glanceTop(m: Model, date: string): TopSection[] {
  return PARTS.map((p) => {
    const day = addDays(date, p.after);
    const thread = bufferOf(m, p.span, day)?.id ?? null;
    const entries = entriesOf(m, p.span, day);
    return { section: p.section, entries, threads: entries.map(() => thread) };
  });
}

/** What a heading says: the thread's name (the days near today by their nearness), and how much
 *  is in it. */
export interface Said {
  name: string;
  summary: string;
}

function nameOf(span: Span, day: string, today: string): string {
  const year = `, ${today.slice(0, 4)}`;
  if (span === "day") return dayTitle(day, today);
  const name = bufferName(span, day);
  return span === "week" ? name.replace(year, "") : name.replace(` ${today.slice(0, 4)}`, "");
}

function summaryOf(entries: readonly Entry[], done: (e: Entry) => boolean): string {
  const n = entries.length;
  const d = entries.filter(done).length;
  if (!n) return "nothing yet";
  return d ? `${String(d)} of ${String(n)} done` : `${String(n)} line${n === 1 ? "" : "s"}`;
}

/** Each section's heading, for the day on screen (`closed`: done in that thread). */
export function glanceSaid(
  m: Model,
  date: string,
  today: string,
  closed: (thread: Id, e: Entry) => boolean,
): Partial<Record<DaySection, Said>> {
  const said: Partial<Record<DaySection, Said>> = {};
  for (const p of PARTS) {
    const day = addDays(date, p.after);
    const thread = bufferOf(m, p.span, day)?.id;
    const done = (e: Entry): boolean => e.state === "resolved" || (!!thread && closed(thread, e));
    said[p.section] = { name: nameOf(p.span, day, today), summary: summaryOf(entriesOf(m, p.span, day), done) };
  }
  return said;
}
