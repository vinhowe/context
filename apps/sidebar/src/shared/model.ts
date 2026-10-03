// The kernel: an append-only log of facts, and the projections rebuilt from it.
//
// Everything is an entry. A thread is just an entry that other entries are filed into (or that
// you've opened as a pursuit, or focused). Its title is the first line of its text; the rest is
// its body. Events never carry prose beyond the text of the entry they create or edit.
//
// Readers tolerate the unexpected: unknown event types and events naming unknown entries are
// skipped, never fatal, so older clients survive newer logs.

export type Id = string;
export type Stance = 1 | 2 | 3 | 4 | 5;
export type Outcome = "done" | "let_go";

export interface Attachment {
  kind: "image";
  /** sha256 of the bytes; the file lives in the asset store as `<sha>.<ext>`. */
  sha: string;
  ext: string;
  width?: number;
  height?: number;
}

/** Event payloads, keyed by type. Names are present tense. */
export interface EventData {
  create: { entry: Id; text: string; attachments?: Attachment[] };
  edit: { entry: Id; text: string };
  file: { entry: Id; thread: Id; stance?: Stance };
  unfile: { entry: Id; thread: Id };
  restance: { entry: Id; thread: Id; stance: Stance | null };
  open: { entry: Id };
  resolve: { entry: Id; outcome: Outcome };
  /** Standard tier: which thread you're in. Sessions and the MRU stack derive from these.
   *  Focus is the person's, not the device's: a focus from any device moves you. */
  focus: { thread: Id };
  /** Leaving a thread without entering another: you're in no thread until the next focus.
   *  `reason: "idle"` when the machine sat idle/asleep/locked; `since` is when you actually left. */
  unfocus: { thread: Id; reason?: "idle"; since?: string };
  /** Take an entry out of every view (its facts stay in the log); `restore` brings it back.
   *  This is how creating something is undone. */
  delete: { entry: Id };
  restore: { entry: Id };
  /** Focus tracking on/off, for every device: on, going to a thread records a focus; off, it
   *  only changes what that device shows. */
  track: { on: boolean };
}

export type EventType = keyof EventData;

export interface Envelope<K extends EventType = EventType> {
  id: string;
  type: K;
  /** Schema version of this event's payload. */
  v: 1;
  /** When it was recorded (ISO-8601). */
  at: string;
  /** Who wrote it: "you", or an extension/agent name. */
  actor: string;
  device: string;
  data: EventData[K];
}

export type Ev = { [K in EventType]: Envelope<K> }[EventType];
/** What clients submit; the log stamps id/v/at/actor/device. */
export type Draft = { [K in EventType]: { type: K; data: EventData[K] } }[EventType];

export interface Filing {
  thread: Id;
  at: string;
  /** Stance as first felt (set at filing); never overwritten. */
  felt?: Stance;
  /** Latest reading (restance), if different from felt. */
  read?: Stance | null;
}

export interface Entry {
  id: Id;
  text: string;
  attachments: Attachment[];
  createdAt: string;
  createdBy: string;
  editedAt?: string;
  versions: number;
  /** Threads this entry is filed into. */
  filings: Map<Id, Filing>;
  /** Entries filed into this one (non-empty ⇒ it's a thread). */
  members: Set<Id>;
  state: "none" | "open" | "resolved";
  outcome?: Outcome;
  resolvedAt?: string;
  focusedAt?: string;
  /** Latest thing that happened in or to it (edit, filing into it, focus). */
  activeAt: string;
  deleted?: boolean;
}

