// The kernel's projection: what the log of facts (events.ts) adds up to.
//
// Everything is an entry. A thread is just an entry that other entries are filed into, or that
// you've opened as a pursuit. Its name is its own (`title`), else its first line labels it.
//
// Readers tolerate the unexpected: unknown event types and events naming unknown entries are
// skipped, never fatal, so older clients survive newer logs. Anything this projection doesn't
// keep can be added later and rebuilt from the log; nothing is lost by leaving it out.
import type { Attachment, Ev, Id, Outcome } from "./events";
import { Pins } from "./pins";
import { Privacy } from "./privacy";
import type { Felt } from "./feel";
import { Tasks } from "./tasks";
import { Plans } from "./plan";
import { Arrangement, divisionFrom } from "./arrange";
import { Dues, type Said } from "./due";
import { Rankings } from "./ranking";
import { Predictions } from "./challenge";
import { reminderFrom, reportFrom, Reports } from "./report";
import { ThreadOrders } from "./threadorder";
import { Buffers } from "./buffers";
import { Backlinks } from "./refs";
import { loadEntries, type Projection } from "./livestore/projection";
import { touched } from "./livestore/touched";
import { Standing, type Kind } from "./livestore/standing";
import { tablesOf } from "./livestore/ops";
import { Todos } from "./todos";
import { AgentLinks, agentSessionFrom } from "./agents";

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

/** How each fact changes the picture. */

/** The tables the lists kept here are worked out from (threads, members, no thread). */
const LISTED = ["entries", "filings", "buffers", "task_facts"];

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
    agent: new Standing("agent", this.said, agentSessionFrom),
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
  readonly tasks = new Tasks(() => this.projection.rows("select * from task_facts order by rowid", {}));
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
  /** Agent sessions linked to entries (agents.ts). */
  readonly agents = new AgentLinks(this.stands.agent);

  /** Lists worked out from the model, kept until the next fact (every view asks again on every
   *  revision, several times over). */
  private readonly kept = new Map<string, readonly Entry[]>();

  private readonly projection: Projection;

  /** The entries as the projection has them now (it has every fact so far: the renderer's
   *  LiveStore), and the facts' other parts as they're applied. */
  constructor(projection: Projection) {
    this.projection = projection;
    this.refresh(loadEntries(projection));
  }

  /** A fact: into the projection, then the parts kept here; the entries it touched read again. */
  apply(ev: Ev): void {
    this.applyAll([ev]);
  }

  /** Facts, in order; the entries they touched read again once, at the end (all of them, if
   *  that's most: a log loaded). */
  applyAll(evs: readonly Ev[]): void {
    const tables = new Set<string>();
    const ids = new Set<Id>();
    for (const ev of evs) {
      this.projection.put(ev);
      for (const t of tablesOf(ev.type, ev.data, ev)) tables.add(t);
      for (const id of touched(ev.type, ev.data)) ids.add(id);
    }
    this.changed(tables, ids.size > MANY ? undefined : [...ids]);
  }

  /** These tables changed: what's kept of them let go, and the entries read again (those named, or
   *  all: a change from elsewhere says only that the table changed). */
  changed(tables: ReadonlySet<string>, ids?: readonly Id[]): void {
    for (const [table, stale] of this.parts) if (tables.has(table)) stale();
    if (!tables.has("entries") && !tables.has("filings")) return;
    if (ids) this.refresh(loadEntries(this.projection, ids), ids);
    else this.refresh(loadEntries(this.projection));
  }

  /** What each table's change lets go of. */
  private readonly parts: [string, () => void][] = [
    ...LISTED.map((t): [string, () => void] => [t, () => this.kept.clear()]),
    ["standing", () => Object.values(this.stands).forEach((s) => s.stale())],
    ["pins", () => this.pins.stale()],
    ["buffers", () => this.buffers.stale()],
    ["sittings", () => this.rankings.stale()],
    ["plan_items", () => this.plans.stale()],
    ["outcomes", () => this.plans.stale()],
    ["task_facts", () => this.tasks.stale()],
  ];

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

export function isThread(e: Entry): boolean {
  return e.members.size > 0 || e.state !== "none";
}

const cmpAsc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cmpDesc = (a: string, b: string) => cmpAsc(b, a);
