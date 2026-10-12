// What's said about working on each day's rows (docs/working-on-the-plan.md): starts and stops, and
// what's left of each. Each start or stop says how a row is from its minute on, the later said over
// the earlier: a stop at a start's own minute takes it back, and "I stopped at 6" corrects. The
// stretches and what they add up to are working.ts's.
import type { Envelope, Id } from "./events";
import type { Draft, Model } from "./model";
import { hhmm, minuteOf } from "./daytime";
import type { Estimate, Stretch } from "./working";

/** From a minute of the day on, running or not. */
interface Mark {
  at: number;
  on: boolean;
}

/** How it is from each mark on, once another is said: anything said for that minute or later
 *  is said over. */
function sayOver(marks: readonly Mark[], m: Mark): Mark[] {
  const out = marks.filter((x) => x.at < m.at);
  if ((out[out.length - 1]?.on ?? false) !== m.on) out.push(m);
  return out;
}

const keyOf = (day: string, entry: Id) => `${day} ${entry}`;

export class Works {
  private readonly marks = new Map<string, Mark[]>();
  private readonly estimates = new Map<string, Estimate>();

  said(day: string, entry: Id, m: Mark): void {
    const marks = sayOver(this.marksOf(day, entry), m);
    if (marks.length > 0) this.marks.set(keyOf(day, entry), marks);
    else this.marks.delete(keyOf(day, entry));
  }

  estimate(day: string, entry: Id, e: Estimate | undefined): void {
    if (e) this.estimates.set(keyOf(day, entry), e);
    else this.estimates.delete(keyOf(day, entry));
  }

  marksOf(day: string, entry: Id): readonly Mark[] {
    return this.marks.get(keyOf(day, entry)) ?? [];
  }

  /** The stretches it ran that day (the last, with no end, still running). */
  ranOn(day: string, entry: Id): Stretch[] {
    const out: Stretch[] = [];
    for (const m of this.marksOf(day, entry)) {
      const last = out[out.length - 1];
      if (m.on) out.push({ from: m.at });
      else if (last) last.to = m.at;
    }
    return out;
  }

  estimateOn(day: string, entry: Id): Estimate | undefined {
    return this.estimates.get(keyOf(day, entry));
  }

  /** Everything said, for the property tests. */
  all(): [string, readonly Mark[], Estimate | undefined][] {
    const keys = [...new Set([...this.marks.keys(), ...this.estimates.keys()])].sort();
    return keys.map((k) => [k, this.marks.get(k) ?? [], this.estimates.get(k)]);
  }
}

type WorkType = "start" | "stop" | "estimate";

/** A start or stop, when its time can be read and its entry is known. */
function saidOf(m: Model, { type, data }: Envelope<"start" | "stop">): void {
  const at = minuteOf(data.at);
  if (at !== undefined && m.entries.has(data.entry)) m.works.said(data.day, data.entry, { at, on: type === "start" });
}

export const WORK_APPLY: { [K in WorkType]: (m: Model, ev: Envelope<K>) => void } = {
  start: saidOf,
  stop: saidOf,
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

/** What puts back how it was from that minute on: as it was then, and each change after. */
function fromThenAsWas(model: Model, entry: Id, day: string, at: string): Draft[] {
  const t = minuteOf(at);
  if (t === undefined) return [];
  const marks = model.works.marksOf(day, entry);
  const on = marks.filter((m) => m.at <= t).at(-1)?.on ?? false;
  const said = (m: Mark): Draft => ({ type: m.on ? "start" : "stop", data: { entry, day, at: hhmm(m.at) } });
  return [said({ at: t, on }), ...marks.filter((m) => m.at > t).map(said)];
}

export const WORK_UNDO = {
  start: ({ data }: { data: Envelope<"start">["data"] }, { model, isNew }: Ctx): Draft[] =>
    isNew(data.entry) ? [] : fromThenAsWas(model, data.entry, data.day, data.at),
  stop: ({ data }: { data: Envelope<"stop">["data"] }, { model, isNew }: Ctx): Draft[] =>
    isNew(data.entry) ? [] : fromThenAsWas(model, data.entry, data.day, data.at),
  estimate: ({ data }: { data: Envelope<"estimate">["data"] }, { model, isNew }: Ctx): Draft[] => {
    if (isNew(data.entry)) return [];
    const e = model.works.estimateOn(data.day, data.entry);
    const left = e?.left ?? null;
    return [{ type: "estimate", data: { ...data, left, at: e ? hhmm(e.at) : data.at } }];
  },
};
