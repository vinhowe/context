// What a Claude Code prompt asks of the threads, as facts: go to a thread by name (a path of
// names, each found inside the one before, any that finds nothing made there), or be in the
// thread the session is already in. Facts only; the gateway stamps and sends them (log.ts).
import { newId } from "../shared/ids";
import { titleOf, type Draft, type Entry, type Id, type Model } from "../shared/model";
import { homeOf, nameKey, sharedNames } from "../shared/names";
import { taskDraftsFor } from "../shared/taskthreads";
import { findThread } from "./find";

export interface Stamped {
  id: string;
  draft: Draft;
}

export type GoResult =
  { thread: Id; title: string; created: string[]; facts: Stamped[] } | { ambiguous: string[]; name: string };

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

/** A name as # takes it: quoted if it has spaces. */
const asTyped = (name: string): string => (/\s/.test(name) ? `"${name}"` : name);

/** The choices, as # would find each: its title, or where several share it, the thread it's in
 *  first (Home/Groceries). Sorted. */
function labels(m: Model, threads: readonly Entry[]): string[] {
  const shared = sharedNames(threads);
  return threads
    .map((t) => {
      const home = shared.has(nameKey(titleOf(t))) ? homeOf(m, t) : undefined;
      return home ? `${asTyped(titleOf(home))}/${asTyped(titleOf(t))}` : titleOf(t);
    })
    .sort();
}

export interface Ask {
  /** Names, outermost first (never empty). */
  path: string[];
  /** Where the first name is looked for: inside this thread, or (null) among all of them. */
  under: Id | null;
  /** Quoted: only a whole title finds a thread. */
  exact: boolean;
}

interface Walk {
  here: Id | null;
  facts: Stamped[];
  created: string[];
}

/** Each name found inside the one before; once one is made, the rest are made inside it. */
function walk(m: Model, ask: Ask, at: number): Walk | { ambiguous: string[]; name: string } {
  const w: Walk = { here: ask.under, facts: [], created: [] };
  for (const name of ask.path) {
    const r = w.created.length ? { none: true as const } : findThread(m, name, w.here, ask.exact);
    if ("ambiguous" in r) return { ambiguous: labels(m, r.ambiguous), name };
    if ("found" in r) {
      w.here = r.found.id;
      continue;
    }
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
  const w = whole && "found" in whole ? { here: whole.found.id, facts: [], created: [] } : walk(m, ask, at);
  if ("ambiguous" in w) return w;
  if (!w.here) throw new Error("an empty path");
  const title = w.created.at(-1) ?? titleOf(m.get(w.here));
  return { thread: w.here, title, created: w.created, facts: [...w.facts, ...focusFacts(m, w.here, at)] };
}
