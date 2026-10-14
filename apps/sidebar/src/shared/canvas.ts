// Canvas (docs/canvas.md): what the school's Canvas says of your items, in its own words (the
// `canvas` facts, written by the Canvas sync alone), which of them you've taken up as entries of
// your own (`take`), and which courses are muted. Canvas's word informs and never plans: nothing
// here puts anything on a day, puts it off or says it's done. When an item is due, what asks, and a
// plan that no longer fits it, are due.ts's (and duesoon.ts's, at Today and in C).
import type { Envelope, EventData, Id } from "./events";
import type { Entry, Model } from "./model";

/** How far ahead the Canvas sync reads: the same for every course. */
export const LEAD_DAYS = 14;

/** What Canvas says of an item, as of its latest fact. */
export type CanvasItem = EventData["canvas"];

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

  /** Every entry taken up from an item (not a course's thread). */
  takenEntries(): Id[] {
    return [...this.takenAs].filter(([, item]) => !item.startsWith("course-")).map(([entry]) => entry);
  }

  /** The Canvas item this entry stands for. */
  itemOf(entry: Id): CanvasItem | undefined {
    const item = this.takenAs.get(entry);
    return item === undefined ? undefined : this.items.get(item);
  }

  /** The course an entry is from: an item's, or a course's own thread's. */
  courseOf(entry: Id): string | undefined {
    const item = this.takenAs.get(entry);
    if (item?.startsWith("course-")) return item.slice("course-".length);
    return item === undefined ? undefined : this.items.get(item)?.course;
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

/** A course as the line for it calls it: its code ("CS 401"), not its whole name. */
export function courseShort(i: CanvasItem): string {
  const code = i.courseName.split(":")[0]?.trim() ?? "";
  return code.length > 0 ? code : i.courseName;
}
