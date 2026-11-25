// The kernel's projection: what the log of facts (events.ts) adds up to.
//
// Everything is an entry. A thread is just an entry that other entries are filed into, or that
// you've opened as a pursuit. Its name is its own (`title`), else its first line labels it.
//
// Readers tolerate the unexpected: unknown event types and events naming unknown entries are
// skipped, never fatal, so older clients survive newer logs. Anything this projection doesn't
// keep can be added later and rebuilt from the log; nothing is lost by leaving it out.
import type { Attachment, Envelope, Ev, EventType, Id, Outcome } from "./events";
import { Pins } from "./pins";
import { Privacy } from "./privacy";
import type { Felt } from "./feel";
import { Tasks, TASK_APPLY } from "./tasks";
import { Plans } from "./plan";
import { Arrangement, divisionFrom } from "./arrange";
import { Dues, type Said } from "./due";
import { Rankings } from "./ranking";
import { LISTLESS } from "./listless";
import { Predictions } from "./challenge";
import { reminderFrom, reportFrom, Reports } from "./report";
import { ThreadOrders } from "./threadorder";
import { Buffers } from "./buffers";
import { Backlinks } from "./refs";
import { loadEntries, touched, type Projection } from "./livestore/projection";
import { isKind, Standing, type Kind } from "./livestore/standing";
import { Todos } from "./todos";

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

/** How each fact changes the picture. */
/** How each fact changes the parts kept here (what it does to entries and filings is SQL:
 *  livestore/entries.ts). */
const APPLY: { [K in EventType]?: Applier<K> } = {
  ...TASK_APPLY,
};

/** The facts that change the plans' tables. */
const PLAN_FACTS = new Set(["commit", "decline", "uncommit", "mark"]);

/** More entries touched than this, and they're all read again (one query, not many). */
const MANY = 200;

