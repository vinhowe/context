// Glance's sections, and the threads view's and the pins view's (outline.ts lays their rows out):
// what they're called, in what order, and which are about the days or are pins.
/** Glance's sections (glance.ts): the month's thread, the week's, yesterday's, the day's and the next two. */
export type DaySection = "month" | "week" | "yesterday" | "today" | "next" | "after";
/** The pins view's groups: due, then by the entry's stance, then the pins of
 *  finished threads. */
export type PinGroup =
  "due" | "overall" | "stance5" | "stance4" | "stance3" | "stance2" | "stance1" | "nostance" | "finished";
/** Glance's sections, then the threads view's, a thread's backlinks and the pins view's. */
export type Section = DaySection | "log" | "recent" | "areas" | "largest" | "unfiled" | "links" | PinGroup;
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
  "yesterday",
  "today",
  "next",
  "after",
  "log",
  "recent",
  "areas",
  "largest",
  "unfiled",
  "links",
  ...PIN_GROUP_ORDER,
];
export const PIN_GROUPS = new Set<Section | null>(PIN_GROUP_ORDER);
const DAY_SECTIONS = new Set<Section | null>(["month", "week", "yesterday", "today", "next", "after"]);
const DIRECTORY_SECTIONS = new Set<Section | null>(["recent", "areas", "largest"]);

export const isDaySection = (s: Section | null): s is DaySection => DAY_SECTIONS.has(s);
/** Thread-directory index sections in `gt` (`Recent`, `By area`, `Largest`), as opposed to outline logs. */
export const isDirectorySection = (s: Section | null): boolean => DIRECTORY_SECTIONS.has(s);
/** Rows that are pins (the pins view): each is its entry as filed in the thread it's pinned in,
 *  which is the row's context. */
export const isPinSection = (s: Section | null): boolean => PIN_GROUPS.has(s);
/** Rows that ask for something: settle, do, decide on, or look at again (a pin that's due).
 *  (Also is a record of what you did.) */
