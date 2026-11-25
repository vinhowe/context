// Challenges (docs/intentions.md): "do this, and I predict you'll feel this". An entry with a
// prediction standing (`predict`) is one; nothing else marks it. When it's asked about, and
// answering it, are daythreads.ts's. The phone keeps the same rules.
import type { EventData, Id } from "./events";
import type { Draft, Model } from "./model";
import type { Standing } from "./livestore/standing";

/** Each challenge's prediction, as it stands (livestore/standing.ts). */
export class Predictions {
  private readonly said: Standing<string>;

  constructor(said: Standing<string>) {
    this.said = said;
  }

  /** Its prediction now ("": none). */
  of(entry: Id): string {
    return this.said.get(entry) ?? "";
  }
}

export const CHALLENGE_UNDO = {
  predict: ({ data }: { data: EventData["predict"] }, { model }: { model: Model }): Draft[] => [
    { type: "predict", data: { entry: data.entry, words: model.predictions.of(data.entry) } },
  ],
};

/** Is it a challenge: a prediction standing? */
export const isChallenge = (m: Model, entry: Id): boolean => m.predictions.of(entry) !== "";
