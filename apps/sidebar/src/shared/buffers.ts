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
import type { Envelope, Id } from "./events";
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
  /** span and key → its thread now (where what's new goes, and whose order and notes stand) */
  private readonly threads = new Map<string, Id>();
  /** span and key → every thread that's been its buffer: two devices can each make one at once
   *  (offline), and what's filed in either is that period's */
  private readonly ever = new Map<string, Id[]>();
  /** thread → its span and key */
  private readonly buffers = new Map<Id, { span: Span; of: string }>();

  buffer({ data }: Envelope<"buffer">): void {
    const k = `${data.span} ${data.of}`;
    // (null unsets the one now only: another device's, made at once, is still the period's.)
    if (!data.thread) {
      this.threads.delete(k);
      return;
    }
    this.threads.set(k, data.thread);
    const all = this.ever.get(k) ?? [];
    if (!all.includes(data.thread)) this.ever.set(k, [...all, data.thread]);
    this.buffers.set(data.thread, { span: data.span, of: data.of });
  }

  of(span: Span, key: string): Id | undefined {
    return this.threads.get(`${span} ${key}`);
  }

  /** Every thread that's been that period's buffer, the one now last. */
  allOf(span: Span, key: string): readonly Id[] {
    const now = this.of(span, key);
    const all = this.ever.get(`${span} ${key}`) ?? [];
    return now ? [...all.filter((t) => t !== now), now] : all;
  }

  /** Is that thread a buffer? */
  has(thread: Id): boolean {
    return this.buffers.has(thread);
  }

  /** A buffer thread's span and period, if it's one. */
  keyOf(thread: Id): { span: Span; of: string } | undefined {
    return this.buffers.get(thread);
  }

  /** The day a day's buffer thread is for ("2026-11-17"), if it is one. */
  dayOf(thread: Id): string | undefined {
    const b = this.buffers.get(thread);
    return b?.span === "day" ? b.of : undefined;
  }
}

/** The span's buffer for that day, if it has one: the one now, else the latest still there (one made
 *  on another device at once, the other's making undone), where what's new goes. */
export function bufferOf(m: Model, span: Span, day: string): Entry | undefined {
  const live = m.buffers
    .allOf(span, bufferKey(span, day))
    .map((t) => m.get(t))
    .filter((e): e is Entry => !!e && !e.deleted);
  return live.at(-1);
}

const MONTHS = "January February March April May June July August September October November December".split(" ");
const DAYS = "Sunday Monday Tuesday Wednesday Thursday Friday Saturday".split(" ");

/** A buffer's name, the same on every device: "Sunday, November 8, 2026", "Week of November 8,
 *  2026", "November 2026". */
function nameOf(span: Span, key: string): string {
  if (span === "month") return `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
  const d = dayStart(key);
  const date = `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
  return span === "week" ? `Week of ${date}` : `${DAYS[d.getDay()]}, ${date}`;
}

/** The name the span's buffer for that day has, or would have once made. */
export const bufferName = (span: Span, day: string): string => nameOf(span, bufferKey(span, day));

/** The span's buffer for that day: the one it has, or a new one and the facts that make it. */
export function bufferFor(m: Model, span: Span, day: string, now = new Date()): { thread: Id; drafts: Draft[] } {
  const e = bufferOf(m, span, day);
  if (e) return { thread: e.id, drafts: [] };
  const thread = newId(now.getTime());
  const of = bufferKey(span, day);
  return {
    thread,
    drafts: [
      { type: "create", data: { entry: thread, text: nameOf(span, of) } },
      { type: "buffer", data: { thread, span, of } },
    ],
  };
}

/** What's in a span's buffers for that day (all of them: buffers.ever), each once, in the order of
 *  the one now. */
export function queueOf(m: Model, span: Span, day: string): readonly Entry[] {
  const ids = m.buffers.allOf(span, bufferKey(span, day)).filter((t) => !m.get(t)?.deleted);
  const now = bufferOf(m, span, day)?.id;
  if (!now) return [];
  const seen = new Set<Id>();
  const all = ids.flatMap((t) => m.members(t)).filter((e) => !e.deleted && !seen.has(e.id) && !!seen.add(e.id));
  return inThreadOrder(m, now, all);
}

/** The buffers of that span for that day (those still there) that it's filed in. */
export function queuedIn(m: Model, entry: Id, span: Span, day: string): Id[] {
  const e = m.get(entry);
  const live = (t: Id): boolean => !!e?.filings.has(t) && m.get(t)?.deleted !== true;
  return e ? m.buffers.allOf(span, bufferKey(span, day)).filter(live) : [];
}

/** Is it queued on a span's buffer for that day (any of them)? */
export const isQueued = (m: Model, entry: Id, span: Span, day: string): boolean =>
  queuedIn(m, entry, span, day).length > 0;

/** The model's applier. */
export const BUFFER_APPLY = {
  buffer: (m: Model, ev: Envelope<"buffer">): void => {
    m.buffers.buffer(ev);
    // Its name is its period's, said by the locale (docs/outliner.md), never its text's.
    const e = ev.data.thread ? m.entries.get(ev.data.thread) : undefined;
    if (e && !e.title) e.title = nameOf(ev.data.span, ev.data.of);
  },
};

/** Undoing a buffer's making writes no `buffer` fact: its thread's `create`, undone, deletes it, and
 *  a deleted thread is no period's (bufferOf, queueOf). So another device's, made at once, stays. */
export const BUFFER_UNDO = {
  buffer: (): Draft[] => [],
};
