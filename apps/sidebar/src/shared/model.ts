// The kernel's projection: what the log of facts (events.ts) adds up to.
//
// Everything is an entry. A thread is just an entry that other entries are filed into (or that
// you've opened as a pursuit, or focused). Its title is the first line of its text; the rest is
// its body.
//
// Readers tolerate the unexpected: unknown event types and events naming unknown entries are
// skipped, never fatal, so older clients survive newer logs. Anything this projection doesn't
// keep can be added later and rebuilt from the log; nothing is lost by leaving it out.
import type { Attachment, Envelope, Ev, EventType, Id, Outcome } from "./events";
import { Pins, PIN_APPLY } from "./pins";
import { Privacy, PRIVACY_APPLY } from "./privacy";
import { FEEL_APPLY, type Felt } from "./feel";
import { Tasks, TASK_APPLY } from "./tasks";
import { Plans, PLAN_APPLY } from "./plan";
import { Arrangement, ARRANGE_APPLY } from "./arrange";
import { Habits, HABIT_APPLY } from "./habits";
import { Works, WORK_APPLY } from "./work";
import { focus, unfocus, type Visit } from "./visits";
import { ENTRY_APPLY } from "./entryapply";
import { Dues, DUE_APPLY } from "./due";
import { Rankings, RANK_APPLY } from "./ranking";
import { LISTLESS } from "./listless";
import { Waits, WAIT_APPLY } from "./waits";
import { Looks, LOOK_APPLY } from "./looks";
import { Predictions, CHALLENGE_APPLY } from "./challenge";
import { Reports, REPORT_APPLY } from "./report";
import { ThreadOrders, ORDER_APPLY } from "./threadorder";
import { Buffers, BUFFER_APPLY } from "./buffers";
import { Backlinks } from "./refs";
import { Todos, TODO_APPLY } from "./todos";

export type * from "./events";
export type { Visit } from "./visits";
export { bodyOf, titleOf, withBody, withTitle } from "./titles";
export { stanceOf } from "./feel";

interface Filing {
  thread: Id;
  at: string;
  /** The day it's about, if it said (words about a habit's day). */
  day?: string;
}

export interface Entry {
  id: Id;
  text: string;
  attachments: Attachment[];
  createdAt: string;
  createdBy: string;
  versions: number;
  /** Its short name, if it has one (`title`, or a day's, week's or month's thread its period's:
   *  docs/outliner.md); otherwise its first line labels it. */
  title?: string;
  /** Threads this entry is filed into. */
  filings: Map<Id, Filing>;
  /** Entries filed into this one (non-empty ⇒ it's a thread). */
  members: Set<Id>;
  /** A plain entry; a thread you're pursuing; one you're not (no outcome said); one finished. */
  state: "none" | "open" | "closed" | "resolved";
  outcome?: Outcome;
  focusedAt?: string;
  /** Latest thing that happened in or to it (edit, filing into it, focus). */
  activeAt: string;
  deleted?: boolean;
  /** Its stance, wherever it's filed (feel.ts). */
  stance?: Felt;
  /** A habit, from some day on (habits.ts): a thread, where its words go. */
  habit?: true;
  /** Crossed off (`cross`): done as an item, wherever it's filed. */
  crossed?: true;
}

type Applier<K extends EventType> = (m: Model, ev: Envelope<K>) => void;

