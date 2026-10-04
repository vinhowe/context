// The log in its one agreed order, with the projection kept in step.
//
// Every device ends up holding the same events; for every device to see the same thing, they're
// applied in the same order: by time, then device (for the rare tie across devices), then the
// order that device made them in (which the hub preserves). Events can arrive late (a device
// that was offline syncs hours afterwards); one that belongs before the newest event already
// applied means the projection is rebuilt by replaying, which is cheap.
import { Model, type Ev } from "./model";

function compareEvents(a: Ev, b: Ev): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.device !== b.device) return a.device < b.device ? -1 : 1;
  return 0; // same device, same instant: keep the order they arrived in (the order made)
}

export class Timeline {
  readonly events: Ev[] = [];
  private readonly byId = new Map<string, Ev>();
  model = new Model();

  has(id: string): boolean {
    return this.byId.has(id);
  }

  get(id: string): Ev | undefined {
    return this.byId.get(id);
  }

  /** Put sorted events into their places among the sorted ones (each after any it ties with,
   *  as a stable sort would): a few late events are a splice each, not a sort of the whole log. */
  private merge(added: Ev[]): void {
    if (added.length > 64) {
      this.events.push(...added);
      this.events.sort(compareEvents);
      return;
    }
    let hi = this.events.length;
    for (const e of [...added].reverse()) {
      let lo = 0;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const at = this.events[mid];
        if (at && compareEvents(at, e) <= 0) lo = mid + 1;
        else hi = mid;
      }
      this.events.splice(lo, 0, e);
    }
  }

  /** Take in events (any order, duplicates ignored). Returns what was new, and whether the
   *  projection had to be rebuilt to put something earlier than what it had. */
  add(evs: Ev[]): { added: Ev[]; rebuilt: boolean } {
    const added: Ev[] = [];
    for (const e of evs) {
      if (this.byId.has(e.id)) continue;
      this.byId.set(e.id, e);
      added.push(e);
    }
    added.sort(compareEvents); // stable: same-device ties keep their order
    const first = added[0];
    if (!first) return { added, rebuilt: false };
    const last = this.events[this.events.length - 1];
    if (!last || compareEvents(first, last) >= 0) {
      for (const e of added) {
        this.events.push(e);
        this.model.apply(e);
      }
      return { added, rebuilt: false };
    }
    this.merge(added);
    this.model = new Model();
    for (const e of this.events) this.model.apply(e);
    return { added, rebuilt: true };
  }
}
