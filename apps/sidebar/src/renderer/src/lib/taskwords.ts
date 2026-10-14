// What tasks are called, wherever they're shown (the picker, the row of bubbles at the bottom of
// the screen): a task's name, else the window most in front while it was current (the window
// history, main/attention.ts: "Xcode, Context"), else when it was ("10:40, 7m").
import { windowWords, type Span } from "$shared/attention";
import type { Bubble, TaskStrip } from "$shared/ipc";
import { titleOf, type Model } from "$shared/model";
import { timeIn, type Task } from "$shared/tasks";
import { latestIn, threadOf } from "$shared/taskthreads";
import { onIt, waiting } from "$shared/waits";
import { NO_TASK, taskColor } from "./taskcolors";
import { duration, stamp } from "./time";

/** Tasks before the current one in the row of bubbles. */
const RECENT_SHOWN = 4;

export const nameOf = (m: Model, t: Task): string | null => {
  const e = t.name ? m.get(t.name) : undefined;
  return e && !e.deleted ? titleOf(e) : null;
};

/** When a task was: "10:40, 7m" (no length under a second). Its length is the time that counted
 *  (`ms`, from the window history: the pedal box and away aside), else its time as current. */
export const whenOf = (t: Task, ms = timeIn(t)): string =>
  [stamp(t.at), ms >= 1000 ? duration(ms) : null].filter(Boolean).join(", ");

/** What a task is called when it has no name (its top window, else when it was), and how long it
 *  counted. */
export interface Called {
  label: string;
  ms: number;
}

/** A task's stretches as the current one, the one going on now included. */
export function spansOf(m: Model, t: Task): Span[] {
  const since = m.tasks.current?.id === t.id ? m.tasks.currentSince : undefined;
  return since === undefined ? t.spans : [...t.spans, { from: since, to: Date.now() }];
}

/** Attention to a thread that comes back within this long (a quick look elsewhere) is one visit. */
const RESUME_MS = 120_000;

/** What replaying a task shows: your last visit to its thread (docs/the-model.md), from when you
 *  came to it, through any of its tasks or a look into it, to when you left (a quick look elsewhere
 *  and back is the same visit); an unnamed task, its own last stretch. */
export function replaySpans(m: Model, t: Task): Span[] {
  const thread = threadOf(m, t)?.id;
  if (!thread) return spansOf(m, t).slice(-1);
  const now = Date.now();
  const all = [
    ...m.tasks.namedBy(thread).flatMap((x) => spansOf(m, x)),
    ...m.visits
      .filter((v) => v.thread === thread)
      .map((v) => ({ from: Date.parse(v.start), to: v.end ? Date.parse(v.end) : now })),
  ].sort((a, b) => a.from - b.from);
  let last: Span | undefined;
  for (const s of all) {
    if (last && s.from <= last.to + RESUME_MS) last.to = Math.max(last.to, s.to);
    else last = { ...s };
  }
  return last ? [last] : [];
}

/** For each of `tasks`: what it's called without a name (its top window, else when it was), and
 *  how long it counted (from the window history; without one, its time as current). */
export async function called(m: Model, tasks: readonly Task[]): Promise<Map<string, Called>> {
  const front = await window.sidebar.topWindows(tasks.map((t) => spansOf(m, t)));
  return new Map(
    tasks.map((t, i) => {
      const f = front[i];
      const counted = f?.ms ?? 0;
      const ms = counted > 0 ? counted : timeIn(t);
      const top = f?.windows[0];
      return [t.id, { label: top ? windowWords(top) : whenOf(t, ms), ms }];
    }),
  );
}

/** A task left unnamed that counted under this long (ms) isn't listed: a press that went nowhere. */
const FLEETING_MS = 10_000;

export const fleeting = (m: Model, t: Task, names: ReadonlyMap<string, Called>): boolean =>
  !nameOf(m, t) && (names.get(t.id)?.ms ?? timeIn(t)) < FLEETING_MS;

/** What a task is called: its name, else what `called` found. */
export const callOf = (m: Model, t: Task, names: ReadonlyMap<string, Called>): string =>
  nameOf(m, t) ?? names.get(t.id)?.label ?? whenOf(t);

type Waited = NonNullable<Bubble["waiting"]>;

/** Where something waits on you (waits.ts), the longest waiting first, unless you're on it now (its
 *  task current, and not on X, say): by each thread's latest task, or by the thread itself if it's
 *  never been one. */
export function waitedOn(m: Model): Map<string, Waited> {
  const out = new Map<string, Waited>();
  for (const w of waiting(m)) {
    if (onIt(m, w.thread)) continue; // you're on it: no need to call you
    const key = latestIn(m, w.thread)?.id ?? w.thread;
    const about = w.about ? m.get(w.about) : undefined;
    const says = about && !about.deleted ? { says: titleOf(about) } : {};
    if (!out.has(key)) out.set(key, { since: w.since, for: w.for, ...says });
  }
  return out;
}

/** A thread waited on that's never been a task: itself, in no task's color. */
function threadBubble(m: Model, id: string, w: Waited): Bubble[] {
  const t = m.get(id);
  return t ? [{ id, color: NO_TASK, label: titleOf(t), named: true, spans: [], waiting: w }] : [];
}

/** The row at the bottom of the screen: the last few tasks, then those something waits on you in,
 *  then the current one (if any). */
export async function taskStrip(m: Model): Promise<TaskStrip | null> {
  const current = m.tasks.current;
  const waits = waitedOn(m);
  const waited = [...waits.keys()].flatMap((id) => (id === current?.id ? [] : (m.tasks.get(id) ?? [])));
  const threads = [...waits].flatMap(([id, w]) => (m.tasks.get(id) ? [] : threadBubble(m, id, w)));
  // A few more than are shown: tasks called the same (the same window) show once, the latest.
  const candidates = m.tasks
    .recent()
    .filter((t) => t.id !== current?.id && !waits.has(t.id))
    .slice(0, RECENT_SHOWN * 3);
  if (!current && !candidates.length && !waited.length && !threads.length) return null;
  const names = await called(m, [...candidates, ...waited, ...(current ? [current] : [])]);
  const bubble = (t: Task): Bubble => {
    const w = waits.get(t.id);
    return {
      id: t.id,
      color: taskColor(t.color),
      label: callOf(m, t, names),
      named: nameOf(m, t) !== null,
      spans: replaySpans(m, t),
      ...(w ? { waiting: w } : {}),
    };
  };
  const now = current ? bubble(current) : null;
  const waitedBubbles = [...waited.map(bubble), ...threads].sort(
    (a, b) => (a.waiting?.since ?? 0) - (b.waiting?.since ?? 0),
  );
  const seen = new Set([now, ...waitedBubbles].flatMap((b) => (b ? [b.label] : [])));
  const recent = candidates
    .filter((t) => !fleeting(m, t, names))
    .map(bubble)
    .filter((b) => !seen.has(b.label) && Boolean(seen.add(b.label)))
    .slice(0, RECENT_SHOWN)
    .reverse();
  return { current: now, recent, waiting: waitedBubbles };
}
