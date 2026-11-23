// Panes, as vim's windows (the user, 2026-11-10: "thread splits should be possible … the multi pane
// navigation situation should be very fast and vim like"): each a thread, or a day's, week's or
// month's thread, and each fully live, with its own view, outline, selection, folds and scroll
// (docs/day-threads.md, Panes, all live). The keys act on the one with the keyboard (`view` and
// `outline` are its own); the others are drawn the same way and stay as they were. In the strip
// they stack (the user, 2026-11-18); gl opens glance wide (the user: "gl should still be wide
// fullscreen"): the month, the week, today, tomorrow and the day after as panes side by side, the
// window grown over the screen beside the strip (main/wm.ts widened); gl again, back to the one
// you're in. As in vim: ⌃w s (or v) splits, ⌃w j k (⌃j ⌃k) move down and up, ⌃w h l (⌃h ⌃l)
// left and right, ⌃w w goes round, ⌃w p back to the one you were in last, ⌃w t b to the first and
// last, ⌃w c closes, ⌃w o leaves only the one you're in; each as well with ⌃ still held.
import { getContext, setContext } from "svelte";
import type { Id } from "$shared/model";
import { addDays } from "$shared/plan";
import type { Span } from "$shared/buffers";
import { makeInView, type InView } from "./inview.svelte";
import { focusedOutline, focusOutline, makeOutline, type Outline } from "./selection.svelte";
import { flash } from "./ui.svelte";
import { focusedView, focusView, goTo, makeView, view, type View } from "./view.svelte";

/** What a new pane shows: a thread, or the day's, the week's or the month's thread of a day
 *  (null: today, following the clock), made or not. */
type Target = { thread: Id } | { span: Span; day: string | null };

/** A pane: what it shows and how (its view), its rows and selection (its outline), and which of
 *  them are rendered (its inview). */
export interface Pane {
  view: View;
  outline: Outline;
  inview: InView;
}

const paneWith = (v: View, o: Outline): Pane => ({ view: v, outline: o, inview: makeInView(o) });

function makePane(target: Target): Pane {
  const v = makeView();
  v.glance = false;
  if ("thread" in target) v.id = target.thread;
  else [v.span, v.looking] = [target.span, target.day];
  return paneWith(v, makeOutline(v));
}

/** The pane there is before any split. */
const first = paneWith(focusedView(), focusedOutline());

class Panes {
  /** Top to bottom; never empty. */
  list = $state.raw<Pane[]>([first]);
  /** The one with the keyboard. */
  at = $state(0);
  /** The one it had before (⌃w p goes back there); -1: none. */
  last = $state(-1);
  /** Side by side, the window grown over the screen (gl); otherwise stacked in the strip. */
  wide = $state(false);
  /** The panes before gl, which gl again puts back (each as it was left). */
  before: { list: Pane[]; at: number } | null = null;
}

export const panes = new Panes();

const PANE = Symbol("pane");

/** For a pane's components: the pane they draw. */
export function givePane(p: Pane): void {
  setContext(PANE, p);
}

/** The pane this component draws (outside one, the pane with the keyboard). */
export function thisPane(): Pane {
  return getContext<Pane | undefined>(PANE) ?? panes.list[panes.at] ?? first;
}

/** Does this pane have the keyboard? (Read reactively, it follows a move between panes.) */
export const hasKeys = (p: Pane): boolean => focusedView() === p.view;

/** The keyboard into pane `i`: the keys act there, and where you are is where it is (with focus
 *  tracking on, going there: view.svelte.ts goTo). */
async function focusPane(i: number): Promise<void> {
  const p = panes.list[i];
  if (!p) return;
  panes.at = i;
  focusView(p.view);
  focusOutline(p.outline);
  if (!view.over) await goTo(view.id);
}

/** Into pane `i` (`wrap`: past the last is the first, as ⌃w w goes). */
export async function movePane(i: number, wrap = false): Promise<void> {
  const n = panes.list.length;
  if (n < 2) {
    flash("One pane: [[⌃w s]] splits it");
    return;
  }
  const to = wrap ? (i + n) % n : Math.max(0, Math.min(n - 1, i));
  if (to === panes.at) return;
  panes.last = panes.at;
  await focusPane(to);
}

/** A click in a pane without the keyboard: the keyboard goes there first. */
export function clickInto(p: Pane): void {
  const i = panes.list.indexOf(p);
  if (i >= 0 && i !== panes.at) void movePane(i);
}

/** ⌃w s: the pane you're in, split: the same below it, with its selection and folds, and you in
 *  the new one. */
export function splitPane(): void {
  const p = makePane(view.id ? { thread: view.id } : { span: view.span, day: view.looking });
  p.view.glance = view.glance;
  p.view.over = view.over;
  p.outline.expanded = [...focusedOutline().expanded];
  p.outline.shut = [...focusedOutline().shut];
  p.outline.selectedKey = focusedOutline().selectedKey;
  panes.list = panes.list.toSpliced(panes.at + 1, 0, p);
  panes.last = panes.at;
  void focusPane(panes.at + 1);
}

/** ⌃w c: the pane you're in, closed; you're in the one you were in before, or the one beside it. */
export async function closePane(): Promise<void> {
  if (panes.list.length < 2) {
    flash("The only pane", "warn");
    return;
  }
  const gone = panes.at;
  panes.list = panes.list.toSpliced(gone, 1);
  const back = panes.last > gone ? panes.last - 1 : panes.last;
  const to = back >= 0 && back < panes.list.length ? back : Math.min(gone, panes.list.length - 1);
  panes.last = -1;
  if (panes.list.length < 2) panes.wide = false;
  await focusPane(to);
}

/** ⌃w o: only the pane you're in. */
export function onlyPane(): void {
  panes.before = null;
  panes.list = panes.list.slice(panes.at, panes.at + 1);
  panes.at = 0;
  panes.last = -1;
  panes.wide = false;
}

/** gl: the month, the week, today, tomorrow and the day after, wide, you in today's; again: back
 *  to the panes you had before (collapsed glance, usually), each as you left it. */
export async function glance(): Promise<void> {
  const was = panes.before;
  if (panes.wide && was) {
    panes.before = null;
    panes.list = was.list;
    panes.last = -1;
    panes.wide = false;
    await focusPane(Math.min(was.at, was.list.length - 1));
    return;
  }
  if (panes.wide) {
    onlyPane();
    return;
  }
  panes.before = { list: panes.list, at: panes.at };
  const day = (span: Span, n = 0): Pane => makePane({ span, day: n ? addDays(view.today, n) : null });
  panes.list = [day("month"), day("week"), day("day"), day("day", 1), day("day", 2)];
  panes.last = -1;
  panes.wide = true;
  await focusPane(2);
}

/** ⌃w p: back to the pane you were in before this one. */
export async function previousPane(): Promise<void> {
  if (panes.last < 0 || panes.last >= panes.list.length) {
    flash(panes.list.length < 2 ? "One pane: [[⌃w s]] splits it" : "No pane before this one");
    return;
  }
  await movePane(panes.last);
}
