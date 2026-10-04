// The generator's state while it lives through a stretch of days: the log so far, the clock, and
// what a person would remember (which threads are live and how much they're used, what's
// pinned), so every event it makes is one the model accepts.
import type { Ev, EventData, EventType, Id, Stance } from "../../src/shared/events.ts";
import { entryText, idAt, Rng, threadTitle } from "./random.ts";

export class World {
  readonly r: Rng;
  readonly evs: Ev[] = [];
  /** The clock (ms), only ever moving forward. */
  t: number;
  /** Nothing is made after this (the generated log ends just before "now"). */
  end: number;
  /** Live threads, the most used first (new ones go in somewhere along it). */
  readonly threads: Id[] = [];
  /** Threads opened as pursuits (the ones a day's plan picks from). */
  readonly pursuits = new Set<Id>();
  /** What's in each thread, for pins and filing. */
  readonly members = new Map<Id, Id[]>();
  readonly pins: { entry: Id; thread: Id | null }[] = [];
  current: Id | null = null;

  constructor(seed: number, start: number, end: number) {
    this.r = new Rng(seed);
    this.t = start;
    this.end = end;
  }

  get done(): boolean {
    return this.t >= this.end;
  }

  /** Move the clock on by about `minutes`. */
  wait(minutes: number): void {
    this.t += Math.round(minutes * 60_000 * (0.5 + this.r.next()));
  }

  /** Made, unless the log has ended. */
  emit<K extends EventType>(type: K, data: EventData[K], device = "photon"): boolean {
    if (this.done) return false;
    this.t += this.r.int(200, 4000);
    const ev = { id: idAt(this.r, this.t), type, v: 1, at: new Date(this.t).toISOString(), actor: "you", device, data };
    this.evs.push(ev as Ev);
    return true;
  }

  newId(): Id {
    return idAt(this.r, this.t);
  }

  /** A new thread: a pursuit (opened) or a container, sometimes inside another. */
  newThread(): Id {
    const id = this.newId();
    this.emit("create", { entry: id, text: threadTitle(this.r) });
    if (this.r.chance(0.6)) {
      this.emit("open", { entry: id });
      this.pursuits.add(id);
    }
    const parent = this.threads.length && this.r.chance(0.15) ? this.r.pick(this.threads) : null;
    if (parent) this.file(id, parent);
    this.threads.splice(this.r.int(0, this.threads.length), 0, id);
    this.members.set(id, []);
    return id;
  }

  file(entry: Id, thread: Id, stance?: Stance): void {
    this.emit("file", { entry, thread, ...(stance ? { stance } : {}) });
    this.members.get(thread)?.push(entry);
  }

  /** Something written: in the thread you're in (else a popular one), or now and then nowhere. */
  write(): Id {
    const id = this.newId();
    const device = this.r.chance(0.1) ? "phone" : "photon";
    this.emit("create", { entry: id, text: entryText(this.r) }, device);
    if (this.r.chance(0.03) || !this.threads.length) return id;
    const thread = this.current && this.r.chance(0.8) ? this.current : this.r.skewed(this.threads);
    this.file(id, thread, this.r.chance(0.4) ? (this.r.int(1, 5) as Stance) : undefined);
    if (this.r.chance(0.05)) this.file(id, this.r.skewed(this.threads));
    if (this.r.chance(0.05)) this.emit("edit", { entry: id, text: entryText(this.r) });
    return id;
  }

  focus(thread: Id): void {
    if (this.current !== thread && this.emit("focus", { thread })) this.current = thread;
  }

  leave(reason?: "idle"): void {
    if (!this.current) return;
    const since = reason ? new Date(this.t - 20 * 60_000).toISOString() : undefined;
    if (this.emit("unfocus", { thread: this.current, ...(reason ? { reason, ...(since ? { since } : {}) } : {}) }))
      this.current = null;
  }

  /** A thread finished or let go: off the live list. */
  resolve(thread: Id): void {
    this.emit("resolve", { entry: thread, outcome: this.r.chance(0.7) ? "done" : "let_go" });
    this.pursuits.delete(thread);
    this.threads.splice(this.threads.indexOf(thread), 1);
    if (this.current === thread) this.leave();
  }

  /** A random entry already filed in a thread, with that thread. */
  filed(): { entry: Id; thread: Id } | undefined {
    const thread = this.r.skewed(this.threads);
    const ids = this.members.get(thread) ?? [];
    return ids.length ? { entry: this.r.pick(ids), thread } : undefined;
  }
}
