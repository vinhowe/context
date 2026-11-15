// Panes, as vim's windows (the user, 2026-11-10: "thread splits should be possible … the multi pane
// navigation situation should be very fast and vim like"): side by side, each a thread or a part of
// a day (today.ts), one with the keyboard. That one is the live view (view.svelte.ts and the
// outline: every key works there); the others show what's in theirs (PanePreview.svelte) until you
// move into one, and keep the row you had selected. More than one, and the window grows over the
// screen beside the strip while the sidebar has the keyboard (main/wm.ts widened), the strip itself
// as it was. As in vim: ⌃w v splits, ⌃w h l (⌃h ⌃l) move, ⌃w w goes round, ⌃w p back to the one you
// were in last, ⌃w t b to the first and last, ⌃w c closes, ⌃w o leaves only the one you're in; each
// as well with ⌃ still held (⌃w ⌃w, ⌃w ⌃p). gl is glance (hardcoded, for now: the user didn't want to commit to a spec): the
// month, the week, today, tomorrow and the day after; gl again, back to the one you're in.
import { tick } from "svelte";
import type { Id } from "$shared/model";
import { addDays } from "$shared/plan";
import { outline } from "./selection.svelte";
import type { Span } from "$shared/buffers";
import { flash } from "./ui.svelte";
import { goInto, goTo, view } from "./view.svelte";

/** What a pane shows: a thread, or the day's, the week's or the month's thread of a day (null:
 *  today, following the clock), made or not. */
export type Target = { thread: Id } | { span: Span; day: string | null };
interface Pane {
  target: Target;
  /** The row selected there when you left it. */
  key: string | null;
}

class Panes {
  /** Empty: one pane, the live view alone. */
  list = $state<Pane[]>([]);
  /** The one with the keyboard. */
  at = $state(0);
  /** The one it had before (⌃w p goes back there); -1: none. */
  last = $state(-1);
  glancing = $state(false);
}

export const panes = new Panes();

/** What the live view shows, as a pane's target. */
function here(): Target {
  return view.id ? { thread: view.id } : { span: view.span, day: view.looking };
}

/** The live view, kept in its pane before moving out of it. */
function keep(): void {
  if (panes.list[panes.at]) panes.list[panes.at] = { target: here(), key: outline.selectedKey };
}

async function show(p: Pane | undefined): Promise<void> {
  if (!p) return;
  view.over = null;
  if ("thread" in p.target) await goInto(p.target.thread);
  else {
    if (view.id) await goTo(null);
    view.looking = p.target.day === view.today ? null : p.target.day;
    view.span = p.target.span;
  }
  await tick();
  if (p.key && outline.rows.some((r) => r.key === p.key)) outline.selectedKey = p.key;
}

/** Into pane `i` (`wrap`: past the last is the first, as ⌃w w goes). */
export async function movePane(i: number, wrap = false): Promise<void> {
  const n = panes.list.length;
  if (n < 2) {
    flash("One pane: [[⌃w v]] splits it");
    return;
  }
  const to = wrap ? (i + n) % n : Math.max(0, Math.min(n - 1, i));
  if (to === panes.at) return;
  keep();
  panes.last = panes.at;
  panes.at = to;
  await show(panes.list[to]);
}

/** ⌃w v: the pane you're in, split: the same beside it, and you in the new one. */
export function splitPane(): void {
  const p = { target: here(), key: outline.selectedKey };
  if (!panes.list.length) panes.list = [p];
  keep();
  panes.list.splice(panes.at + 1, 0, p);
  panes.last = panes.at;
  panes.at += 1;
  panes.glancing = false;
}

/** ⌃w c: the pane you're in, closed; you're in the one beside it. */
export async function closePane(): Promise<void> {
  if (panes.list.length < 2) {
    flash("The only pane", "warn");
    return;
  }
  panes.list.splice(panes.at, 1);
  const back = panes.last > panes.at ? panes.last - 1 : panes.last;
  panes.at = back >= 0 && back < panes.list.length ? back : Math.min(panes.at, panes.list.length - 1);
  panes.last = -1;
  const p = panes.list[panes.at];
  if (panes.list.length < 2) onlyPane();
  await show(p);
}

/** ⌃w o: only the pane you're in. */
export function onlyPane(): void {
  panes.list = [];
  panes.at = 0;
  panes.last = -1;
  panes.glancing = false;
}

/** gl: the month, the week, today, tomorrow and the day after, you in today's; again: back to the
 *  one you're in. */
export async function glance(): Promise<void> {
  if (panes.glancing) {
    onlyPane();
    return;
  }
  const day = (span: Span, n = 0): Pane => ({ target: { span, day: n ? addDays(view.today, n) : null }, key: null });
  panes.list = [day("month"), day("week"), day("day"), day("day", 1), day("day", 2)];
  panes.at = 2;
  panes.glancing = true;
  await show(panes.list[2]);
}

/** ⌃w p: back to the pane you were in before this one. */
export async function previousPane(): Promise<void> {
  if (panes.last < 0 || panes.last >= panes.list.length) {
    flash(panes.list.length < 2 ? "One pane: [[⌃w v]] splits it" : "No pane before this one");
    return;
  }
  await movePane(panes.last);
}
