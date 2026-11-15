// How days read on screen: a row's details (a pin's term), the thread's chip in the header, and a
// day's title ("Today, Sat Oct 3"); days read relative to today (when.ts).
import { dateWords } from "$shared/format";
import { addDays, dayStart } from "$shared/plan";

/** One piece of a row's details: some text, amber when it's a warning, maybe a hover title. */
export interface Detail {
  text: string;
  warn?: boolean;
  title?: string;
}

/** The chip on a thread's header: on today's thread, or put off until a day. */
export interface Chip {
  text: string;
  warn: boolean;
}

/** "Sat Oct 3", with the year when it isn't this one ("Thu Oct 1, 2025"). */
export function dateOf(day: string, today: string): string {
  const d = dayStart(day);
  const date = `${dateWords(d, "en-US", { weekday: "short" })} ${dateWords(d, "en-US", { month: "short", day: "numeric" })}`;
  return day.slice(0, 4) === today.slice(0, 4) ? date : `${date}, ${day.slice(0, 4)}`;
}

const NEAR: [number, string][] = [
  [0, "Today"],
  [-1, "Yesterday"],
  [1, "Tomorrow"],
];

/** "Today, Sat Oct 3", "Yesterday, Fri Oct 2", else the date (the day's log says which day). */
export function dayTitle(day: string, today: string): string {
  const near = NEAR.find(([n]) => addDays(today, n) === day)?.[1];
  return near ? `${near}, ${dateOf(day, today)}` : dateOf(day, today);
}
