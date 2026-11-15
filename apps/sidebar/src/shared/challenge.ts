// Challenges (docs/intentions.md): "do this, and I predict you'll feel this". An entry with a
// prediction standing (`predict`) is one; nothing else marks it. When it's asked about, and
// answering it, are daythreads.ts's. The phone keeps the same rules.
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Model } from "./model";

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
