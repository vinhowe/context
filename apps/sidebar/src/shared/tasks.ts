// Tasks: the only tracking (docs/working-on-the-plan.md, W11 to W14). A task is a stretch of your
// attention in a thread, named or not. Starting one, or going back to one, makes it the only
// current task (a message to Claude, the phone; once the sidebar's pedals); alongside, it joins those current
// instead; leaving one takes it out of those current; going back to none leaves tasks altogether.
// Each says when (`at`, after the fact too): how a task is from that moment on, the later said over
// the earlier, so "I stopped at 4" corrects, and undo is the same word at the same moment. A task is
// the fact that started it (its id); its color, chosen then from a small palette apart from the
// last few tasks', marks it on screen. A name is an entry linked to it (`name`): a named task is a
// thread, and a row of the day's plan runs while a task named by it is current (dayrows.ts).
import type { Draft, Envelope, Ev, Id } from "./events";
import { checkFact } from "./livestore/facts";

/** A stretch of time (ms). */
interface Span {
  from: number;
  to: number;
}

/** How many colors tasks are given. */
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
  /** When it's been current (ms), not counting now. */
  spans: Span[];
}

/** From a moment on (ms), current or not. */
interface Mark {
  at: number;
  on: boolean;
}

/** How it is from each mark on, once another is said: anything said for that moment or later is
 *  said over. */
function sayOver(marks: readonly Mark[], m: Mark): Mark[] {
  const out = marks.filter((x) => x.at < m.at);
  if ((out.at(-1)?.on ?? false) !== m.on) out.push(m);
  return out;
}

/** When it was current, from its marks: closed spans, and since when it still is (if it is). */
function spansOf(marks: readonly Mark[]): { spans: Span[]; since?: number } {
  const spans: Span[] = [];
  let since: number | undefined;
  for (const m of marks) {
    if (m.on) since = m.at;
    else if (since !== undefined) {
      spans.push({ from: since, to: m.at });
      since = undefined;
    }
  }
  return { spans, ...(since === undefined ? {} : { since }) };
}

/** How long a task has been current, all told, not counting now. */
export const timeIn = (t: Task): number => t.spans.reduce((ms, s) => ms + s.to - s.from, 0);

/** How the tasks stand, from their facts in order. */
class TaskState {
  private readonly byId = new Map<Id, Task>();
  private readonly names = new Set<Id>();
  private readonly dropped = new Set<Id>();
  private readonly marks = new Map<Id, Mark[]>();
  /** The current tasks, since when (ms), in the order they became current: the first is where you
   *  are, the others alongside. */
  private readonly on = new Map<Id, number>();

  /** From `at` on, `id` is current or not. */
  private say(id: Id, m: Mark): void {
    const t = this.byId.get(id);
    if (!t) return;
    const marks = sayOver(this.marks.get(id) ?? [], m);
    this.marks.set(id, marks);
    const { spans, since } = spansOf(marks);
    t.spans = spans;
    if (since === undefined) this.on.delete(id);
    else this.on.set(id, since); // (one already current keeps its place among them)
  }

  /** From `at`, `id` is current (none: no task is); alongside, the others stay. */
  private become(id: Id | null, at: number, alongside = false): void {
    if (!alongside) for (const other of [...this.on.keys()]) if (other !== id) this.say(other, { at, on: false });
    if (id) this.say(id, { at, on: true });
  }

  get(id: Id): Task | undefined {
    return this.byId.get(id);
  }

  /** Where you are: the first of the current tasks. */
  get current(): Task | undefined {
    const first = this.on.keys().next();
    return first.done ? undefined : this.byId.get(first.value);
  }

  /** Every current task, where you are first, then those alongside. */
  get currents(): Task[] {
    return [...this.on.keys()].flatMap((id) => this.byId.get(id) ?? []);
  }

  /** When it was current (ms): closed spans, and since when it still is. */
  stretchesOf(id: Id): { from: number; to?: number }[] {
    const t = this.byId.get(id);
    if (!t) return [];
    const now = this.on.get(id);
    return [...t.spans, ...(now === undefined ? [] : [{ from: now }])];
  }

  /** The tasks a thread names (a row's entry: the tasks it runs by). */
  namedBy(entry: Id): Task[] {
    return this.list().filter((t) => t.name === entry);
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
    if (this.on.has(t.id)) return Infinity;
    return t.spans.at(-1)?.to ?? Date.parse(t.at);
  }

