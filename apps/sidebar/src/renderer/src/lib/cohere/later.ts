// When to be asked about a card again (`remind`, report.ts in shared): a few times from now, the
// ones still ahead, on the plan's day (it starts at 4am: at 1am, tomorrow morning is this one).
import { onClock } from "$shared/report";

/** What the table's doing with a card's notes: writing a report, or picking when to be asked. */
export type Mode = "none" | "report" | "later";

export interface Later {
  /** Its key on the table, and its words. */
  key: string;
  label: string;
  at: Date;
}

const HOUR = 3_600_000;
/** Tonight and tomorrow morning, on the clock. */
const EVENING = 20;
const MORNING = 9;

/** In an hour, in three, tonight (while it's ahead), tomorrow morning. */
export function laterTimes(now: Date): Later[] {
  const tonight = onClock(now, EVENING);
  const times = [
    { label: "in 1h", at: new Date(now.getTime() + HOUR) },
    { label: "in 3h", at: new Date(now.getTime() + 3 * HOUR) },
    ...(tonight > now ? [{ label: "tonight", at: tonight }] : []),
    { label: "tomorrow", at: onClock(now, MORNING, 1) },
  ];
  return times.map((t, i) => ({ ...t, key: String(i + 1) }));
}
