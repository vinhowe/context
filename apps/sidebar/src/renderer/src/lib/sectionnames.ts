// Glance's sections, and the threads view's and the pins view's (outline.ts lays their rows out):
// what they're called, in what order, and which are about the days or are pins.
import { claude } from "./claudecopy";
/** Glance's sections (glance.ts): the month's thread, the week's, the day's and the next two. */
export type DaySection = "month" | "week" | "today" | "next" | "after";
/** The pins view's groups: due, then by the entry's stance, then the pins of
 *  finished threads. */
export type PinGroup =
  "due" | "overall" | "stance5" | "stance4" | "stance3" | "stance2" | "stance1" | "nostance" | "finished";
/** Glance's sections, then the threads view's, a thread's backlinks and the pins view's. */
export type Section = DaySection | "log" | "recent" | "areas" | "unfiled" | "links" | PinGroup;
const PIN_GROUP_ORDER: PinGroup[] = [
  "due",
  "overall",
  "stance5",
  "stance4",
  "stance3",
  "stance2",
  "stance1",
  "nostance",
  "finished",
];
export const SECTIONS: Section[] = [
  "month",
  "week",
  "today",
  "next",
  "after",
  "log",
  "recent",
  "areas",
  "unfiled",
  "links",
  ...PIN_GROUP_ORDER,
];
export const PIN_GROUPS = new Set<Section | null>(PIN_GROUP_ORDER);
const DAY_SECTIONS = new Set<Section | null>(["month", "week", "today", "next", "after"]);

export const SECTION_NAMES: Record<Section, string> = {
  month: "This month",
  week: "This week",
  today: "Today",
  next: "Tomorrow",
  after: "The day after",
  log: "Log",
  recent: "Recent",
  areas: "By area",
  unfiled: "No thread",
  links: claude("Linked from"),
  due: "Due",
  overall: "Overall",
  stance5: "Stance 5",
  stance4: "Stance 4",
  stance3: "Stance 3",
  stance2: "Stance 2",
  stance1: "Stance 1",
  nostance: "No stance",
  finished: "Finished threads",
};

export const isDaySection = (s: Section | null): s is DaySection => DAY_SECTIONS.has(s);
/** Rows that are pins (the pins view): each is its entry as filed in the thread it's pinned in,
 *  which is the row's context. */
export const isPinSection = (s: Section | null): boolean => PIN_GROUPS.has(s);
/** Rows that ask for something: settle, do, decide on, or look at again (a pin that's due).
 *  (Also is a record of what you did.) */
