// The day's tasks in Today's log: each stretch a task was the current one that day (the pedals,
// pedals.ts), placed among the entries by when it began, so the log tells what you were at as
// well as what you wrote. Stretches of one task with nothing written between are one line, and
// several lines together fold into one, saying what got the time (open it with a click, or zR).
// Hovering a task's line replays it over the screen (main/border.ts). They aren't rows: j/k pass
// over them. Stretches under ten seconds aren't shown.
import type { Span } from "$shared/attention";
import type { Id, Model } from "$shared/model";
import { dayOf } from "$shared/plan";
import type { Task } from "$shared/tasks";
import { isRow, type Line } from "./outline";
import { taskColor } from "./taskcolors";
import { spansOf } from "./taskwords";

/** A stretch shorter than this (ms) isn't shown. */
const SHORT_MS = 10_000;

export interface TaskMark {
  key: string;
  task: Id;
  from: number;
  to: number;
  /** How long it was current (ms; stretches merged, the time between them aside). */
  ms: number;
  /** It's going on now. */
  now: boolean;
  /** A CSS color. */
  color: string;
  /** The task's stretches, all of them: what hovering replays. */
  spans: Span[];
}

export const tasksOn = (m: Model, day: string): Task[] =>
  m.tasks.list().filter((t) => spansOf(m, t).some((s) => dayOf(s.from) === day));

/** The day's stretches of tasks, oldest first. */
export function taskMarks(m: Model, day: string): TaskMark[] {
  const current = m.tasks.current?.id;
  return tasksOn(m, day)
    .flatMap((t) => {
      const spans = spansOf(m, t);
      return spans
        .filter((s) => dayOf(s.from) === day && s.to - s.from >= SHORT_MS)
        .map((s) => ({
          key: `task:${t.id}:${String(s.from)}`,
          task: t.id,
          from: s.from,
          to: s.to,
          ms: s.to - s.from,
          now: t.id === current && s === spans.at(-1),
          color: taskColor(t.color),
          spans,
        }));
    })
    .sort((a, b) => a.from - b.from);
}

/** Task lines with nothing written between them: one line, or a fold of several. */
export interface TaskGroup {
  key: string;
  marks: TaskMark[];
}

/** Stretches of the same task one after another are one line (shorter ones between left out). */
function merged(marks: readonly TaskMark[]): TaskMark[] {
  const out: TaskMark[] = [];
  for (const mk of marks) {
    const last = out.at(-1);
    if (last?.task === mk.task) out[out.length - 1] = { ...last, to: mk.to, ms: last.ms + mk.ms, now: mk.now };
    else out.push(mk);
  }
  return out;
}

function groupOf(marks: readonly TaskMark[]): TaskGroup | null {
  const first = marks[0];
  return first ? { key: `tasks:${first.key}`, marks: merged(marks) } : null;
}

export interface TaskPlaces {
  /** Task lines shown before a row of the log, by row index. */
  before: Map<number, TaskGroup>;
  after: TaskGroup | null;
  /** The log has no rows, only task lines: they want its heading. */
  alone: boolean;
}

/** Each mark before the first of the log's rows written after it began; the rest after them. */
export function placeTasks(marks: readonly TaskMark[], rows: readonly Line[]): TaskPlaces {
  const before = new Map<number, TaskGroup>();
  let k = 0;
  let logged = 0;
  for (const [i, r] of rows.entries()) {
    if (!isRow(r) || r.depth > 0 || r.section !== "log") continue;
    logged++;
    const at = Date.parse(r.entry.createdAt);
    const here: TaskMark[] = [];
    for (let mk = marks[k]; mk && mk.from <= at; mk = marks[++k]) here.push(mk);
    const g = groupOf(here);
    if (g) before.set(i, g);
  }
  return { before, after: groupOf(marks.slice(k)), alone: logged === 0 && marks.length > 0 };
}

/** Every fold of task lines (for zR). */
export const taskFolds = (p: TaskPlaces): string[] =>
  [...p.before.values(), ...(p.after ? [p.after] : [])].filter((g) => g.marks.length > 1).map((g) => g.key);

/** What got the time in a fold: each task's total, the most first. */
export function totals(marks: readonly TaskMark[], now: number): { task: Id; ms: number }[] {
  const by = new Map<Id, number>();
  for (const mk of marks) by.set(mk.task, (by.get(mk.task) ?? 0) + mk.ms + (mk.now ? now - mk.to : 0));
  return [...by].map(([task, ms]) => ({ task, ms })).sort((a, b) => b.ms - a.ms);
}
