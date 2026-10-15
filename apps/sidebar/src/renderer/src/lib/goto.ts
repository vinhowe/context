// gd: to where the selected entry lives, with it selected (and scrolled to) in that log. Inside an
// open fold, that's the thread it's shown under; at the top of Today (the plan, Also, Pins due),
// the thread it was first filed into (its "also in" chips name the rest); a loose entry lives in
// No thread, in the threads view. A filter's row lives in its filing's thread.
import { tick } from "svelte";
import type { Entry, Id } from "$shared/model";
import { isRow, type Row } from "./outline";
import { outline, selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, focusRoot } from "./ui.svelte";
import { goInto, leave, view } from "./view.svelte";

/** The thread an entry was first filed into, of those still in view. */
function firstThread(e: Entry): Id | undefined {
  return [...e.filings.values()]
    .filter((f) => store.model.entries.has(f.thread) && !store.model.get(f.thread)?.deleted)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))[0]?.thread;
}

export async function goToSelected(): Promise<void> {
  const r = outline.selRow;
  if (!r) return;
  const thread = r.context ?? firstThread(r.entry);
  if (thread && thread === view.current?.id) flash("Already where it lives");
  else if (thread) await into(thread, r.entry.id);
  else if (r.thread) flash("A thread of its own, in no other: [[↵]] goes in");
  else await toNoThread(r.entry.id);
}

async function into(thread: Id, entry: Id): Promise<void> {
  await goInto(thread);
  await tick();
  selectEntry(entry);
  focusRoot();
}

/** A loose entry: its row in No thread, in the threads view (with Today's filter on, it's the
 *  filter's row at Today, with no thread). */
async function toNoThread(entry: Id): Promise<void> {
  view.pins = false;
  if (view.current || view.looking) await leave();
  if (!outline.applied) view.over = "threads";
  await tick();
  const loose = (x: Row): boolean => x.context === null && (x.section === "unfiled" || x.section === null);
  const row = outline.rows.filter(isRow).find((x) => x.depth === 0 && x.entry.id === entry && loose(x));
  if (row) outline.selectedKey = row.key;
  if (!row || outline.found) flash(row ? "In no thread" : "In no thread: it shows above, in the day");
  focusRoot();
}
