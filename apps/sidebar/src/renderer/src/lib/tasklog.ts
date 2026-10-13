// The day's tasks in Today's log: each stretch a task was the current one that day (the pedals,
// pedals.ts), placed among the entries by when it began, so the log tells what you were at as
// well as what you wrote. Stretches of one task with nothing written between are one line, and
// several lines together fold into one, saying how many tasks and what got the time, opened like
// a thread's (l, h, za, zR, or a click). They're lines j/k stop on, though not entries: selecting
// or hovering a task's line replays it over the screen (main/border.ts). Stretches under ten
// seconds aren't shown.
import type { Span } from "$shared/attention";
import type { Id, Model } from "$shared/model";
import { dayOf } from "$shared/plan";
import type { Task } from "$shared/tasks";
import { isRow, type Line, type Section } from "./outline";
import { taskColor } from "./taskcolors";
import { replaySpans, spansOf } from "./taskwords";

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
  /** Its task is the current one: no replay (you're in it). */
  current: boolean;
  /** A CSS color. */
  color: string;
  /** What hovering replays: all its thread's attention (taskwords.ts: replaySpans). */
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
      const replay = replaySpans(m, t); // (hovering replays all the thread's attention)
      return spans
        .filter((s) => dayOf(s.from) === day && s.to - s.from >= SHORT_MS)
        .map((s) => ({
          key: `task:${t.id}:${String(s.from)}`,
          task: t.id,
          from: s.from,
          to: s.to,
          ms: s.to - s.from,
          now: t.id === current && s === spans.at(-1),
          current: t.id === current,
          color: taskColor(t.color),
          spans: replay,
        }));
    })
    .sort((a, b) => a.from - b.from);
}

/** Task lines with nothing written between them: one line, or a fold of several. */
export interface TaskGroup {
  key: string;
  marks: TaskMark[];
}

/** Not entries: Today's log's task lines (tasklog.ts). A fold of several tasks, opened like a
 *  thread's, or one stretch of a task (at the top, or inside a fold). */
export interface TaskFoldLine {
  key: string;
  depth: 0;
  expanded: boolean;
  section: Section;
  tasks: TaskGroup;
}
export interface TaskStretchLine {
  key: string;
  depth: 0 | 1;
  expanded: false;
  section: Section;
  task: TaskMark;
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

/** A group's lines: one stretch as it is; several as a fold, and (open) a line for each. */
function linesOf(g: TaskGroup, open: ReadonlySet<string>): Line[] {
  const [only] = g.marks;
  if (only && g.marks.length === 1) return [{ key: g.key, depth: 0, expanded: false, section: "log", task: only }];
  const expanded = open.has(g.key);
  const fold: Line = { key: g.key, depth: 0, expanded, section: "log", tasks: g };
  if (!expanded) return [fold];
  return [
    fold,
    ...g.marks.map((mk): Line => ({ key: `${g.key}/${mk.key}`, depth: 1, expanded: false, section: "log", task: mk })),
  ];
}

/** Today's rows with the day's task lines among the log's: each group before the first of the
 *  log's rows written after it began, the rest after them all (the log is the last section). */
export function withTasks(rows: readonly Line[], marks: readonly TaskMark[], expanded: readonly string[]): Line[] {
  const open = new Set(expanded);
  const out: Line[] = [];
  let k = 0;
  for (const r of rows) {
    if (isRow(r) && r.depth === 0 && r.section === "log") {
      const at = Date.parse(r.entry.createdAt);
      const here: TaskMark[] = [];
      for (let mk = marks[k]; mk && mk.from <= at; mk = marks[++k]) here.push(mk);
      const g = groupOf(here);
      if (g) out.push(...linesOf(g, open));
    }
    out.push(r);
  }
  const rest = groupOf(marks.slice(k));
  return rest ? [...out, ...linesOf(rest, open)] : out;
}

/** What got the time in a fold: each task's total, the most first. */
export function totals(marks: readonly TaskMark[], now: number): { task: Id; ms: number }[] {
  const by = new Map<Id, number>();
  for (const mk of marks) by.set(mk.task, (by.get(mk.task) ?? 0) + mk.ms + (mk.now ? now - mk.to : 0));
  return [...by].map(([task, ms]) => ({ task, ms })).sort((a, b) => b.ms - a.ms);
}
