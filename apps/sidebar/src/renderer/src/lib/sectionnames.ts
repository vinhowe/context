// Today's sections, and the threads view's and the pins view's (outline.ts lays their rows out):
// what they're called, in what order, and which are about the day or are pins.
/** The sections about the day, whose rows show how it's going. */
export type DaySection = "month" | "week" | "plan" | "yesterday" | "starting" | "done" | "also" | "suggested";
/** The pins view's groups: due, then by the entry's stance, then the pins of
 *  finished threads. */
export type PinGroup =
  "due" | "overall" | "stance5" | "stance4" | "stance3" | "stance2" | "stance1" | "nostance" | "finished";
/** Today's sections, in the order they're shown (any day shows some of them; pins that are due,
 *  only today), then the pins view's groups. */
/** Today's sections, then the threads view's and the pins view's. */
export type Section = DaySection | "unsorted" | "pins" | "log" | "recent" | "areas" | "unfiled" | PinGroup;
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
  "plan",
  "yesterday",
  "starting",
  "done",
  "also",
  "suggested",
  "unsorted",
  "pins",
  "log",
  "recent",
  "areas",
  "unfiled",
  ...PIN_GROUP_ORDER,
];
export const PIN_GROUPS = new Set<Section | null>(PIN_GROUP_ORDER);
const DAY_SECTIONS = new Set<Section | null>([
  "month",
  "week",
  "plan",
  "yesterday",
  "starting",
  "done",
  "also",
  "suggested",
]);

export const SECTION_NAMES: Record<Section, string> = {
  month: "This month",
  week: "This week",
  plan: "Plan",
  yesterday: "From yesterday",
  starting: "Time to start",
  done: "Done",
  also: "Also",
  suggested: "Suggested",
  unsorted: "Unsorted",
  pins: "Pins due",
  log: "Log",
  recent: "Recent",
  areas: "By area",
  unfiled: "No thread",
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
/** Rows that are pins (Today's Pins due, the pins view): each is its entry as filed in the
 *  thread it's pinned in, which is the row's context. */
export const isPinSection = (s: Section | null): boolean => s === "pins" || PIN_GROUPS.has(s);
/** Rows that ask for something: settle, do, decide on, or look at again (a pin that's due).
 *  (Also is a record of what you did.) */
