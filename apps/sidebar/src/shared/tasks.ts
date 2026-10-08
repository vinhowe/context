// Tasks: what the pedals mark. F13 is "starting something else", F16 "back". A task is a stretch
// of your attention, named or not, in a thread or not; the pedals keep a stack of them, so going
// back is always one press. A task is the fact that started it (its id); its color, chosen then
// from a small palette apart from the last few tasks', marks it on screen. A name is an ordinary
// entry, linked to it (`name`), so it can be edited and searched like any other, but it isn't
// in No thread: it belongs to its task.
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
}

export class Tasks {
  private readonly byId = new Map<Id, Task>();
  private readonly names = new Set<Id>();
  /** Tasks under way, the current one last. */
  stack: Id[] = [];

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

  /** Every task, newest last. */
  list(): Task[] {
    return [...this.byId.values()];
  }

  start({ id, at, data }: Envelope<"task">): void {
    this.byId.set(id, { id, at, color: data.color, from: data.from });
    this.stack = [...this.stack, id];
  }

  back({ data }: Envelope<"back">): void {
    const to = data.task;
    if (to === undefined) this.stack = this.stack.slice(0, -1);
    else if (this.byId.has(to)) this.stack = [...this.stack.filter((t) => t !== to), to];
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
};
