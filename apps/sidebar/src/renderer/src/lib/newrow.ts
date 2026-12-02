// o / O (docs/outliner.md, step 4): a new row written where you are, in the outline, rather than
// in the entry box. It's the selected row's sibling: filed in the thread that row is shown in,
// after it (O: before it) in that thread's order. On glance's heading, its thread's first row
// (the thread made as it's kept, if it isn't yet); on "Linked from", the thread's last row. ↵ is
// a new line in it and ⇧↵ keeps it and starts the next (the user's choice); Esc keeps it; kept
// empty, it's nothing. One undo.
import { bufferFor, bufferOf, type Span } from "$shared/buffers";
import { newId } from "$shared/ids";
import type { Draft, Id } from "$shared/model";
import { placedIn } from "$shared/threadorder";
import { parseTerm } from "$shared/when";
import { isGlance, spotOf } from "./glance";
import { editableFrom, editInto, handoff } from "./edit";
import { openContainer } from "./folding";
import { glanceSpot } from "./glancekeys";
import { newEntryFacts, type EntryChoices } from "./actions";
import { otherParentsOf } from "./crossposts";
import { perform } from "./history";
import { orderOf } from "./orderkeys";
import { isDaySection, isRow, type Line, type Row } from "./outline";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash, focusComposer, focusRoot, ui, type NewRow, type RowChoices } from "./ui.svelte";
import { view } from "./view.svelte";

type Into = NewRow["into"];

/** A thread as a new row's place: made already, or a period's, made as the row is kept. */
function intoOf(spot: { span: Span; day: string } | undefined): Into {
  if (!spot) return null;
  const made = bufferOf(store.model, spot.span, spot.day);
  return made ? { thread: made.id } : spot;
}

/** Where a row with no row to go beside goes: the thread on screen, or the period's at the top. */
function hereInto(): Into {
  if (view.current) return { thread: view.current.id };
  return view.id ? null : intoOf(glanceSpot() ?? { span: view.span, day: view.date });
}

const levelOf = (r: Row): number => r.depth + (view.atGlance && isGlance(r.section) ? 1 : 0);

/** The last line of a row and what's open under it: a sibling after it is drawn after that. */
function endOf(i: number): string {
  const rows = outline.rows;
  const r = rows[i];
  let j = i;
  for (let next = rows[j + 1]; isRow(r) && isRow(next) && next.depth > r.depth; next = rows[j + 1]) j++;
  return rows[j]?.key ?? "";
}

function crossPostIdsOf(r: Row): Id[] {
  if (r.thread) return [];
  return otherParentsOf(store.model, r.entry, r.context).map((t) => t.id);
}

function withExtra(choices: RowChoices | undefined, extra: Id[]): RowChoices | undefined {
  if (extra.length) return { stance: null, pin: null, today: false, ...choices, extra };
  if (!choices) return undefined;
  const next: RowChoices = { ...choices, extra: [] };
  return next.stance || next.pin !== null || next.today ? next : undefined;
}

function besideRow(r: Row, before: boolean): NewRow {
  const into = r.context ? { thread: r.context } : view.atGlance && isGlance(r.section) ? intoOf(glanceSpot()) : null;
  const at = before ? r.key : endOf(outline.rows.indexOf(r));
  const choices = withExtra(undefined, crossPostIdsOf(r));
  return {
    kind: "new",
    into,
    anchor: r.entry.id,
    before,
    at,
    above: before,
    depth: levelOf(r),
    ...(choices ? { choices } : {}),
  };
}

/** On "Linked from" (backlinks aren't the thread's): the thread's last row, before that, after
 *  its last row and what's open under it. */
function lastChild(thread: Id): NewRow {
  const rows = outline.rows;
  const last = rows.findLast((l) => isRow(l) && !l.section);
  const top = rows.findLast((l): l is Row => isRow(l) && !l.section && l.depth === 0);
  const at = last ? last.key : (rows[0]?.key ?? null);
  const anchor = top?.entry.id ?? null;
  return { kind: "new", into: { thread }, anchor, before: false, at, above: !last && !!at, depth: 0 };
}

const inLinks = (line: Line | undefined): boolean =>
  !!line && (isRow(line) ? line.section === "links" : "heading" in line && line.heading === "links");

