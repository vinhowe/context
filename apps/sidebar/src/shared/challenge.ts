// Challenges (docs/intentions.md): "do this, and I predict you'll feel this". An entry with a
// prediction standing (`predict`) is one; nothing else marks it. Put on a day, it's asked about
// that evening (one batch with the commit, unless a reminder stands); taken off, the reminder
// goes with it. Answering is a report (report.ts) against the prediction, the day's line done,
// and the reminder answered, in one batch. The phone keeps the same rules.
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Model } from "./model";
import { askAt, reportDrafts, type Answer } from "./report";

export class Predictions {
  private readonly byEntry = new Map<Id, string>();

  /** Its prediction now ("": none). */
  of(entry: Id): string {
    return this.byEntry.get(entry) ?? "";
  }

  predict({ data }: Envelope<"predict">): void {
    if (data.words) this.byEntry.set(data.entry, data.words);
    else this.byEntry.delete(data.entry);
  }
}

/** The model's applier (only for entries it knows). */
export const CHALLENGE_APPLY = {
  predict: (m: Model, ev: Envelope<"predict">): void => {
    if (m.entries.has(ev.data.entry)) m.predictions.predict(ev);
  },
};

export const CHALLENGE_UNDO = {
  predict: ({ data }: { data: EventData["predict"] }, { model }: { model: Model }): Draft[] => [
    { type: "predict", data: { entry: data.entry, words: model.predictions.of(data.entry) } },
  ],
};

/** Is it a challenge: a prediction standing? */
export const isChallenge = (m: Model, entry: Id): boolean => m.predictions.of(entry) !== "";

/** What goes with putting `entry` on a day: a challenge is asked about tonight, unless a reminder
 *  still to come stands already (one whose time has gone lapsed with its day: a challenge from
 *  yesterday, put on today, is asked about tonight). */
export function onDayDrafts(m: Model, entry: Id, now = new Date()): Draft[] {
  const r = m.reports.reminder(entry);
  if (!isChallenge(m, entry) || (r && Date.parse(r.at) > now.getTime())) return [];
  return [{ type: "remind", data: { entry, at: askAt(now).toISOString() } }];
}

/** What goes with taking a challenge off a day: its reminder. */
export const offDayDrafts = (m: Model, entry: Id): Draft[] =>
  isChallenge(m, entry) && m.reports.reminder(entry) ? [{ type: "remind", data: { entry, at: null } }] : [];

/** Answering it that day: how it went, against the prediction if said; it was tried, so the
 *  day's line is done (on the day if it wasn't); the reminder's answered. One batch. */
export function answerDrafts(m: Model, answer: Answer): Draft[] {
  const { entry, day } = answer;
  const item = m.plans.item(day, entry);
  const onDay: Draft[] = item?.choice === "in" ? [] : [{ type: "commit", data: { entry, day } }];
  const done: Draft[] = item?.outcome === "done" ? [] : [{ type: "mark", data: { entry, day, outcome: "done" } }];
  return [...reportDrafts(m, answer), ...onDay, ...done];
}
