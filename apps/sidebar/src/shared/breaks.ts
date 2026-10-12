// Breaks: time for an app (the phone's: day-proto's Limits.swift), each a fact of its own, with
// no entry and no thread. A break is in its day's order like a plan's item (`arrange` names it by
// its id) and reads as one (plan.ts: planFor, Plans.item): it stands for time in the plan, not
// something written. Each `break` says all of it and the latest stands; `unbreak` takes it off.
// (Breaks in earlier logs were entries committed with an `app`, and still read as breaks.)
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Model } from "./model";
import type { DayItem } from "./plan";

/** A break as last said; when it was first said (a plan made since the day's order was arranged
 *  follows it in the order made); taken off or not. */
export interface Break {
  said: EventData["break"];
  since: string;
  off: boolean;
}

export class Breaks {
  private readonly byId = new Map<Id, Break>();
  private readonly byDay = new Map<string, Map<Id, Break>>();

  say({ at, data }: Envelope<"break">): void {
    const was = this.byId.get(data.id);
    if (was) this.byDay.get(was.said.day)?.delete(data.id);
    const b: Break = { said: data, since: was?.since ?? at, off: false };
    this.byId.set(data.id, b);
    let day = this.byDay.get(data.day);
    if (!day) this.byDay.set(data.day, (day = new Map<Id, Break>()));
    day.set(data.id, b);
  }

  takeOff({ data }: Envelope<"unbreak">): void {
    const b = this.byId.get(data.id);
    if (b) b.off = true;
  }

  /** Every break said, taken off or not (what they called their apps is offered as you type one). */
  all(): Iterable<Break> {
    return this.byId.values();
  }

  /** The break as last said, if it's on its day. */
  get(id: Id): Break | undefined {
    const b = this.byId.get(id);
    return b && !b.off ? b : undefined;
  }

  /** A day's breaks, as plan items. */
  on(day: string): DayItem[] {
    return [...(this.byDay.get(day)?.values() ?? [])].filter((b) => !b.off).map(itemOf);
  }

  /** A break on that day, as a plan's item. */
  item(day: string, id: Id): DayItem | undefined {
    const b = this.get(id);
    return b?.said.day === day ? itemOf(b) : undefined;
  }
}

/** A break as a plan's item: as long as it is, when it started, done when it was ended early. */
function itemOf({ said, since }: Break): DayItem {
  const { id, app, minutes, at, into, why, ended } = said;
  return {
    entry: id,
    choice: "in",
    limit: minutes,
    app,
    since,
    ...(at ? { at } : {}),
    ...(into === undefined ? {} : { into }),
    ...(why ? { why } : {}),
    ...(ended ? { outcome: "done" as const, doneAt: ended } : {}),
  };
}

export const BREAK_APPLY: {
  break: (m: Model, ev: Envelope<"break">) => void;
  unbreak: (m: Model, ev: Envelope<"unbreak">) => void;
} = {
  break: (m, ev) => {
    m.plans.breaks.say(ev);
  },
  unbreak: (m, ev) => {
    m.plans.breaks.takeOff(ev);
  },
};

/** What puts a break back as it is now (not on its day: taken off). */
function breakAsWas(model: Model, id: Id): Draft[] {
  const b = model.plans.breaks.get(id);
  return [b ? { type: "break", data: b.said } : { type: "unbreak", data: { id } }];
}

export const BREAK_UNDO = {
  break: ({ data }: { data: EventData["break"] }, { model }: { model: Model }): Draft[] => breakAsWas(model, data.id),
  unbreak: ({ data }: { data: EventData["unbreak"] }, { model }: { model: Model }): Draft[] =>
    model.plans.breaks.get(data.id) ? breakAsWas(model, data.id) : [],
};
