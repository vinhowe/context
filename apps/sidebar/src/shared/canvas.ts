// Canvas (docs/canvas.md): what the school's Canvas says of your items, in its own words (the
// `canvas` facts, written by the Canvas sync alone), which of them you've taken up as entries of
// your own (`take`), and which courses are muted. Canvas's word informs and never plans: nothing
// here puts anything on a day, puts it off or says it's done. What's coming up, and a plan that
// no longer fits a due date, are worked out when asked.
import type { Envelope, EventData, Id } from "./events";
import type { Entry, Model } from "./model";
import { addDays, dayOf, waitingUntil } from "./plan";

/** What Canvas says of an item, as of its latest fact. */
export type CanvasItem = EventData["canvas"];

/** How far ahead what's coming up looks: the same for every course. */
export const LEAD_DAYS = 14;

export class Canvas {
  /** Every item, as Canvas last said it. */
  readonly items = new Map<string, CanvasItem>();
  /** Item (or "course-…") → the entry you took it up as, and back. */
  private readonly taken = new Map<string, Id>();
  private readonly takenAs = new Map<Id, string>();
  private readonly muted = new Set<string>();
  /** How many times Canvas has spoken of each item. */
  private readonly told = new Map<string, number>();

  say({ data }: Envelope<"canvas">): void {
    this.items.set(data.item, data);
    this.told.set(data.item, this.timesSaid(data.item) + 1);
  }

  timesSaid(item: string): number {
    return this.told.get(item) ?? 0;
  }

  /** The latest take stands (its entry deleted, by undo or D, an item is untaken again). */
  take({ data }: Envelope<"take">): void {
    this.taken.set(data.item, data.entry);
    this.takenAs.set(data.entry, data.item);
  }

  mute({ data }: Envelope<"mute">): void {
    if (data.on) this.muted.add(data.course);
    else this.muted.delete(data.course);
  }

  /** The entry you took this item (or "course-…") up as, if it's still there. */
  entryOf(m: Model, item: string): Entry | undefined {
    const e = m.get(this.taken.get(item));
    return e && !e.deleted ? e : undefined;
  }

  /** The Canvas item this entry stands for. */
  itemOf(entry: Id): CanvasItem | undefined {
    const item = this.takenAs.get(entry);
    return item === undefined ? undefined : this.items.get(item);
  }

  isMuted(course: string): boolean {
    return this.muted.has(course);
  }
}

export const CANVAS_APPLY: {
  canvas: (m: Model, ev: Envelope<"canvas">) => void;
  take: (m: Model, ev: Envelope<"take">) => void;
  mute: (m: Model, ev: Envelope<"mute">) => void;
} = {
  canvas: (m, ev) => {
    m.canvas.say(ev);
  },
  take: (m, ev) => {
    m.canvas.take(ev);
  },
  mute: (m, ev) => {
    m.canvas.mute(ev);
  },
};

/** The day an item is due (a day starts at 4am, so 11:59pm is that day). */
const dueDay = (i: CanvasItem): string | undefined => (i.due ? dayOf(Date.parse(i.due)) : undefined);

/** A course as the line for it calls it: its code ("CS 401"), not its whole name. */
export function courseShort(i: CanvasItem): string {
  const code = i.courseName.split(":")[0]?.trim() ?? "";
  return code.length > 0 ? code : i.courseName;
}

/** One course's items coming up. */
export interface Coming {
  course: string;
  items: CanvasItem[];
}

/** Still yours to do: on Canvas, not submitted, and not done here. */
const open = (m: Model, i: CanvasItem): boolean => {
  if (i.gone || i.submitted) return false;
  const e = m.canvas.entryOf(m, i.item);
  if (!e) return true;
  // (Done on any day is done: an item is one piece of work, not a habit.)
  return e.state !== "resolved" && ![...m.plans.daysOf(e.id).values()].some((d) => d.outcome === "done");
};

/** What's due from `today` through the next LEAD_DAYS, by course (courses muted aside), each
 *  course's items by when they're due, the soonest course first. */
export function comingUp(m: Model, today: string): Coming[] {
  const last = addDays(today, LEAD_DAYS);
  const byCourse = new Map<string, CanvasItem[]>();
  for (const i of m.canvas.items.values()) {
    const day = dueDay(i);
    if (!day || day < today || day > last || !open(m, i) || m.canvas.isMuted(i.course)) continue;
    byCourse.set(i.course, [...(byCourse.get(i.course) ?? []), i]);
  }
  const soonest = (items: CanvasItem[]): string => items[0]?.due ?? "";
  return [...byCourse]
    .map(([course, items]) => ({ course, items: items.sort((a, b) => (a.due ?? "").localeCompare(b.due ?? "")) }))
    .sort((a, b) => soonest(a.items).localeCompare(soonest(b.items)));
}

/** An entry taken up from Canvas whose plan no longer fits its due date: planned for a later day
 *  (and not done), or put off until after it. The due day, if so. */
export function pastDue(m: Model, entry: Id, today: string): string | undefined {
  const item = m.canvas.itemOf(entry);
  const due = item && open(m, item) ? dueDay(item) : undefined;
  if (!due) return undefined;
  const later = [...m.plans.daysOf(entry)].some(([day, i]) => day > due && i.choice === "in" && !i.outcome);
  const until = waitingUntil(m, entry, today);
  return later || (until !== undefined && until > due) ? due : undefined;
}
