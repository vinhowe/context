// Claude waiting on you: a Claude Code session in a thread has finished its turn, or is stuck
// until you answer it (a permission, a question), and nothing has happened since (the gateway
// says, from the session's hooks). Each `wait` says it for its session, the latest standing; it's
// over once you answer the session (the gateway says null), or go to its thread (a visit to it, or
// a switch to one of its tasks), and a wait half a day old has lapsed (a session left for good).
// The tasks' row shows a thread waiting next to the current task, asking to be gone to
// (main/borderpage.ts).
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Model } from "./model";

type WaitFor = NonNullable<EventData["wait"]["for"]>;

export interface Wait {
  thread: Id;
  for: WaitFor;
  /** Since when (ms). */
  since: number;
}

/** A wait this old has lapsed. */
const LAPSE_MS = 12 * 3600_000;

export class Waits {
  private readonly bySession = new Map<string, Wait & { session: string }>();

  say({ at, data }: Envelope<"wait">): void {
    if (data.for === null) {
      this.bySession.delete(data.session);
      return;
    }
    const since = Date.parse(data.at ?? at);
    this.bySession.set(data.session, { session: data.session, thread: data.thread, for: data.for, since });
  }

  /** The sessions waiting in `thread`, as last said (gone to since or not). */
  sessionsIn(thread: Id): string[] {
    return [...this.bySession.values()].filter((w) => w.thread === thread).map((w) => w.session);
  }

  /** The session's wait, as last said (gone to since or not). */
  of(session: string): Wait | undefined {
    return this.bySession.get(session);
  }

  all(): Iterable<Wait> {
    return this.bySession.values();
  }
}

/** Gone to `thread` after `since`: a visit to it begun, or one of its tasks made current. */
function goneTo(m: Model, thread: Id, since: number): boolean {
  if (m.visits.some((v) => v.thread === thread && Date.parse(v.start) > since)) return true;
  return m.tasks.namedBy(thread).some((t) => m.tasks.stretchesOf(t.id).some((s) => s.from > since));
}

/** Still waiting at `now`: its thread still there, not gone to since, and not lapsed. */
function lasting(m: Model, w: Wait, now: number): boolean {
  const t = m.get(w.thread);
  return !!t && !t.deleted && now - w.since <= LAPSE_MS && !goneTo(m, w.thread, w.since);
}

/** The threads Claude waits on you in now, the longest waiting first: each since its first
 *  session began waiting, and for an answer if any session there is stuck on one. */
export function waiting(m: Model, now = Date.now()): Wait[] {
  const byThread = new Map<Id, Wait>();
  for (const w of m.waits.all()) {
    if (!lasting(m, w, now)) continue;
    const was = byThread.get(w.thread);
    byThread.set(w.thread, {
      thread: w.thread,
      for: was?.for === "answer" ? "answer" : w.for,
      since: Math.min(was?.since ?? w.since, w.since),
    });
  }
  return [...byThread.values()].sort((a, b) => a.since - b.since);
}

/** You're on `thread` now: one of its tasks is current, and nothing else has your attention (no
 *  look at an app going on, no visit to another thread). Waiting there, it needn't call you. */
export function onIt(m: Model, thread: Id, now = Date.now()): boolean {
  const visit = m.openVisit();
  if (visit && visit.thread !== thread) return false;
  if (m.looks.all(now).some((l) => l.going)) return false;
  return m.tasks.currents.some((t) => t.name === thread);
}

/** Gone to `thread` on purpose (back to its task, even the current one): the waits there answered. */
export const answeredIn = (m: Model, thread: Id | null): Draft[] =>
  thread === null
    ? []
    : m.waits.sessionsIn(thread).map((session) => ({ type: "wait", data: { session, thread, for: null } }));

/** The model's applier for waits. */
export const WAIT_APPLY: { wait: (m: Model, ev: Envelope<"wait">) => void } = {
  wait: (m, ev) => {
    m.waits.say(ev);
  },
};
