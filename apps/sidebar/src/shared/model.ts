// The kernel's projection: what the log of facts (events.ts) adds up to.
//
// Everything is an entry. A thread is just an entry that other entries are filed into, or that
// you've opened as a pursuit. Its name is its own (`title`), else its first line labels it.
//
// Readers tolerate the unexpected: unknown event types and events naming unknown entries are
// skipped, never fatal, so older clients survive newer logs. Anything this projection doesn't
// keep can be added later and rebuilt from the log; nothing is lost by leaving it out.
import { AgentLinks } from "./agents";
import { Buffers, nameOf } from "./buffers";
import { Predictions } from "./challenge";
import { Dues } from "./due";
import type { Attachment, Envelope, Ev, EventType, Id, Outcome } from "./events";
import type { Felt } from "./feel";
import { Pins } from "./pins";
import { Plans } from "./plan";
import { Privacy } from "./privacy";
import { Rankings } from "./ranking";
import { Backlinks } from "./refs";
import { Reports } from "./report";
import { Tasks } from "./tasks";
import { ThreadOrders } from "./threadorder";
import { checkFact } from "./validate";

export type * from "./events";
export { bodyOf, titleOf, withBody, withTitle } from "./titles";
export { stanceOf } from "./feel";

interface Filing {
  thread: Id;
  at: string;
  /** The day it's about, if it said (words about a day, written the day after). */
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
  state: "none" | "open" | "resolved";
  outcome?: Outcome;
  /** Latest thing that happened in or to it (edit, filing into it). */
  activeAt: string;
  deleted?: boolean;
  /** Its stance, wherever it's filed (feel.ts). */
  stance?: Felt;
  /** Crossed off (`cross`): done as an item, wherever it's filed. */
  crossed?: true;
}

type Applier<K extends EventType> = (m: Model, ev: Envelope<K>) => void;

function applyCreate(m: Model, ev: Envelope<"create">): void {
  const { entry, text, attachments } = ev.data;
  if (m.entries.has(entry)) return;
  m.assignEntryOrdinal(entry);
  m.entries.set(entry, {
    id: entry,
    text,
    attachments: attachments ? [...attachments] : [],
    createdAt: ev.at,
    createdBy: ev.actor,
    versions: 1,
    filings: new Map(),
    members: new Set(),
    state: "none",
    activeAt: ev.at,
  });
  m.backlinks.set(entry, text);
  m.invalidateLists();
}

function applyFile(m: Model, ev: Envelope<"file">): void {
  const { entry, thread, day } = ev.data;
  const e = m.entries.get(entry);
  const t = m.entries.get(thread);
  if (!e || !t || entry === thread) return;
  if (!e.filings.has(thread)) {
    e.filings.set(thread, { thread, at: ev.at, ...(day !== undefined ? { day } : {}) });
    t.members.add(entry);
  }
  t.activeAt = ev.at;
  m.invalidateLists();
}

function applyFeel(m: Model, ev: Envelope<"feel">): void {
  const e = m.entries.get(ev.data.entry);
  if (!e) return;
  if (e.stance?.felt === undefined) {
    if (ev.data.stance !== null) e.stance = { felt: ev.data.stance };
  } else {
    e.stance = { felt: e.stance.felt, read: ev.data.stance };
  }
}

function applyBuffer(m: Model, ev: Envelope<"buffer">): void {
  if (ev.data.thread) {
    const t = m.entries.get(ev.data.thread);
    if (t && t.title === undefined) t.title = nameOf(ev.data.span, ev.data.of);
  }
  m.buffers.apply(ev.data);
  m.invalidateLists();
}

type TaskEv = Extract<Ev, { type: "task" | "back" | "leave" | "name" | "drop" }>;

function applyTask(m: Model, ev: TaskEv): void {
  if (ev.type === "name" && !m.entries.has(ev.data.entry)) return;
  m.tasks.apply(ev);
  m.invalidateLists();
}

