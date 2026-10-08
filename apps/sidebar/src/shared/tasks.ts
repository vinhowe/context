// Tasks: what the pedals mark. A task is a stretch of your attention, named or not, in a thread
// or not. F13 starts one (it's current from then); F16 picks an earlier one to go back to (the
// last one first), or, pressed twice, leaves tasks altogether (none current: "untasked"). Not a
// stack: going back is choosing, and the last task is a keypress away, not a default. A task is
// the fact that started it (its id); its color, chosen then from a small palette apart from the
// last few tasks', marks it on screen. A name is an ordinary entry, linked to it (`name`), so it
// can be edited and searched like any other, but it isn't in No thread: it belongs to its task.
import type { Span } from "./attention";
import type { Envelope, Id } from "./events";
import type { Model } from "./model";

/** How many colors tasks are given (the palette itself is the screen's: taskcolors.ts). */
export const TASK_COLORS = 12;
/** A new task's color differs from this many tasks' before it. */
const APART = 6;

export interface Task {
  id: Id;
  at: string;
  color: number;
  /** The thread you were in when you started it. */
  from: Id | null;
  /** The entry that names it. */
  name?: Id;
  /** When it's been the current task (ms), not counting now: how it's told by its windows. */
  spans: Span[];
}

/** How long a task has been the current one, all told, not counting now. */
export const timeIn = (t: Task): number => t.spans.reduce((ms, s) => ms + s.to - s.from, 0);

export class Tasks {
  private readonly byId = new Map<Id, Task>();
  private readonly names = new Set<Id>();
  private readonly dropped = new Set<Id>();
  /** The current task, since when (ms); null: untasked. */
  private on: { id: Id; since: number } | null = null;

  /** At `at`, `id` becomes the current task (null: none): the one that was has had its time. */
  private become(id: Id | null, at: string): void {
    const t = Date.parse(at);
    const was = this.on && this.byId.get(this.on.id);
    if (was && this.on && t > this.on.since) was.spans.push({ from: this.on.since, to: t });
    this.on = id ? { id, since: t } : null;
  }

  get(id: Id): Task | undefined {
    return this.byId.get(id);
  }

  get current(): Task | undefined {
    return this.on ? this.byId.get(this.on.id) : undefined;
  }

  /** Since when the current task has been current (ms). */
  get currentSince(): number | undefined {
    return this.on?.since;
  }

  /** Does this entry name a task? */
  isName(entry: Id): boolean {
    return this.names.has(entry);
  }

  /** Every task (not dropped), oldest first. */
  list(): Task[] {
    return [...this.byId.values()].filter((t) => !this.dropped.has(t.id));
  }

  /** When a task was last current (ms): now, if it is. */
  private lastAt(t: Task): number {
    if (this.on?.id === t.id) return Infinity;
    return t.spans.at(-1)?.to ?? Date.parse(t.at);
  }

  /** Every task (not dropped), the most recently current first. */
  recent(): Task[] {
    return this.list().sort((a, b) => this.lastAt(b) - this.lastAt(a));
  }

  start({ id, at, data }: Envelope<"task">): void {
    this.byId.set(id, { id, at, color: data.color, from: data.from, spans: [] });
    this.become(id, at);
  }

  back({ at, data }: Envelope<"back">): void {
    const to = data.task;
    if (to === undefined) this.become(null, at);
    else if (this.byId.has(to) && !this.dropped.has(to)) this.become(to, at);
  }

  drop({ at, data }: Envelope<"drop">): void {
    this.dropped.add(data.task);
    if (this.on?.id === data.task) this.become(null, at);
  }

  name({ data }: Envelope<"name">): void {
    const t = this.byId.get(data.task);
    if (!t) return;
    t.name = data.entry;
    this.names.add(data.entry);
  }
}

/** A color for a new task: at random, from those the last few tasks haven't got. */
export function freshColor(tasks: Tasks, random: () => number = Math.random): number {
  const used = new Set(
    tasks
      .list()
      .slice(-APART)
      .map((t) => t.color),
  );
  const free = Array.from({ length: TASK_COLORS }, (_, i) => i).filter((i) => !used.has(i));
  return free[Math.floor(random() * free.length)] ?? 0;
}

/** The model's appliers for tasks. */
export const TASK_APPLY: {
  task: (m: Model, ev: Envelope<"task">) => void;
  back: (m: Model, ev: Envelope<"back">) => void;
  name: (m: Model, ev: Envelope<"name">) => void;
  drop: (m: Model, ev: Envelope<"drop">) => void;
} = {
  task: (m, ev) => {
    m.tasks.start(ev);
  },
  back: (m, ev) => {
    m.tasks.back(ev);
  },
  name: (m, ev) => {
    if (m.entries.has(ev.data.entry)) m.tasks.name(ev);
  },
  drop: (m, ev) => {
    m.tasks.drop(ev);
  },
};
