// The day's tasks in Today's log: each stretch a task was the current one that day (the pedals,
// pedals.ts), placed among the entries by when it began, so the log tells what you were at as
// well as what you wrote. Hovering one replays it over the screen (main/border.ts). They aren't
// rows: j/k pass over them. Stretches under ten seconds aren't shown.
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
          now: t.id === current && s === spans.at(-1),
          color: taskColor(t.color),
          spans,
        }));
    })
    .sort((a, b) => a.from - b.from);
}

export interface TaskPlaces {
  /** Marks shown before a row of the log, by row index. */
  before: Map<number, TaskMark[]>;
  after: TaskMark[];
  /** The log has no rows, only marks: they want its heading. */
  alone: boolean;
}

/** Each mark before the first of the log's rows written after it began; the rest after them. */
export function placeTasks(marks: readonly TaskMark[], rows: readonly Line[]): TaskPlaces {
  const before = new Map<number, TaskMark[]>();
  let k = 0;
  let logged = 0;
  for (const [i, r] of rows.entries()) {
    if (!isRow(r) || r.depth > 0 || r.section !== "log") continue;
    logged++;
    const at = Date.parse(r.entry.createdAt);
    const here: TaskMark[] = [];
    for (let mk = marks[k]; mk && mk.from <= at; mk = marks[++k]) here.push(mk);
    if (here.length) before.set(i, here);
  }
  return { before, after: marks.slice(k), alone: logged === 0 && marks.length > 0 };
}