/** A stretch of time in one thread, from a focus to whatever ended it. */
export interface Visit {
  thread: Id;
  start: string;
  /** Unset while you're still in it. */
  end?: string;
  /** What ended it: another thread ("switch", with `to`), leaving for no thread, or going away. */
  how?: "switch" | "leave" | "idle";
  to?: Id;
  /** The device the focus came from. */
  device?: string;
}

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
  /** Total events applied (including skipped ones). */
  count = 0;

  apply(ev: Ev): void {
    this.count++;
    switch (ev.type) {
      case "create": {
        if (this.entries.has(ev.data.entry)) return;
        this.entries.set(ev.data.entry, {
          id: ev.data.entry,
          text: ev.data.text ?? "",
          attachments: ev.data.attachments ?? [],
          createdAt: ev.at,
          createdBy: ev.actor,
          versions: 1,
          filings: new Map(),
          members: new Set(),
          state: "none",
          activeAt: ev.at,
        });
        return;
      }
      case "edit": {
        const e = this.entries.get(ev.data.entry);
        if (!e) return;
        e.text = ev.data.text;
        e.editedAt = ev.at;
        e.versions++;
        e.activeAt = ev.at;
        return;
      }
      case "file": {
        const e = this.entries.get(ev.data.entry);
        const t = this.entries.get(ev.data.thread);
        if (!e || !t || e.id === t.id) return;
        if (!e.filings.has(t.id)) e.filings.set(t.id, { thread: t.id, at: ev.at, felt: ev.data.stance });
        t.members.add(e.id);
        t.activeAt = ev.at;
        return;
      }
      case "unfile": {
        const e = this.entries.get(ev.data.entry);
        const t = this.entries.get(ev.data.thread);
        if (!e || !t) return;
        e.filings.delete(t.id);
        t.members.delete(e.id);
        return;
      }
      case "restance": {
        const f = this.entries.get(ev.data.entry)?.filings.get(ev.data.thread);
        if (!f) return;
        if (f.felt === undefined) f.felt = ev.data.stance ?? undefined;
        else f.read = ev.data.stance;
        return;
      }
      case "open": {
        const e = this.entries.get(ev.data.entry);
        if (!e) return;
        e.state = "open";
        e.outcome = undefined;
        e.resolvedAt = undefined;
        e.activeAt = ev.at;
        return;
      }
      case "resolve": {
        const e = this.entries.get(ev.data.entry);
        if (!e) return;
        e.state = "resolved";
        e.outcome = ev.data.outcome;
        e.resolvedAt = ev.at;
        e.activeAt = ev.at;
        return;
      }
      case "delete": {
        const e = this.entries.get(ev.data.entry);
        if (!e) return;
        e.deleted = true;
        if (this.mru[0] === e.id && this.inThread) this.endVisit(ev.at, "leave");
        if (this.mru[0] === e.id) this.inThread = false;
        this.mru = this.mru.filter((id) => id !== e.id);
        return;
      }
      case "restore": {
        const e = this.entries.get(ev.data.entry);
        if (e) e.deleted = false;
        return;
      }
      case "focus": {
        const t = this.entries.get(ev.data.thread);
        if (!t || t.deleted) return;
        const open = this.openVisit();
        if (open?.thread !== t.id) {
          if (open) this.endVisit(ev.at, "switch", t.id);
          this.visits.push({ thread: t.id, start: ev.at, device: ev.device });
        }
        t.focusedAt = ev.at;
        t.activeAt = ev.at;
        this.mru = [t.id, ...this.mru.filter((id) => id !== t.id)];
        this.inThread = true;
        return;
      }
      case "unfocus": {
        if (this.openVisit()?.thread === ev.data.thread) {
          // Going idle is stamped when it's noticed; the visit really ended when you went away.
          this.endVisit(ev.data.reason === "idle" ? (ev.data.since ?? ev.at) : ev.at, ev.data.reason === "idle" ? "idle" : "leave");
        }
        if (this.mru[0] === ev.data.thread) this.inThread = false;
        return;
      }
      case "track":
        this.tracking = ev.data.on;
        return;
      default:
        return; // tolerant reader: unknown types are skipped
    }
  }

  /** The visit you're in now, if any. */
  openVisit(): Visit | undefined {
    const v = this.visits[this.visits.length - 1];
    return v && v.end === undefined ? v : undefined;
  }

  private endVisit(at: string, how: Visit["how"], to?: Id): void {
    const v = this.openVisit();
    if (!v) return;
    v.end = at < v.start ? v.start : at;
    v.how = how;
    if (to) v.to = to;
  }

  /** Time spent in one thread, for its log: its visits, with ones that resume within `gapMs`
   *  of the last (a quick look elsewhere and back) joined into one span. */
  spansIn(thread: Id, gapMs = 120_000): Visit[] {
    const out: Visit[] = [];
    for (const v of this.visits) {
      if (v.thread !== thread) continue;
      const last = out[out.length - 1];
      if (last?.end && Date.parse(v.start) - Date.parse(last.end) < gapMs) {
        last.end = v.end;
        last.how = v.how;
        last.to = v.to;
      } else out.push({ ...v });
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
      const p = this.entries.get(t);
      if (p && !p.deleted) return true;
    }
    return false;
  }

  /** Entries still in view. */
  private live(): Entry[] {
    return [...this.entries.values()].filter((e) => !e.deleted);
  }

  get current(): Entry | undefined {
    return this.inThread ? this.get(this.mru[0]) : undefined;
  }

  /** Threads you've been in, most recent first (the app-switcher stack). */
  stack(): Entry[] {
    return this.mru.map((id) => this.entries.get(id)).filter((e): e is Entry => !!e && !e.deleted);
  }

  /** Every thread: the focus stack first, then the rest by recent activity. */
  threads(): Entry[] {
    const seen = new Set(this.mru);
    const rest = this.live()
      .filter((e) => isThread(e) && !seen.has(e.id))
      .sort((a, b) => cmpDesc(a.activeAt, b.activeAt));
    return [...this.stack(), ...rest];
  }

  /** Every thread that contains this one, transitively (parent, grandparent, …). */
  ancestors(id: Id): Set<Id> {
    const out = new Set<Id>();
    const walk = (x: Id) => {
      for (const parent of this.entries.get(x)?.filings.keys() ?? []) {
        if (out.has(parent) || parent === id) continue; // filings form a graph; don't loop
        out.add(parent);
        walk(parent);
      }
    };
    walk(id);
    return out;
  }

  /** Entries filed into a thread, in the order they were written. */
  members(thread: Id): Entry[] {
    const t = this.entries.get(thread);
    if (!t) return [];
    return [...t.members]
      .map((id) => this.entries.get(id))
      .filter((e): e is Entry => !!e && !e.deleted)
      .sort((a, b) => cmpAsc(a.createdAt, b.createdAt) || cmpAsc(a.id, b.id));
  }

  /** The top of the tree: threads that sit inside no other thread, most recently active first. */
  roots(): Entry[] {
    return this.live()
      .filter((e) => isThread(e) && !this.hasLiveParent(e))
      .sort((a, b) => cmpDesc(a.activeAt, b.activeAt));
  }

  /** Entries filed nowhere: the raw queue. */
  unfiled(): Entry[] {
    return this.live()
      .filter((e) => !isThread(e) && !this.hasLiveParent(e))
      .sort((a, b) => cmpAsc(a.createdAt, b.createdAt));
  }
}

