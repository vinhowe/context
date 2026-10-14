// Something waiting on you in a thread: a Claude Code session that finished its turn or is stuck
// until you answer it (the gateway says, from its hooks), a watched page that changed (Context
// says), and nothing done about it since. Each `wait` says it for what's waiting (`from`), the latest
// standing; it's over once that says so (you answered the session: the gateway says null), or you go
// to its thread (a visit to it, or a switch to one of its tasks), and a wait half a day old has
// lapsed (a session left for good). The tasks' row shows a thread waiting next to the current task,
// asking to be gone to (main/borderpage.ts).
import type { Envelope, EventData, Id } from "./events";
import type { Draft, Model } from "./model";

type WaitFor = NonNullable<EventData["wait"]["for"]>;

export interface Wait {
  thread: Id;
  for: WaitFor;
  /** Since when (ms). */
  since: number;
  /** The entry that says what, if one does. */
  about?: Id;
}

/** A wait this old has lapsed. */
const LAPSE_MS = 12 * 3600_000;

export class Waits {
  private readonly byFrom = new Map<string, Wait & { from: string }>();

  say({ at, data }: Envelope<"wait">): void {
    if (!data.from) return; // (earlier ones said `session`, and have lapsed)
    if (data.for === null) {
      this.byFrom.delete(data.from);
      return;
    }
    const since = Date.parse(data.at ?? at);
    const about = data.about ? { about: data.about } : {};
    this.byFrom.set(data.from, { from: data.from, thread: data.thread, for: data.for, since, ...about });
  }

  /** What's waiting in `thread`, as last said (gone to since or not). */
  fromIn(thread: Id): string[] {
    return [...this.byFrom.values()].filter((w) => w.thread === thread).map((w) => w.from);
  }

  /** What `from` waits for, as last said (gone to since or not). */
  of(from: string): Wait | undefined {
    return this.byFrom.get(from);
  }

  all(): Iterable<Wait> {
    return this.byFrom.values();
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

/** Of two waits in one thread, which it's for: an answer first, then news, then a reply. */
const FIRST: readonly WaitFor[] = ["answer", "news", "reply"];

/** Two waits in one thread as one: since the first began, for what matters most, about the latest
 *  entry said. */
function together(was: Wait | undefined, w: Wait): Wait {
  if (!was) return w;
  const about = w.about ?? was.about;
  return {
    thread: w.thread,
    for: FIRST.indexOf(was.for) < FIRST.indexOf(w.for) ? was.for : w.for,
    since: Math.min(was.since, w.since),
    ...(about ? { about } : {}),
  };
}

/** The threads waiting on you now, the longest waiting first. */
export function waiting(m: Model, now = Date.now()): Wait[] {
  const byThread = new Map<Id, Wait>();
  for (const w of m.waits.all()) {
    if (lasting(m, w, now)) byThread.set(w.thread, together(byThread.get(w.thread), w));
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
  thread === null ? [] : m.waits.fromIn(thread).map((from) => ({ type: "wait", data: { from, thread, for: null } }));

/** The model's applier for waits. */
export const WAIT_APPLY: { wait: (m: Model, ev: Envelope<"wait">) => void } = {
  wait: (m, ev) => {
    m.waits.say(ev);
  },
};