function placeFor(line: Line | undefined, before: boolean): NewRow {
  if (view.current && inLinks(line)) return lastChild(view.current.id);
  if (isRow(line)) return besideRow(line, before);
  if (line && "heading" in line && view.atGlance && isDaySection(line.heading)) {
    const into = intoOf(spotOf(line.heading, view.date));
    return { kind: "new", into, anchor: null, before: true, at: line.key, above: false, depth: 1, parent: line.key };
  }
  const at = outline.rows.at(-1)?.key ?? null;
  return { kind: "new", into: hereInto(), anchor: null, before: false, at, above: false, depth: 0 };
}

/** o (after the selected row) or O (before it): a new row there, being written, at the selected
 *  row's visual column (inheriting its cross-post parents; ⇧Tab steps out to the current view
 *  alone). In the pins, threads and log views, where rows aren't a thread's, the entry box. */
export function openNew(before: boolean): void {
  if (view.over) focusComposer();
  else ui.editing = placeFor(outline.selLine, before);
}

/** The thread a row goes in, and the facts that make it first if it's a period's not made yet. */
function threadFor(into: Into): { thread: Id | null; making: Draft[] } {
  if (!into) return { thread: null, making: [] };
  if ("thread" in into) return { thread: into.thread, making: [] };
  const made = bufferFor(store.model, into.span, into.day);
  return { thread: made.thread, making: made.drafts };
}

/** What # said for it, as the entry box's choices are applied (#pin's term read as of now). */
function saidFor(c: RowChoices | undefined, making: Draft[]): EntryChoices {
  const term = c?.pin != null ? parseTerm(c.pin, view.today) : undefined;
  const pin = term && !("error" in term) ? term : undefined;
  return {
    stance: c?.stance ?? null,
    before: making,
    ...(pin ? { pin } : {}),
    ...(c?.today ? { today: view.today } : {}),
  };
}

/** The facts that keep it: made (and its period's thread first, if need be), filed where it's
 *  written and where # said, felt, pinned, on today, and placed. */
function factsFor(row: NewRow, entry: Id, text: string, target: { thread: Id | null; making: Draft[] }): Draft[] {
  const { thread, making } = target;
  const extra = (row.choices?.extra ?? []).filter((id) => id !== thread);
  const drafts = newEntryFacts(entry, text, thread ? [thread, ...extra] : extra, saidFor(row.choices, making));
  const order = thread ? placedIn(orderOf(thread), entry, row.anchor, row.before) : undefined;
  if (thread && order) drafts.push({ type: "order", data: { thread, order } });
  return drafts;
}

/** The newly kept entry's row, preferring the parent/thread and depth where it was written. */
function keptRow(entry: Id, row: NewRow, thread: Id | null): Row | undefined {
  const rows = outline.rows.filter((l): l is Row => isRow(l) && l.entry.id === entry);
  if (row.parent) {
    const section = row.parent.startsWith("section:") ? row.parent.slice("section:".length) : null;
    const inside = rows.find((r) => (section ? r.section === section : r.key === `${row.parent}/${entry}`));
    if (inside) return inside;
  }
  return rows.find((r) => r.context === thread && levelOf(r) === row.depth) ?? rows[0];
}

/** The new row kept (Esc, ⌘↵, a click away, j/k past it), and selected; `next` (↵): another
 *  after it. Empty + `next`: step left one visual column if indented (under a cross-post group or
 *  parent row), else exit to outline normal mode. False if nothing was written, so nothing kept. */
export function keepNew(text: string, next: boolean): boolean {
  const row = ui.editing;
  if (row?.kind !== "new") return false;
  const words = text.trim();
  if (!words) {
    if (next && stepOut(row, row.choices)) {
      shiftNew(row, "", -1);
      return false;
    }
    ui.editing = null;
    focusRoot();
    return false;
  }
  ui.editing = null;
  const entry = newId();
  if (row.parent) openContainer(row.parent);
  // (Applied here as it's made, store.svelte.ts: its row is among the rows already, as they're
  // read, so it's selected in the same frame it appears in, and what follows doesn't wait.)
  const target = threadFor(row.into);
  void perform("new entry", factsFor(row, entry, words, target));
  const kept = keptRow(entry, row, target.thread);
  if (kept) outline.selectedKey = kept.key;
  if (next) openNew(false);
  else focusRoot();
  return true;
}

/** The row next to where a new row is drawn, that way: it sits between two lines. */
export function besideNew(row: NewRow, dir: 1 | -1): Row | undefined {
  const i = row.at === null ? outline.rows.length - 1 : outline.rows.findIndex((l) => l.key === row.at);
  const below = row.above ? i : i + 1; // (the index of the line under it)
  return editableFrom(dir > 0 ? below - 1 : below, dir);
}