/** How each fact changes the picture. */
const APPLY: { [K in EventType]: Applier<K> } = {
  ...ENTRY_APPLY,
  focus: (m, ev) => {
    focus(m, ev);
  },
  unfocus: (m, { at, data }) => {
    // Going idle is stamped when it's noticed; the visit really ended when you went away.
    const idle = data.reason === "idle";
    unfocus(m, { at: idle ? (data.since ?? at) : at, thread: data.thread, how: data.reason ?? "leave" });
  },
  track: (m, { data }) => {
    m.tracking = data.on;
  },
  ...PLAN_APPLY,
  ...ARRANGE_APPLY,
  ...HABIT_APPLY,
  ...WORK_APPLY,
  ...PIN_APPLY,
  ...TASK_APPLY,
  ...PRIVACY_APPLY,
  ...FEEL_APPLY,
  ...DUE_APPLY,
  ...RANK_APPLY,
  ...WAIT_APPLY,
  ...LOOK_APPLY,
  ...CHALLENGE_APPLY,
  // (The cards' record: read by nothing now.)
  cohere: () => undefined,
  // (What the school's Canvas said, and what was taken up or muted from it: read by nothing since
  // 2026-11-10, when the Canvas integration went.)
  canvas: () => undefined,
  take: () => undefined,
  mute: () => undefined,
  // (Time for an app: read by nothing since 2026-11-05, when only the phone's sheet opens one.)
  break: () => undefined,
  unbreak: () => undefined,
  ...REPORT_APPLY,
  // (The phone's week aims until 2026-11-08: read by nothing now, a week's are in its buffer.)
  intend: () => undefined,
  ...ORDER_APPLY,
  ...BUFFER_APPLY,
  ...TODO_APPLY,
};

export class Model {
  readonly entries = new Map<Id, Entry>();
  /** Threads by most recent focus, most recent first. mru[0] is the current thread. */
  mru: Id[] = [];
  /** False after an unfocus: the stack is kept, but nothing is current. */
  inThread = false;
  /** Every focus as a span of time, oldest first; the last is open while you're in a thread. */
  readonly visits: Visit[] = [];
  /** Focus tracking (the `track` event); on until turned off. */
  tracking = true;
  /** Day plans and what's waiting for a later day (plan.ts). */
  readonly plans = new Plans();
  /** Each day's plan in order, and where the parts of the day start (arrange.ts). */
  readonly arrangement = new Arrangement();
  /** Habits: how often each asks from a day on, what stands, which days are closed (habits.ts). */
  readonly habits = new Habits();
  /** What's said about working on each day's rows: started, stopped, what's left (work.ts). */
  readonly works = new Works();
  /** What's pinned where, and until when (pins.ts). */
  readonly pins = new Pins();
  /** The pedals' tasks, and which are under way (tasks.ts). */
  readonly tasks = new Tasks();
  /** Which threads are private (privacy.ts). */
  readonly privacy = new Privacy();
  /** What you've said is due, and when you'd start (due.ts). */
  readonly dues = new Dues();
  /** Each list's scores, from its sittings' choices (ranking.ts). */
  readonly rankings = new Rankings();
  /** Claude Code sessions waiting on you, and in which threads (waits.ts). */
  readonly waits = new Waits();
  /** Time spent on apps, seen (looks.ts). */
  readonly looks = new Looks();
  /** Each challenge's prediction (challenge.ts). */
  readonly predictions = new Predictions();
  /** How the cards went, and when to be asked (report.ts). */
  readonly reports = new Reports();
  /** Threads put in your order (threadorder.ts). */
  readonly orders = new ThreadOrders();
  /** Which entries refer to which (refs.ts): backlinks. */
  readonly backlinks = new Backlinks();
  /** The day's, the week's and the month's buffers (buffers.ts). */
  readonly buffers = new Buffers();
  /** Which lines are to-dos (todos.ts). */
  readonly todos = new Todos();

  /** Lists worked out from the model, kept until the next fact (every view asks again on every
   *  revision, several times over). */
  private readonly kept = new Map<string, readonly Entry[]>();

  apply(ev: Ev): void {
    const stale = staleAfter(this, ev);
    if (stale === "all") this.kept.clear();
    else for (const key of stale) this.kept.delete(key);
    // Unknown types (from a newer client) have no applier and are skipped.
    const fn = (APPLY as Partial<Record<string, (m: Model, ev: Ev) => void>>)[ev.type];
    fn?.(this, ev);
  }

  private keep(key: string, make: () => readonly Entry[]): readonly Entry[] {
    let list = this.kept.get(key);
    if (!list) this.kept.set(key, (list = make()));
    return list;
  }

  /** The visit you're in now, if any. */
  openVisit(): Visit | undefined {
    const v = this.visits[this.visits.length - 1];
    return v && v.end === undefined ? v : undefined;
  }

