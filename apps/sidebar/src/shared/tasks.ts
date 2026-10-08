// Tasks: what the pedals mark. F13 is "starting something else", F16 "back". A task is a stretch
// of your attention, named or not, in a thread or not; the pedals keep a stack of them, so going
// back is always one press. A task is the fact that started it (its id); its color, chosen then
// from a small palette apart from the last few tasks', marks it on screen. A name is an ordinary
// entry, linked to it (`name`), so it can be edited and searched like any other, but it isn't
// in No thread: it belongs to its task.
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
  /** Tasks under way, the current one last. */
  stack: Id[] = [];
  /** The current task, since when (ms). */
  private on: { id: Id; since: number } | null = null;

  /** The stack changed at `at`: the task that was current has had its time; whichever is now, starts. */
  private moved(at: string): void {
    const t = Date.parse(at);
    const was = this.on && this.byId.get(this.on.id);
    if (was && this.on && t > this.on.since) was.spans.push({ from: this.on.since, to: t });
    const top = this.stack.at(-1);
    this.on = top ? { id: top, since: t } : null;
  }

  get(id: Id): Task | undefined {
    return this.byId.get(id);
  }

  get current(): Task | undefined {
    const id = this.stack.at(-1);
    return id ? this.byId.get(id) : undefined;
  }

  /** Does this entry name a task? */
  isName(entry: Id): boolean {
    return this.names.has(entry);
  }

  /** Every task (not dropped), newest last. */
  list(): Task[] {
    return [...this.byId.values()].filter((t) => !this.dropped.has(t.id));
  }

  start({ id, at, data }: Envelope<"task">): void {
    this.byId.set(id, { id, at, color: data.color, from: data.from, spans: [] });
    this.stack = [...this.stack, id];
    this.moved(at);
  }

  back({ at, data }: Envelope<"back">): void {
    const to = data.task;
    if (to === undefined) this.stack = this.stack.slice(0, -1);
    else if (this.byId.has(to)) this.stack = [...this.stack.filter((t) => t !== to), to];
    this.moved(at);
  }

  drop({ data }: Envelope<"drop">): void {
    this.dropped.add(data.task);
    this.stack = this.stack.filter((t) => t !== data.task);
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