const APPLIERS: { [K in EventType]?: Applier<K> } = {
  create: applyCreate,
  edit: (m, ev) => {
    const e = m.entries.get(ev.data.entry);
    if (!e) return;
    e.text = ev.data.text;
    e.versions += 1;
    e.activeAt = ev.at;
    m.backlinks.set(e.id, ev.data.text);
    m.invalidateLists();
  },
  title: (m, ev) => {
    const e = m.entries.get(ev.data.entry);
    if (!e) return;
    const t = ev.data.title?.trim();
    if (t?.length) {
      e.title = t;
      m.assignNamedOrdinal(ev.data.entry);
    } else delete e.title;
    m.invalidateLists();
  },
  file: applyFile,
  unfile: (m, ev) => {
    m.entries.get(ev.data.entry)?.filings.delete(ev.data.thread);
    m.entries.get(ev.data.thread)?.members.delete(ev.data.entry);
    m.invalidateLists();
  },
  open: (m, ev) => {
    const e = m.entries.get(ev.data.entry);
    if (!e) return;
    e.state = "open";
    delete e.outcome;
    e.activeAt = ev.at;
    m.invalidateLists();
  },
  resolve: (m, ev) => {
    const e = m.entries.get(ev.data.entry);
    if (!e) return;
    e.state = "resolved";
    e.outcome = ev.data.outcome;
    e.activeAt = ev.at;
    m.invalidateLists();
  },
  cross: (m, ev) => {
    const e = m.entries.get(ev.data.entry);
    if (!e) return;
    if (ev.data.on) e.crossed = true;
    else delete e.crossed;
  },
  delete: (m, ev) => {
    const e = m.entries.get(ev.data.entry);
    if (!e) return;
    e.deleted = true;
    m.invalidateLists();
  },
  restore: (m, ev) => {
    const e = m.entries.get(ev.data.entry);
    if (!e) return;
    delete e.deleted;
    m.invalidateLists();
  },
  feel: applyFeel,
  buffer: applyBuffer,
  pin: (m, ev) => {
    if (!m.entries.has(ev.data.entry)) return;
    if (ev.data.thread !== null && !m.entries.has(ev.data.thread)) return;
    m.pins.pin(ev.data, ev.at);
  },
  unpin: (m, ev) => m.pins.unpin(ev.data),
  commit: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.plans.commit(ev.data, ev.at);
  },
  decline: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.plans.decline(ev.data, ev.at);
  },
  uncommit: (m, ev) => m.plans.uncommit(ev.data),
  mark: (m, ev) => m.plans.mark(ev.data, ev.at),
  schedule: (m, ev) => {
    if (ev.data.opens === null || m.entries.has(ev.data.entry)) m.plans.schedule(ev.data.entry, ev.data.opens);
  },
  predict: (m, ev) => {
    if (!ev.data.words || m.entries.has(ev.data.entry)) m.predictions.set(ev.data.entry, ev.data.words);
  },
  report: (m, ev) => {
    if (!ev.data.words || m.entries.has(ev.data.entry)) m.reports.report(ev.data, m.predictions.of(ev.data.entry));
  },
  remind: (m, ev) => {
    if (!ev.data.at || m.entries.has(ev.data.entry)) m.reports.remind(ev.data, ev.device);
  },
  private: (m, ev) => m.privacy.set(ev.data.thread, ev.data.on),
  order: (m, ev) => m.orders.set(ev.data.thread, ev.data.order),
  due: (m, ev) => m.dues.apply(ev.data),
  agent: (m, ev) => m.agents.set(ev.data.entry, ev.data.session),
  compare: (m, ev) => m.rankings.add(ev.data.thread, { items: ev.data.items, picks: ev.data.picks }),
  task: applyTask,
  back: applyTask,
  leave: applyTask,
  name: applyTask,
  drop: applyTask,
};

export class Model {
  readonly entries = new Map<Id, Entry>();
  /** Day plans and what's waiting for a later day (plan.ts). */
  readonly plans = new Plans();
  /** What's pinned where, and until when (pins.ts). */
  readonly pins = new Pins();
  /** Tasks, and which are under way (tasks.ts). */
  readonly tasks = new Tasks();
  /** Which threads are private (privacy.ts). */
  readonly privacy = new Privacy();
  /** What you've said is due, and when you'd start (due.ts). */
  readonly dues = new Dues();
  /** Each list's scores, from its sittings' choices (ranking.ts). */
  readonly rankings = new Rankings();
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
  /** Agent sessions linked to entries (agents.ts). */
  readonly agents = new AgentLinks();