  /** Time spent in one thread, for its log: its visits, with ones that resume within `gapMs`
   *  of the last (a quick look elsewhere and back) joined into one span. */
  spansIn(thread: Id, gapMs = 120_000): Visit[] {
    const out: Visit[] = [];
    for (const v of this.visits) {
      if (v.thread !== thread) continue;
      const last = out[out.length - 1];
      if (last?.end && Date.parse(v.start) - Date.parse(last.end) < gapMs)
        Object.assign(last, { end: v.end, how: v.how, to: v.to });
      else out.push({ ...v });
    }
    return out;
  }

  /** Any entry by id, including deleted ones (undo needs to see them). */
  get(id: Id | null | undefined): Entry | undefined {
    return id ? this.entries.get(id) : undefined;
  }

  /** Filed into at least one thread that's still in view. (If its only thread was deleted, an
   *  entry surfaces at the top rather than vanishing.) */
  private hasLiveParent(e: Entry): boolean {
    for (const t of e.filings.keys()) {
      const parent = this.entries.get(t);
      if (parent && !parent.deleted) return true;
    }
    return false;
  }

  /** Entries still in view. */
  private live(): readonly Entry[] {
    return this.keep("live", () => [...this.entries.values()].filter((e) => !e.deleted));
  }

  get current(): Entry | undefined {
    return this.inThread ? this.get(this.mru[0]) : undefined;
  }

  /** Threads you've been in, most recent first (the app-switcher stack). */
  stack(): readonly Entry[] {
    return this.keep("stack", () =>
      this.mru.map((id) => this.entries.get(id)).filter((e): e is Entry => e !== undefined && !e.deleted),
    );
  }

  /** Every thread: the focus stack first, then the rest by recent activity. Not the day's, week's
   *  and month's buffers (buffers.ts): they're reached from Today. */
  threads(): readonly Entry[] {
    return this.keep("threads", () => {
      const seen = new Set(this.mru);
      const rest = this.live()
        .filter((e) => isThread(e) && !seen.has(e.id))
        .sort((a, b) => cmpDesc(a.activeAt, b.activeAt));
      return [...this.stack(), ...rest].filter((e) => !this.buffers.has(e.id));
    });
  }

  /** A break's own entry (time for an app, the phone's): it stands for time in the plan, so it's
   *  in no thread's log and not in No thread (a commit can make one: lists aren't kept across it). */
  private isBreak(id: Id): boolean {
    return [...this.plans.daysOf(id).values()].some((i) => !!i.app);
  }

  /** Entries filed into a thread, in the order they were written (not breaks). */
  members(thread: Id): readonly Entry[] {
    return this.keep(`members ${thread}`, () => {
      const t = this.entries.get(thread);
      if (!t) return [];
      return [...t.members]
        .map((id) => this.entries.get(id))
        .filter((e): e is Entry => e !== undefined && !e.deleted && !this.isBreak(e.id))
        .sort((a, b) => cmpAsc(a.createdAt, b.createdAt) || cmpAsc(a.id, b.id));
    });
  }

  /** Entries filed nowhere: the raw queue. */
  unfiled(): readonly Entry[] {
    return this.keep("unfiled", () =>
      this.live()
        .filter((e) => !isThread(e) && !this.hasLiveParent(e) && !this.tasks.isName(e.id) && !this.isBreak(e.id))
        .sort((a, b) => cmpAsc(a.createdAt, b.createdAt)),
    );
  }
}

/** The kept lists a fact can change (the rest are kept across it): an edit only moves its entry
 *  among the threads; focusing a thread reorders the threads and the stack (focusing what isn't
 *  a thread yet makes it one, which can change any list). */
function staleAfter(m: Model, ev: Ev): readonly string[] | "all" {
  if (LISTLESS.has(ev.type)) return [];
  if (ev.type === "edit") return ["threads"];
  if (ev.type !== "focus") return "all";
  const t = m.entries.get(ev.data.thread);
  return t && isThread(t) ? ["threads", "stack"] : "all";
}

export function isThread(e: Entry): boolean {
  return e.members.size > 0 || e.state !== "none" || e.focusedAt !== undefined || e.habit === true;
}

const cmpAsc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cmpDesc = (a: string, b: string) => cmpAsc(b, a);
