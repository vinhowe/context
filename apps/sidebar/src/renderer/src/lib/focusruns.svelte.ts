// Runs of time in a thread, in its log (outline.ts's marks): two or more stretches with nothing
// written between them, on one day, fold into one line saying how many and how long in all, as
// Today folds a run of tasks (tasklog.ts); a click opens it. The stretch going on now stands on
// its own. Which runs are open is this window's, not a fact.
import { SvelteSet } from "svelte/reactivity";
import type { Mark } from "./outline";

export interface MarkRun {
  key: string;
  marks: Mark[];
  /** The time in all (ms). */
  ms: number;
}

export const openRuns = new SvelteSet<string>();

const took = (m: Mark): number => (m.span.end ? Date.parse(m.span.end) - Date.parse(m.span.start) : 0);

/** The marks, each run of ended stretches on one day as one. */
export function runsOf(marks: readonly Mark[]): (Mark | MarkRun)[] {
  const out: (Mark | MarkRun)[] = [];
  let run: Mark[] = [];
  const flush = (): void => {
    const [first] = run;
    if (first && run.length > 1)
      out.push({ key: `run:${first.key}`, marks: run, ms: run.reduce((s, m) => s + took(m), 0) });
    else out.push(...run);
    run = [];
  };
  for (const m of marks) {
    if (!m.span.end || m.day) flush();
    if (m.span.end) run.push(m);
    else out.push(m);
  }
  flush();
  return out;
}

export const isRun = (m: Mark | MarkRun): m is MarkRun => "marks" in m;
