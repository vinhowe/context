// The pin keys, on an entry as filed in a thread: the thread the selected row is shown under; with
// none (a row at the top of Today), overall. P opens the command line on `pin` and the term to keep
// (a week for a new or due pin), so the key teaches the command; :pin pins, renews or changes the
// term; :unpin, and dd on a pin's row, unpin. ↵ in the pins view goes into the pin's thread. The
// facts each one appends are in pinning.ts.
import { tick } from "svelte";
import type { Id } from "$shared/model";
import { pinOf } from "$shared/pins";
import { parseTerm, termLine } from "$shared/when";
import type { Row } from "./outline";
import * as pinning from "./pinning";
import { pinnedWords } from "./pinview";
import { keepSelected, outline, selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { filterOf } from "./filters.svelte";
import { flash, focusRoot, ui } from "./ui.svelte";
import { used } from "./usage";
import { goInto, leave, view } from "./view.svelte";

/** An entry as filed in a thread, or (thread null) overall. */
interface Target {
  entry: Id;
  thread: Id | null;
}

type Opened = { entry?: Id; thread?: Id | null } | undefined;

/** The selected row's entry, in the thread it's shown under (none: overall). */
function selected(): Target | undefined {
  const r = outline.selRow;
  return r ? { entry: r.entry.id, thread: r.context } : undefined;
}

/** What P opened the line for, else the selected row. */
const targetOf = (opened: Opened): Target | undefined =>
  opened?.entry && opened.thread !== undefined ? { entry: opened.entry, thread: opened.thread } : selected();

/** P: the command line on `pin` and the term to keep. */
export function startPin(): void {
  const t = selected();
  if (!t) return;
  const p = pinOf(store.model, t.entry, t.thread);
  ui.overlay = { kind: "command", text: `pin ${termLine(p?.until, view.today)}`, ...t };
}

/** :pin [term]: pinned in that thread (or overall) for the term (a week if none's given), until
 *  a day, or always. Pinned already: renewed, or the term changed. */
export async function pinCommand(arg: string, opened?: Opened): Promise<void> {
  const term = parseTerm(arg, view.today);
  const t = targetOf(opened);
  if ("error" in term) flash(term.error, "warn");
  else if (t) {
    const renewing = !!pinOf(store.model, t.entry, t.thread);
    await keepSelected(() => pinning.pin(t.entry, t.thread, term.until));
    flash(pinnedWords(term.until, renewing, view.today));
  }
}

/** :pin [term] typed while editing an entry in place: the text saved and the entry pinned in the
 *  thread its row is shown under (none: overall), one step (one undo). False (with a word why)
 *  keeps editing. */
export function pinEditing(term: string, text: string): boolean {
  const editing = ui.editing;
  const row = editing?.kind === "entry" ? outline.rows.find((r) => r.key === editing.key) : undefined;
  const parsed = parseTerm(term, view.today);
  if ("error" in parsed) flash(parsed.error, "warn");
  else if (row) {
    const { entry, context: thread } = row;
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
export async function unpinCommand(opened?: Opened): Promise<void> {
  const t = targetOf(opened);
  if (!t) return;
  if (!pinOf(store.model, t.entry, t.thread)) flash(t.thread ? "Not pinned here" : "Not pinned overall", "warn");
  else {
    await keepSelected(() => pinning.unpin(t.entry, t.thread));
    flash("Unpinned, u to undo");
  }
}

/** gp, or a click in the pinned strip: the pinned entry selected in the log, which scrolls to it;
 *  gp again, the next pin in the strip (round). */
export function jumpToPin(entry?: Id): void {
  const pins = view.strip.map((p) => p.entry);
  const at = pins.indexOf(outline.selRow?.entry.id ?? "");
  const target = entry ?? pins[(at + 1) % pins.length];
  if (!target) flash("Nothing pinned here", "warn");
  else if (!outline.rows.some((r) => r.depth === 0 && r.entry.id === target)) flash(notShown(), "warn");
  else {
    selectEntry(target);
    focusRoot();
  }
}

/** Why a pinned entry has no row on screen. */
const notShown = (): string =>
  view.current && filterOf(view.current.id) ? "Hidden by the filter, / to change it" : "Not in view here";

/** ↵ on a pin's row in the pins view: into its thread with it selected; pinned overall and not
 *  a thread, to Today with it selected. False: not a pin's row there (↵ does what it does). */
export function enterPin(r: Row | undefined): boolean {
  if (!view.pins || r?.depth !== 0) return false;
  if (r.context) void openPin(r.entry.id, r.context);
  else if (!r.thread) void openOverall(r.entry.id);
  else return false;
  return true;
}

/** An entry pinned overall that isn't a thread: Today, with it selected. */
async function openOverall(entry: Id): Promise<void> {
  view.pins = false;
  if (view.current || view.looking) await leave();
  await tick();
  selectEntry(entry);
}

/** Into a pin's thread, with the pinned entry selected. */
async function openPin(entry: Id, thread: Id): Promise<void> {
  await goInto(thread);
  await tick();
  selectEntry(entry);
}
