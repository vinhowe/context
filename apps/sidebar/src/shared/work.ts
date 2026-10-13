// Working on each day's rows (docs/working-on-the-plan.md): what's left of each, as said (W1). Where
// a row ran is where attention was counted on its thread (counted.ts); what that adds up to is
// working.ts's.
import type { Envelope, Id } from "./events";
import type { Draft, Model } from "./model";
import { hhmm, minuteOf } from "./daytime";
import type { Estimate } from "./working";

const keyOf = (day: string, entry: Id) => `${day} ${entry}`;

export class Works {
  private readonly estimates = new Map<string, Estimate>();

  estimate(day: string, entry: Id, e: Estimate | undefined): void {
    if (e) this.estimates.set(keyOf(day, entry), e);
    else this.estimates.delete(keyOf(day, entry));
  }

  estimateOn(day: string, entry: Id): Estimate | undefined {
    return this.estimates.get(keyOf(day, entry));
  }

  /** Everything said, for the property tests. */
  all(): [string, Estimate][] {
    return [...this.estimates].sort(([a], [b]) => (a < b ? -1 : 1));
  }
}

type WorkType = "estimate";

export const WORK_APPLY: { [K in WorkType]: (m: Model, ev: Envelope<K>) => void } = {
  estimate: (m, { data }) => {
    const at = minuteOf(data.at);
    if (at === undefined || !m.entries.has(data.entry)) return;
    m.works.estimate(data.day, data.entry, data.left === null ? undefined : { left: data.left, at });
  },
};

interface Ctx {
  model: Model;
  isNew: (id: Id) => boolean;
}

export const WORK_UNDO = {
  estimate: ({ data }: { data: Envelope<"estimate">["data"] }, { model, isNew }: Ctx): Draft[] => {
    if (isNew(data.entry)) return [];
    const e = model.works.estimateOn(data.day, data.entry);
    const left = e?.left ?? null;
    return [{ type: "estimate", data: { ...data, left, at: e ? hhmm(e.at) : data.at } }];
  },
};
