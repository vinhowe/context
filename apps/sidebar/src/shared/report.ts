// Coming back to a card (cohere.ts): how it went, in your words, a report beside it per day
// (`report`), and a time to be asked (`remind`), by the device that said so. Cohering a card sets
// one (tonight, unless that's under an hour off: then in an hour); a report answers it; taking the
// card back clears it.
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Model } from "./model";
import { dayOf } from "./plan";

export interface Report {
  day: string;
  words: string;
}

export interface Reminder {
  at: string;
  /** The device that said it: the one that asks. */
  device: string;
}

export class Reports {
  private readonly byEntry = new Map<Id, Map<string, string>>();
  private readonly reminders = new Map<Id, Reminder>();

  /** Its reports, the latest day first. */
  of(entry: Id): Report[] {
    return [...(this.byEntry.get(entry) ?? [])]
      .map(([day, words]) => ({ day, words }))
      .sort((a, b) => b.day.localeCompare(a.day));
  }

  /** That day's words (or ""). */
  on(entry: Id, day: string): string {
    return this.byEntry.get(entry)?.get(day) ?? "";
  }

  /** When it's to be asked about, if it is. */
  reminder(entry: Id): Reminder | undefined {
    return this.reminders.get(entry);
  }

  /** Every reminder standing. */
  allReminders(): [Id, Reminder][] {
    return [...this.reminders];
  }

  report({ data }: Envelope<"report">): void {
    const days = this.byEntry.get(data.entry) ?? new Map<string, string>();
    if (data.words) days.set(data.day, data.words);
    else days.delete(data.day);
    this.byEntry.set(data.entry, days);
  }

  remind({ data, device }: Envelope<"remind">): void {
    if (data.at) this.reminders.set(data.entry, { at: data.at, device });
    else this.reminders.delete(data.entry);
  }
}

/** The model's appliers (only for entries it knows). */
export const REPORT_APPLY: {
  report: (m: Model, ev: Envelope<"report">) => void;
  remind: (m: Model, ev: Envelope<"remind">) => void;
} = {
  report: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.reports.report(ev);
  },
  remind: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.reports.remind(ev);
  },
};

export const REPORT_UNDO = {
  report: ({ data }: { data: EventData["report"] }, { model }: { model: Model }): Draft[] => [
    { type: "report", data: { ...data, words: model.reports.on(data.entry, data.day) } },
  ],
  remind: ({ data }: { data: EventData["remind"] }, { model }: { model: Model }): Draft[] => [
    { type: "remind", data: { entry: data.entry, at: model.reports.reminder(data.entry)?.at ?? null } },
  ],
};

/** That day's report, which answers its reminder, if one stands: one batch, one undo. */
export const reportDrafts = (m: Model, entry: Id, day: string, words: string): Draft[] => [
  { type: "report", data: { entry, day, words } },
  ...(m.reports.reminder(entry) ? [{ type: "remind" as const, data: { entry, at: null } }] : []),
];

const HOUR = 3_600_000;
/** When a card cohered is asked about, unless said otherwise: this evening, on the clock. */
const EVENING = 20;

/** That hour of the plan's day `now` is in (it starts at 4am), or of one `days` after it. */
export function onClock(now: Date, hour: number, days = 0): Date {
  const [y = 0, m = 1, d = 1] = dayOf(now).split("-").map(Number);
  return new Date(y, m - 1, d + days, hour);
}

/** Tonight, or in an hour if tonight's nearer than that. */
export function askAt(now: Date): Date {
  const tonight = onClock(now, EVENING);
  return tonight.getTime() - now.getTime() >= HOUR ? tonight : new Date(now.getTime() + HOUR);
}

/** Cohering a card that day, with a time to be asked about it (one already standing stays); or
 *  taking it back, and its reminder with it. One batch, one undo. */
export function cohereDrafts(
  m: Model,
  { entry, day, on }: { entry: Id; day: string; on: boolean },
  now = new Date(),
): Draft[] {
  const standing = m.reports.reminder(entry);
  if (!on) {
    const clear: Draft[] = standing ? [{ type: "remind", data: { entry, at: null } }] : [];
    return [{ type: "cohere", data: { entry, day, off: true } }, ...clear];
  }
  const ask: Draft[] = standing ? [] : [{ type: "remind", data: { entry, at: askAt(now).toISOString() } }];
  return [{ type: "cohere", data: { entry, day } }, ...ask];
}