/** Each kind's values, checked (what comes from the tables is checked too). */
const isIds = (v: unknown): v is Id[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isSaid = (v: unknown): v is Said =>
  typeof v === "object" &&
  v !== null &&
  ["day", "lead"].every(
    (k) => !(k in v) || typeof (v as Record<string, unknown>)[k] === (k === "day" ? "string" : "number"),
  );

export class Model {
  readonly entries = new Map<Id, Entry>();
  /** What stands, per kind (livestore/standing.ts): read when asked, again after a fact of it. */
  private readonly said = (kind: Kind) =>
    this.projection.rows("select key, value from standing where kind = $kind", { kind });
  private readonly stands = {
    predict: new Standing("predict", this.said, (v) => (typeof v === "string" ? v : null)),
    todo: new Standing("todo", this.said, (v) => (v === true ? true : null)),
    private: new Standing("private", this.said, (v) => (v === true ? true : null)),
    order: new Standing("order", this.said, (v) => (isIds(v) ? v : null)),
    due: new Standing("due", this.said, (v) => (isSaid(v) ? v : null)),
    report: new Standing("report", this.said, reportFrom),
    remind: new Standing("remind", this.said, reminderFrom),
    arrange: new Standing("arrange", this.said, (v) => (isIds(v) ? v : null)),
    divide: new Standing("divide", this.said, divisionFrom),
    schedule: new Standing("schedule", this.said, (v) => (typeof v === "string" ? v : null)),
  };
  /** Day plans and what's waiting for a later day (plan.ts). */
  readonly plans = new Plans(
    (table) => this.projection.rows(`select * from ${table} order by rowid`, {}),
    this.stands.schedule,
  );
  /** Each day's plan in order, and where the parts of the day start (arrange.ts). */
  readonly arrangement = new Arrangement(this.stands.arrange, this.stands.divide);
  /** What's pinned where, and until when (pins.ts). */
  readonly pins = new Pins(() => this.projection.rows("select * from pins order by rowid", {}));
  /** Tasks, and which are under way (tasks.ts). */
  readonly tasks = new Tasks();
  /** Which threads are private (privacy.ts). */
  readonly privacy = new Privacy(this.stands.private);
  /** What you've said is due, and when you'd start (due.ts). */
  readonly dues = new Dues(this.stands.due);
  /** Each list's scores, from its sittings' choices (ranking.ts). */
  readonly rankings = new Rankings((thread) =>
    this.projection.rows("select items, picks from sittings where thread = $t order by rowid", { t: thread }),
  );
  /** Each challenge's prediction (challenge.ts). */
  readonly predictions = new Predictions(this.stands.predict);
  /** How the cards went, and when to be asked (report.ts). */
  readonly reports = new Reports(this.stands.report, this.stands.remind);
  /** Threads put in your order (threadorder.ts). */
  readonly orders = new ThreadOrders(this.stands.order);
  /** Which entries refer to which (refs.ts): backlinks. */
  readonly backlinks = new Backlinks();
  /** The day's, the week's and the month's buffers (buffers.ts). */
  readonly buffers = new Buffers(() => this.projection.rows("select * from buffers order by rowid", {}));
  /** Which lines are to-dos (todos.ts). */
  readonly todos = new Todos(this.stands.todo);

  /** Lists worked out from the model, kept until the next fact (every view asks again on every
   *  revision, several times over). */
  private readonly kept = new Map<string, readonly Entry[]>();

  /** The entries as the projection has them now (it has every fact so far: the renderer's
   *  LiveStore), and the facts' other parts as they're applied. */
  constructor(private readonly projection: Projection) {
    this.refresh(loadEntries(projection));
  }

  /** Entries made by the facts applied so far: what a fact about one can be said of (one about an
   *  entry not made yet, by the order, is skipped, as it always was). */
  private readonly made = new Set<Id>();

  /** Whether `id` was made by a fact applied so far. */
  exists(id: Id): boolean {
    return this.made.has(id);
  }

  /** A fact: into the projection, then the parts kept here; the entries it touched read again. */
  apply(ev: Ev): void {
    this.applyAll([ev]);
  }

  /** Facts, in order; the entries they touched read again once, at the end (all of them, if
   *  that's most: a log loaded). */
  applyAll(evs: readonly Ev[]): void {
    const ids = new Set<Id>();
    for (const ev of evs) {
      this.projection.put(ev);
      if (ev.type === "create") this.made.add(ev.data.entry);
      this.staleAfter(ev);
      // Unknown types (from a newer client) have no applier and are skipped.
      const fn = (APPLY as Partial<Record<string, (m: Model, ev: Ev) => void>>)[ev.type];
      fn?.(this, ev);
      for (const id of touched(ev)) ids.add(id);
    }
    if (ids.size > MANY) this.refresh(loadEntries(this.projection));
    else if (ids.size) this.refresh(loadEntries(this.projection, [...ids]), [...ids]);
  }

  /** What's kept that a fact can change, let go: the lists worked out here, and each part's
   *  copy of its table. */
  private staleAfter(ev: Ev): void {
    const stale = staleAfter(ev);
    if (stale === "all") this.kept.clear();
    else for (const key of stale) this.kept.delete(key);
    if (isKind(ev.type)) this.stands[ev.type].stale();
    if (ev.type === "pin" || ev.type === "unpin") this.pins.stale();
    if (ev.type === "buffer") this.buffers.stale();
    if (ev.type === "compare") this.rankings.stale();
    if (PLAN_FACTS.has(ev.type)) this.plans.stale();
  }

  /** Entries read from the projection: these replace what was kept of them (`ids`: those asked
   *  for, one gone from the tables going here too). */
  private refresh(fresh: Map<Id, Entry>, ids: readonly Id[] = [...fresh.keys()]): void {
    for (const id of ids) {
      const e = fresh.get(id);
      if (!e) continue;
      // (In place, as entries always changed here: what holds one sees it as it is.)
      const was = this.entries.get(id) as Record<string, unknown> | undefined;
      if (was) {
        for (const k of Object.keys(was)) Reflect.deleteProperty(was, k);
        Object.assign(was, e);
      } else this.entries.set(id, e);
      this.backlinks.set(id, e.text);
    }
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

/** The kept lists a fact can change (the rest are kept across it): an edit only moves its entry
 *  among the threads. */
function staleAfter(ev: Ev): readonly string[] | "all" {
  if (LISTLESS.has(ev.type)) return [];
  if (ev.type === "edit") return ["threads"];
  return "all";
}

export function isThread(e: Entry): boolean {
  return e.members.size > 0 || e.state !== "none";
}

const cmpAsc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cmpDesc = (a: string, b: string) => cmpAsc(b, a);