  /** Every task (not dropped), the most recently current first. */
  recent(): Task[] {
    return this.list().sort((a, b) => this.lastAt(b) - this.lastAt(a));
  }

  start({ id, at, data }: Envelope<"task">): void {
    this.byId.set(id, {
      id,
      at,
      color: data.color,
      from: data.from,
      spans: [],
      ...(data.name ? { name: data.name } : {}),
    });
    if (data.name) this.names.add(data.name);
    this.become(id, Date.parse(data.at ?? at), data.alongside === true);
  }

  back({ at, data }: Envelope<"back">): void {
    const when = Date.parse(data.at ?? at);
    const to = data.task;
    if (to === undefined) this.become(null, when);
    else if (this.byId.has(to) && !this.dropped.has(to)) this.become(to, when, data.alongside === true);
  }

  leave({ at, data }: Envelope<"leave">): void {
    this.say(data.task, { at: Date.parse(data.at ?? at), on: false });
  }

  drop({ at, data }: Envelope<"drop">): void {
    this.dropped.add(data.task);
    this.say(data.task, { at: Date.parse(at), on: false });
  }

  name({ data }: Envelope<"name">): void {
    const t = this.byId.get(data.task);
    if (!t) return;
    t.name = data.entry;
    this.names.add(data.entry);
  }

  /** A task fact, as it comes. */
  apply(e: Ev): void {
    if (e.type === "task") this.start(e);
    else if (e.type === "back") this.back(e);
    else if (e.type === "leave") this.leave(e);
    else if (e.type === "drop") this.drop(e);
    else if (e.type === "name") this.name(e);
  }

  /** What puts the tasks back as they are now, from `at` (ISO) on: undo's (W14). */
  asNow(at: string): Extract<Draft, { type: "back" }>[] {
    const [first, ...others] = [...this.on.keys()];
    return [
      { type: "back", data: { ...(first === undefined ? {} : { task: first }), at } },
      ...others.map((task): Extract<Draft, { type: "back" }> => ({
        type: "back",
        data: { task, at, alongside: true },
      })),
    ];
  }
}

/** A task fact's row as the fact it was (its data parsed; checked after). */
function factFrom(r: unknown): unknown {
  if (typeof r !== "object" || r === null) return null;
  const row = r as Record<string, unknown>;
  try {
    return { ...row, data: JSON.parse(String(row.data)) as unknown };
  } catch {
    return null;
  }
}

/** The tasks as their facts say (livestore/tasklog.ts), worked out when asked (again after a task
 *  fact: `stale`). */
export class Tasks {
  private kept: TaskState | null = null;

  private readonly rows: () => readonly unknown[];

  constructor(rows: () => readonly unknown[]) {
    this.rows = rows;
  }

  stale(): void {
    this.kept = null;
  }

  private get s(): TaskState {
    if (this.kept) return this.kept;
    const s = new TaskState();
    for (const r of this.rows()) {
      const e = checkFact(factFrom(r));
      if (e) s.apply(e);
    }
    return (this.kept = s);
  }

  get(id: Id): Task | undefined {
    return this.s.get(id);
  }

  /** Where you are: the first of the current tasks. */
  get current(): Task | undefined {
    return this.s.current;
  }

  /** Every current task, where you are first, then those alongside. */
  get currents(): Task[] {
    return this.s.currents;
  }

  /** When it was current (ms): closed spans, and since when it still is. */
  stretchesOf(id: Id): { from: number; to?: number }[] {
    return this.s.stretchesOf(id);
  }

  /** The tasks a thread names (a row's entry: the tasks it runs by). */
  namedBy(entry: Id): Task[] {
    return this.s.namedBy(entry);
  }

  /** Does this entry name a task? */
  isName(entry: Id): boolean {
    return this.s.isName(entry);
  }

  /** Every task (not dropped), oldest first. */
  list(): Task[] {
    return this.s.list();
  }

  /** Every task (not dropped), the most recently current first. */
  recent(): Task[] {
    return this.s.recent();
  }

  /** What puts the tasks back as they are now, from `at` (ISO) on: undo's (W14). */
  asNow(at: string): Extract<Draft, { type: "back" }>[] {
    return this.s.asNow(at);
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
