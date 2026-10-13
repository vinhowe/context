// F: threads put in another, after the fact, from wherever they're shown. It acts on a run of
// thread rows chosen with V; else, at Today or in the threads view, the thread row selected;
// else the thread on screen. The finder lists first what they're all in already (picking one
// takes them out), then their likely parents: the threads you were in when their tasks began
// (taskthreads.ts), the most recent first; then the rest.
import { isThread, titleOf, type Draft, type Entry, type Id, type Model } from "$shared/model";
import { perform } from "./history";
import { isRow } from "./outline";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { likelyParents } from "$shared/taskthreads";
import { endRange } from "./threadof";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** The threads F acts on. */
export function threadsForIn(): Id[] {
  if (outline.range.size) {
    return outline.rows.flatMap((r) => (isRow(r) && outline.range.has(r.key) && isThread(r.entry) ? [r.entry.id] : []));
  }
  const sel = outline.selected;
  if (!view.current && sel && isThread(sel)) return [sel.id];
  return view.current ? [view.current.id] : [];
}

const entriesOf = (m: Model, ids: readonly Id[]): Entry[] => ids.flatMap((id) => m.get(id) ?? []);

/** The threads every one of `threads` is in already. */
export function inAll(m: Model, threads: readonly Id[]): Set<Id> {
  const [first, ...rest] = entriesOf(m, threads);
  return new Set([...(first?.filings.keys() ?? [])].filter((p) => rest.every((t) => t.filings.has(p))));
}

/** What F's finder lists for `threads`: what they're all in, their likely parents, the rest. */
export function inItemsFor(m: Model, threads: readonly Id[]): Entry[] {
  const own = new Set(threads);
  const all = inAll(m, threads);
  const likely = new Set(threads.flatMap((t) => likelyParents(m, t)).filter((p) => !all.has(p) && !own.has(p)));
  const others = view.threads.filter((t) => !own.has(t.id));
  return [
    ...others.filter((t) => all.has(t.id)),
    ...[...likely].flatMap((id) => others.find((t) => t.id === id) ?? []),
    ...others.filter((t) => !all.has(t.id) && !likely.has(t.id)),
  ];
}

const counted = (n: number): string => (n === 1 ? "" : ` (${String(n)} threads)`);

/** Picked in F's finder: all of `threads` out of `parent` if they're all in it, else in it. */
export async function toggleInAll(threads: readonly Id[], parent: Id): Promise<void> {
  const m = store.model;
  const ts = entriesOf(m, threads).filter((t) => t.id !== parent);
  const out = ts.every((t) => t.filings.has(parent));
  const drafts = ts
    .filter((t) => out || !t.filings.has(parent))
    .map((t): Draft => {
      const data = { entry: t.id, thread: parent };
      return out ? { type: "unfile", data } : { type: "file", data };
    });
  endRange();
  if (!drafts.length) return;
  await perform(out ? "out of a thread" : "into a thread", drafts);
  const name = titleOf(m.get(parent));
  flash(`${out ? `No longer in ${name}` : `Now in ${name}`}${counted(drafts.length)}`);
}
