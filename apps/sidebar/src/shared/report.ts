// Coming back to something (docs/intentions.md): how it went, in your words, an answer beside it
// per day (`report`), whether it went as predicted if said, and a time to be asked (`remind`), by
// the device that said so. Each answer keeps the prediction that stood when it was written
// (challenge.ts), so saying it differently later never changes what an old answer answered.
import type { Envelope, EventData, Id, Matched } from "./events";
import type { Draft, Model } from "./model";
import { dayOf } from "./plan";

export interface Report {
  day: string;
  words: string;
  matched?: Matched;
  /** The prediction it answered: the one standing when it was written (none: "" ). */
  predicted: string;
}

export interface Reminder {
  at: string;
  /** The device that said it: the one that asks. */
  device: string;
}

export class Reports {
  private readonly byEntry = new Map<Id, Map<string, Report>>();
  private readonly reminders = new Map<Id, Reminder>();

  /** Its answers, the latest day first. */
  of(entry: Id): Report[] {
    return [...(this.byEntry.get(entry)?.values() ?? [])].sort((a, b) => b.day.localeCompare(a.day));
  }

  /** That day's answer, if there's one. */
  on(entry: Id, day: string): Report | undefined {
    return this.byEntry.get(entry)?.get(day);
  }

  /** When it's to be asked about, if it is. */
  reminder(entry: Id): Reminder | undefined {
    return this.reminders.get(entry);
  }

  /** Every reminder standing. */
  allReminders(): [Id, Reminder][] {
    return [...this.reminders];
  }

  /** `predicted`: the prediction standing as it's written. */
  report({ data }: Envelope<"report">, predicted: string): void {
    const days = this.byEntry.get(data.entry) ?? new Map<string, Report>();
    const { day, words, matched } = data;
    if (words) days.set(day, { day, words, predicted, ...(matched ? { matched } : {}) });
    else days.delete(day);
    this.byEntry.set(data.entry, days);
  }

  remind({ data, device }: Envelope<"remind">): void {
    if (data.at) this.reminders.set(data.entry, { at: data.at, device });
    else this.reminders.delete(data.entry);
  }
}

/** How its answers went against their predictions: how many said each. */
export function tally(reports: readonly Report[]): Record<Matched, number> {
  const out: Record<Matched, number> = { yes: 0, partly: 0, no: 0 };
  for (const r of reports) if (r.matched) out[r.matched]++;
  return out;
}

/** The model's appliers (only for entries it knows). */
export const REPORT_APPLY: {
  report: (m: Model, ev: Envelope<"report">) => void;
  remind: (m: Model, ev: Envelope<"remind">) => void;
} = {
  report: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.reports.report(ev, m.predictions.of(ev.data.entry));
  },
  remind: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.reports.remind(ev);
  },
};

export const REPORT_UNDO = {
  report: ({ data }: { data: EventData["report"] }, { model }: { model: Model }): Draft[] => {
    const was = model.reports.on(data.entry, data.day);
    const matched = was?.matched ? { matched: was.matched } : {};
    return [{ type: "report", data: { entry: data.entry, day: data.day, words: was?.words ?? "", ...matched } }];
  },
  remind: ({ data }: { data: EventData["remind"] }, { model }: { model: Model }): Draft[] => [
    { type: "remind", data: { entry: data.entry, at: model.reports.reminder(data.entry)?.at ?? null } },
  ],
};

/** An answer, as said: whose, which day, the words, and whether it went as predicted. */
export type Answer = EventData["report"];

/** That day's answer, which answers its reminder, if one stands: one batch, one undo. */
export const reportDrafts = (m: Model, answer: Answer): Draft[] => [
  { type: "report", data: answer },
  ...(m.reports.reminder(answer.entry) ? [{ type: "remind" as const, data: { entry: answer.entry, at: null } }] : []),
];

const HOUR = 3_600_000;
/** When something's asked about, unless said otherwise: this evening, on the clock. */
const EVENING = 20;

/** Tonight (8pm of the plan's day `now` is in: it starts at 4am), or in an hour if tonight's
 *  nearer than that. */
export function askAt(now: Date): Date {
  const [y = 0, m = 1, d = 1] = dayOf(now).split("-").map(Number);
  const tonight = new Date(y, m - 1, d, EVENING);
  return tonight.getTime() - now.getTime() >= HOUR ? tonight : new Date(now.getTime() + HOUR);
}

/** When to ask about something on `day`: as askAt today, else that day's evening. */
export function askOn(day: string, now: Date): Date {
  if (day <= dayOf(now)) return askAt(now);
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  return new Date(y, m - 1, d, EVENING);
}
