// The pin keys, on an entry as filed in a thread: the thread the selected row is shown under (at
// Today, only a pin's own row has one). P opens the command line on `pin` and the term to keep
// (a week for a new or due pin), so the key teaches the command; :pin pins, renews or changes the
// term; :unpin, and dd on a pin's row, unpin. ↵ in the pins view goes into the pin's thread. The
// facts each one appends are in pinning.ts.
import { tick } from "svelte";
import type { Id } from "$shared/model";
import { pinOf } from "$shared/pins";
import { parseTerm, termLine } from "$shared/when";
import * as pinning from "./pinning";
import { pinnedWords } from "./pinview";
import { keepSelected, outline, selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, focusRoot, ui } from "./ui.svelte";
import { used } from "./usage";
import { goInto, view } from "./view.svelte";

/** An entry as filed in a thread. */
interface Target {
  entry: Id;
  thread: Id;
}

const OUTSIDE = "Pin it inside a thread";

/** The selected row's entry, in the thread it's shown under. */
function selected(): Target | undefined {
  const r = outline.selRow;
  return r?.context ? { entry: r.entry.id, thread: r.context } : undefined;
}

/** What P opened the line for, else the selected row. */
const targetOf = (opened?: { entry?: Id; thread?: Id }): Target | undefined =>
  opened?.entry && opened.thread ? { entry: opened.entry, thread: opened.thread } : selected();

/** P: the command line on `pin` and the term to keep. */
export function startPin(): void {
  const t = selected();
  if (!t) {
    if (outline.selRow) flash(OUTSIDE, "warn");
    return;
  }
  const p = pinOf(store.model, t.entry, t.thread);
  ui.overlay = { kind: "command", text: `pin ${termLine(p?.until, view.today)}`, ...t };
}

/** :pin [term]: pinned in that thread for the term (a week if none's given), until a day, or
 *  always. Pinned already: renewed, or the term changed. */
export async function pinCommand(arg: string, opened?: { entry?: Id; thread?: Id }): Promise<void> {
  const term = parseTerm(arg, view.today);
  const t = targetOf(opened);
  if ("error" in term) flash(term.error, "warn");
  else if (!t) flash(OUTSIDE, "warn");
  else {
    const renewing = !!pinOf(store.model, t.entry, t.thread);
    await keepSelected(() => pinning.pin(t.entry, t.thread, term.until));
    flash(pinnedWords(term.until, renewing, view.today));
  }
}

/** :pin [term] typed while editing an entry in place: the text saved and the entry pinned in the
 *  thread its row is shown under, one step (one undo). False (with a word why) keeps editing. */
export function pinEditing(term: string, text: string): boolean {
  const editing = ui.editing;
  const row = editing?.kind === "entry" ? outline.rows.find((r) => r.key === editing.key) : undefined;
  const parsed = parseTerm(term, view.today);
  if ("error" in parsed) flash(parsed.error, "warn");
  else if (!row?.context) flash(OUTSIDE, "warn");
  else {
    const { entry, context: thread } = { entry: row.entry, context: row.context };
    const renewing = !!pinOf(store.model, entry.id, thread);
    ui.editing = null;
    focusRoot();
    used("pin.pin", ":pin");
    const saved = text === entry.text ? null : text;
    void keepSelected(() => pinning.editAndPin(entry.id, thread, saved, parsed.until)).then(() => {
      flash(pinnedWords(parsed.until, renewing, view.today));
    });
    return true;
  }
  return false;
}

/** :unpin, and dd on a pin's row. */
export async function unpinCommand(opened?: { entry?: Id; thread?: Id }): Promise<void> {
  const t = targetOf(opened);
  if (!t) flash(OUTSIDE, "warn");
  else if (!pinOf(store.model, t.entry, t.thread)) flash("Not pinned here", "warn");
  else {
    await keepSelected(() => pinning.unpin(t.entry, t.thread));
    flash("Unpinned, u to undo");
  }
}

/** ↵ in the pins view: into the pin's thread, with the pinned entry selected. */
export async function openPin(entry: Id, thread: Id): Promise<void> {
  await goInto(thread);
  await tick();
  selectEntry(entry);
}