/** j/k past a new row's edge: it's kept (`kept`: something was written), and editing carries on
 *  that way, from it if it was kept, else from where it was. */
export function leaveNew(kept: boolean, row: NewRow, dir: 1 | -1): void {
  if (kept) handoff(dir);
  else {
    const next = besideNew(row, dir);
    if (next) editInto(next, dir);
  }
}

/** The row a new row sits after (Tab indents under it). */
function anchorRow(row: NewRow): Row | undefined {
  if (!row.anchor || row.before) return undefined;
  const rows = outline.rows;
  const to = row.at === null ? rows.length : rows.findIndex((l) => l.key === row.at) + 1;
  return rows.slice(0, to).findLast((l): l is Row => isRow(l) && l.entry.id === row.anchor && levelOf(l) === row.depth);
}

/** The sibling row visually above a new row at its level (works for both o and O). */
function siblingAboveNew(row: NewRow): Row | undefined {
  if (!row.before) return anchorRow(row);
  if (row.at === null) return undefined;
  const rows = outline.rows;
  const i = rows.findIndex((l) => l.key === row.at);
  const into = row.into && "thread" in row.into ? row.into.thread : null;
  for (let j = i - 1; j >= 0; j--) {
    const l = rows[j];
    if (!isRow(l) || levelOf(l) < row.depth) return undefined;
    if (levelOf(l) === row.depth) return l.context === into ? l : undefined;
  }
  return undefined;
}

interface ShiftResult {
  next: NewRow;
  choices: RowChoices | undefined;
}

/** Tab on a row being written: step right one visual column — first into the preceding sibling's
 *  cross-post group if any, then under the row it follows as its child. */
function stepIn(row: NewRow, choices: RowChoices | undefined): ShiftResult | undefined {
  const extra = choices?.extra ?? [];
  const above = siblingAboveNew(row);
  const aboveExtra = above ? crossPostIdsOf(above) : [];
  if (extra.length === 0 && aboveExtra.length > 0) {
    return { next: row, choices: withExtra(choices, aboveExtra) };
  }
  const under = anchorRow(row);
  if (!under) return undefined;
  const underSet = new Set(crossPostIdsOf(under));
  const remaining = extra.filter((id) => !underSet.has(id));
  return {
    next: { ...row, into: { thread: under.entry.id }, anchor: null, depth: row.depth + 1, parent: under.key },
    choices: withExtra(choices, remaining),
  };
}

/** ⇧Tab on a row being written: step left one visual column — first out of its cross-post group,
 *  then out of the row it's under (landing under that row's cross-post group if it has one). */
function stepOut(row: NewRow, choices: RowChoices | undefined): ShiftResult | undefined {
  const extra = choices?.extra ?? [];
  if (extra.length > 0) {
    return { next: row, choices: withExtra(choices, []) };
  }
  const into = row.into && "thread" in row.into ? row.into.thread : null;
  const i = row.parent
    ? outline.rows.findIndex((l) => l.key === row.parent)
    : outline.rows.findIndex((l) => isRow(l) && l.entry.id === into && levelOf(l) === row.depth - 1);
  const p = outline.rows[i];
  if (!isRow(p) || !p.context) return undefined;
  const at = endOf(i);
  const pExtra = crossPostIdsOf(p);
  return {
    next: {
      kind: "new",
      into: { thread: p.context },
      anchor: p.entry.id,
      before: false,
      at,
      above: false,
      depth: row.depth - 1,
    },
    choices: withExtra(choices, pExtra),
  };
}

/** Tab / ⇧Tab on a row being written: step right or left one visual column, text kept. */
export function shiftNew(row: NewRow, text: string, dir: 1 | -1): void {
  const choices = ui.editing?.kind === "new" ? ui.editing.choices : undefined; // (as # left them)
  const moved = dir > 0 ? stepIn(row, choices) : stepOut(row, choices);
  if (!moved) {
    flash(dir > 0 ? "Nothing above it at its level to go under" : "It's at the top level here already", "warn");
    ui.editing = { ...row, text, ...(choices ? { choices } : {}) };
    return;
  }
  const { choices: _prev, ...base } = moved.next;
  ui.editing = { ...base, text, ...(moved.choices ? { choices: moved.choices } : {}) };
}