  /** Lists worked out from the model, kept until the next fact (every view asks again on every
   *  revision, several times over). */
  private readonly kept = new Map<string, readonly Entry[]>();
  /** Stable 1-based ordinal assigned the first time a non-buffer entry receives a `title`. */
  private readonly namedOrdinals = new Map<Id, number>();
  private nextNamedOrdinal = 0;
  /** Fallback 1-based creation ordinal for unnamed entries (e.g. an untitled private thread). */
  private readonly entryOrdinals = new Map<Id, number>();
  private nextEntryOrdinal = 0;

  assignEntryOrdinal(id: Id): void {
    if (!this.entryOrdinals.has(id)) this.entryOrdinals.set(id, ++this.nextEntryOrdinal);
  }

  assignNamedOrdinal(id: Id): void {
    if (this.buffers.has(id) || this.namedOrdinals.has(id)) return;
    this.namedOrdinals.set(id, ++this.nextNamedOrdinal);
  }

  /** Stable ordinal for a named non-buffer entry (never shifts on rename or delete). */
  namedOrdinal(id: Id): number | undefined {
    return this.buffers.has(id) ? undefined : this.namedOrdinals.get(id);
  }

  /** Stable display ordinal for a thread (`namedOrdinal`, falling back to entry creation ordinal). */
  threadOrdinal(id: Id): number {
    return this.namedOrdinal(id) ?? this.entryOrdinals.get(id) ?? 1;
  }

  invalidateLists(): void {
    this.kept.clear();
  }

  /** Apply one fact directly into the projection; unknown or invalid facts are ignored. */
  apply(ev: Ev): void {
    const checked = checkFact(ev);
    if (!checked) return;
    const fn = APPLIERS[checked.type] as ((m: Model, e: Ev) => void) | undefined;
    fn?.(this, checked);
  }

  /** Apply facts in order. */
  applyAll(evs: readonly Ev[]): void {
    for (const ev of evs) this.apply(ev);
  }

  private keep(key: string, make: () => readonly Entry[]): readonly Entry[] {
    let list = this.kept.get(key);
    if (!list) this.kept.set(key, (list = make()));
    return list;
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

  /** Every thread, by recent activity. Not the day's, week's and month's buffers (buffers.ts):
   *  they're reached from Today. */
  threads(): readonly Entry[] {
    return this.keep("threads", () =>
      this.live()
        .filter((e) => isThread(e) && !this.buffers.has(e.id))
        .sort((a, b) => cmpDesc(a.activeAt, b.activeAt)),
    );
  }

  /** Entries filed into a thread, in the order they were written. */
  members(thread: Id): readonly Entry[] {
    return this.keep(`members ${thread}`, () => {
      const t = this.entries.get(thread);
      if (!t) return [];
      return [...t.members]
        .map((id) => this.entries.get(id))
        .filter((e): e is Entry => e !== undefined && !e.deleted)
        .sort((a, b) => cmpAsc(a.createdAt, b.createdAt) || cmpAsc(a.id, b.id));
    });
  }

  /** Entries filed nowhere: the raw queue. */
  unfiled(): readonly Entry[] {
    return this.keep("unfiled", () =>
      this.live()
        .filter((e) => !isThread(e) && !this.hasLiveParent(e) && !this.tasks.isName(e.id))
        .sort((a, b) => cmpAsc(a.createdAt, b.createdAt)),
    );
  }
}

/** A fresh empty model (apply facts with `apply`). */
export const localModel = (): Model => new Model();

/** The model of `evs`, applied in the order they come (the hub's). */
export function modelOf(evs: Iterable<Ev>): Model {
  const m = new Model();
  for (const e of evs) m.apply(e);
  return m;
}

export function isThread(e: Entry): boolean {
  return e.members.size > 0 || e.state !== "none" || !!e.title;
}

const cmpAsc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cmpDesc = (a: string, b: string) => cmpAsc(b, a);
