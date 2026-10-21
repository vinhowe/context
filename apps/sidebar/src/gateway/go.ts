// What a Claude Code prompt asks of the threads, as facts: go to a thread by name (a path of
// names, each found inside the one before, any that finds nothing made there), or be in the
// thread the session is already in. Facts only; the gateway stamps and sends them (log.ts).
import { newId } from "../shared/ids";
import { titleOf, type Draft, type Entry, type Id, type Model } from "../shared/model";
import { nameContext } from "../shared/names";
import { taskDraftsFor } from "../shared/taskthreads";
import { findThread } from "./find";

export interface Stamped {
  id: string;
  draft: Draft;
}

export type GoResult =
  | {
      thread: Id;
      title: string;
      created: string[];
      facts: Stamped[];
      /** Others called the same, not taken (names.ts): what tells each apart, for the answer. */
      others: string[];
    }
  | { ambiguous: string[]; name: string }
  /** Asked not to make anything, and a name found nothing. */
  | { missing: string };

/** A message to Claude in `thread`: a switch to it, vouched for like a pedal (docs/the-model.md):
 *  its latest task back, else a task begun in it and named by it; nothing if you're on it already.
 *  Not a visit: only the sidebar, while it has the keyboard, is seen. */
export function focusFacts(m: Model, thread: Id, at: number): Stamped[] {
  return taskDraftsFor(m, thread, m.current?.id ?? null).map((draft) => ({ id: newId(at), draft }));
}

/** A message in a session Claude was waiting in: answered (waits.ts). */
export function answered(m: Model, session: string | undefined, at: number): Stamped[] {
  const w = session === undefined ? undefined : m.waits.of(session);
  if (!w || session === undefined) return [];
  return [{ id: newId(at), draft: { type: "wait", data: { from: session, thread: w.thread, for: null } } }];
}

/** A new thread, as the finder makes one: opened as a pursuit, inside `parent` if there is one. */
function newThread(name: string, parent: Id | null, at: number): { id: Id; facts: Stamped[] } {
  const id = newId(at);
  const drafts: Draft[] = [{ type: "create", data: { entry: id, text: name } }];
  if (parent) drafts.push({ type: "file", data: { entry: id, thread: parent } });
  drafts.push({ type: "open", data: { entry: id } });
  return { id, facts: drafts.map((draft, i) => ({ id: i ? newId(at) : id, draft })) };
}

/** The choices: their names, each once (two of one name are settled when it's typed whole). */
const labels = (threads: readonly Entry[]): string[] => [...new Set(threads.map(titleOf))].sort();

export interface Ask {
  /** Names, outermost first (never empty). */
  path: string[];
  /** Where the first name is looked for: inside this thread, or (null) among all of them. */
  under: Id | null;
  /** Quoted: only a whole title finds a thread. */
  exact: boolean;
  /** False: find only, and make nothing a name doesn't find (going back to a thread a
   *  conversation chose before, by the name it was chosen by). */
  make?: boolean;
}

interface Walk {
  here: Id | null;
  facts: Stamped[];
  created: string[];
  /** Others called the same as the last one found, not taken. */
  others: Entry[];
}

/** Each name found inside the one before; once one is made, the rest are made inside it. */
function walk(m: Model, ask: Ask, at: number): Walk | { ambiguous: string[]; name: string } | { missing: string } {
  const w: Walk = { here: ask.under, facts: [], created: [], others: [] };
  for (const name of ask.path) {
    const r = w.created.length ? { none: true as const } : findThread(m, name, w.here, ask.exact);
    if ("ambiguous" in r) return { ambiguous: labels(r.ambiguous), name };
    if ("found" in r) {
      w.here = r.found.id;
      w.others = r.others ?? [];
      continue;
    }
    if (ask.make === false) return { missing: name };
    w.others = [];
    const made = newThread(name, w.here, at);
    w.facts.push(...made.facts);
    w.created.push(name);
    w.here = made.id;
  }
  return w;
}

/** Go where `ask` says. A title with a slash in it is found whole first. */
export function go(m: Model, ask: Ask, at: number): GoResult {
  const whole = ask.path.length > 1 ? findThread(m, ask.path.join("/"), ask.under, true) : null;
  const w: Walk | { ambiguous: string[]; name: string } | { missing: string } =
    whole && "found" in whole
      ? { here: whole.found.id, facts: [], created: [], others: whole.others ?? [] }
      : walk(m, ask, at);
  if ("ambiguous" in w || "missing" in w) return w;
  if (!w.here) throw new Error("an empty path");
  const title = w.created.at(-1) ?? titleOf(m.get(w.here));
  const others = w.others.map((t) => nameContext(m, t, at));
  return { thread: w.here, title, created: w.created, facts: [...w.facts, ...focusFacts(m, w.here, at)], others };
}
