// Coming back to something (docs/intentions.md): how it went, in your words, an answer beside it
// per day (`report`), whether it went as predicted if said, and a time to be asked (`remind`), by
// the device that said so. Each answer keeps the prediction that stood when it was written
// (challenge.ts), so saying it differently later never changes what an old answer answered.
import type { EventData, Id, Matched } from "./events";
import type { Draft, Model } from "./model";
import type { Standing } from "./livestore/standing";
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

/** Each challenge's answers and reminders, as they stand (livestore/standing.ts: an answer per
 *  entry and day, the latest said whole, with the prediction it answered; a reminder per entry). */
export class Reports {
  private readonly answers: Standing<Report>;
  private readonly reminders: Standing<Reminder>;

  constructor(answers: Standing<Report>, reminders: Standing<Reminder>) {
    this.answers = answers;
    this.reminders = reminders;
  }

  /** Its answers, the latest day first. */
  of(entry: Id): Report[] {
    return this.answers
      .entries()
      .filter(([k]) => k.startsWith(`${entry} `))
      .map(([, r]) => r)
      .sort((a, b) => b.day.localeCompare(a.day));
  }

  /** That day's answer, if there's one. */
  on(entry: Id, day: string): Report | undefined {
    return this.answers.get(`${entry} ${day}`);
  }

  /** When it's to be asked about, if it is. */
  reminder(entry: Id): Reminder | undefined {
    return this.reminders.get(entry);
  }

  /** Every reminder standing. */
  allReminders(): [Id, Reminder][] {
    return this.reminders.entries();
  }
}

const MATCHED = new Set<unknown>(["yes", "partly", "no"]);

/** An answer as the table holds it, checked. */
export function reportFrom(v: unknown): Report | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.day !== "string" || typeof r.words !== "string" || typeof r.predicted !== "string") return null;
  return {
    day: r.day,
    words: r.words,
    predicted: r.predicted,
    ...(MATCHED.has(r.matched) ? { matched: r.matched as Matched } : {}),
  };
}

/** A reminder as the table holds it, checked. */
export function reminderFrom(v: unknown): Reminder | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  return typeof r.at === "string" && typeof r.device === "string" ? { at: r.at, device: r.device } : null;
}

/** How its answers went against their predictions: how many said each. */
export function tally(reports: readonly Report[]): Record<Matched, number> {
  const out: Record<Matched, number> = { yes: 0, partly: 0, no: 0 };
  for (const r of reports) if (r.matched) out[r.matched]++;
  return out;
}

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
function askAt(now: Date): Date {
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