export function isThread(e: Entry): boolean {
  return e.members.size > 0 || e.state !== "none" || e.focusedAt !== undefined;
}

/** First non-empty line, minus markdown heading marks. */
export function titleOf(e: Entry | undefined): string {
  if (!e) return "";
  const line = e.text.split("\n").find((l) => l.trim() !== "") ?? "";
  return line.replace(/^#+\s*/, "").trim() || "Untitled";
}

/** Everything after the title line. */
export function bodyOf(e: Entry | undefined): string {
  if (!e) return "";
  const lines = e.text.split("\n");
  const i = lines.findIndex((l) => l.trim() !== "");
  return i < 0 ? "" : lines.slice(i + 1).join("\n").trim();
}

/** Replace the title line, keeping the body. */
export function withTitle(e: Entry, title: string): string {
  const body = bodyOf(e);
  return body ? `${title}\n\n${body}` : title;
}

/** Current stance of an entry as filed in a thread (latest reading, else as felt). */
export function stanceIn(e: Entry, thread: Id): Stance | undefined {
  const f = e.filings.get(thread);
  if (!f) return undefined;
  if (f.read !== undefined) return f.read ?? undefined;
  return f.felt;
}

const cmpAsc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const cmpDesc = (a: string, b: string) => cmpAsc(b, a);
