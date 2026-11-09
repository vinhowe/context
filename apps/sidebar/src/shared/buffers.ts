// The day's, the week's and the month's buffers (docs/intentions.md; the user, 2026-11-08: "I need,
// basically, buffers. I should have a week buffer and a month buffer and a day buffer. These
// shouldn't have anything by default … basically free text"). A buffer is a thread for its period:
// its notes are free text, what's filed in it is the queue, in your order (threadorder.ts). None
// exists until something's written in it (a `buffer` fact, with its thread's `create`), and each
// period keeps its own, so old ones are history. The day's queue is the Plan itself (`commit`):
// only its notes are in its thread.
//
// A buffer is out of the threads view and the finders (they're reached from Today, by its day);
// an entry filed in one is still in its own threads too.
import type { Envelope, EventData, Id } from "./events";
import { newId } from "./ids";
import type { Draft, Entry, Model } from "./model";
import { dayStart } from "./plan";
import { inThreadOrder } from "./threadorder";
import { monthOf, weekOf } from "./weeks";

export type Span = "day" | "week" | "month";

/** Which day, week (its Sunday) or month ("2026-11") of that span a day is in. */
const bufferKey = (span: Span, day: string): string =>
  span === "day" ? day : span === "week" ? weekOf(day) : monthOf(day);

export class Buffers {
  /** span and key → its thread */
  private readonly threads = new Map<string, Id>();
  private readonly buffers = new Set<Id>();

  buffer({ data }: Envelope<"buffer">): void {
    const k = `${data.span} ${data.of}`;
    const was = this.threads.get(k);
    if (was) this.buffers.delete(was);
    if (!data.thread) {
      this.threads.delete(k);
      return;
    }
    this.threads.set(k, data.thread);
    this.buffers.add(data.thread);
  }

  of(span: Span, key: string): Id | undefined {
    return this.threads.get(`${span} ${key}`);
  }

  /** Is that thread a buffer? */
  has(thread: Id): boolean {
    return this.buffers.has(thread);
  }
}

/** The span's buffer for that day, if it has one. */
export function bufferOf(m: Model, span: Span, day: string): Entry | undefined {
  const id = m.buffers.of(span, bufferKey(span, day));
  const e = id ? m.get(id) : undefined;
  return e && !e.deleted ? e : undefined;
}

const MONTHS = "January February March April May June July August September October November December".split(" ");
const DAYS = "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" ");

/** A buffer's name, the same on every device: "Sunday, November 8, 2026", "Week of November 8,
 *  2026", "November 2026". */
function bufferName(span: Span, key: string): string {
  if (span === "month") return `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
  const d = dayStart(key);
  const date = `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  return span === "week" ? `Week of ${date}` : `${DAYS[d.getDay()]}, ${date}`;
}

/** The span's buffer for that day: the one it has, or a new one and the facts that make it. */
export function bufferFor(m: Model, span: Span, day: string, now = new Date()): { thread: Id; drafts: Draft[] } {
  const e = bufferOf(m, span, day);
  if (e) return { thread: e.id, drafts: [] };
  const thread = newId(now.getTime());
  const of = bufferKey(span, day);
  return {
    thread,
    drafts: [
      { type: "create", data: { entry: thread, text: bufferName(span, of) } },
      { type: "buffer", data: { thread, span, of } },
    ],
  };
}

/** What's queued on the week's or the month's buffer for that day: filed in it, in its order. */
export function queueOf(m: Model, span: "week" | "month", day: string): readonly Entry[] {
  const e = bufferOf(m, span, day);
  return e ? inThreadOrder(m, e.id, m.members(e.id)) : [];
}

/** Is it queued on the week's or the month's buffer for that day? */
export function isQueued(m: Model, entry: Id, span: "week" | "month", day: string): boolean {
  const e = bufferOf(m, span, day);
  return !!e && !!m.get(entry)?.filings.has(e.id);
}

/** The model's applier. */
export const BUFFER_APPLY = {
  buffer: (m: Model, ev: Envelope<"buffer">): void => {
    m.buffers.buffer(ev);
  },
};

/** What puts a span's buffer back as it is now. */
export const BUFFER_UNDO = {
  buffer: ({ data }: { data: EventData["buffer"] }, { model }: { model: Model }): Draft[] => [
    { type: "buffer", data: { ...data, thread: model.buffers.of(data.span, data.of) ?? null } },
  ],
};
