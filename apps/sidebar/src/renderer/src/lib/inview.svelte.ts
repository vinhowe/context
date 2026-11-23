// Long logs render only the rows in and near view; the rest stand in as space of their height
// (measured once a row has been seen, guessed until then). So a thread with hundreds of entries
// opens, moves and takes in new facts as fast as a short one, while scrolling, the scrollbar and
// j/k work as if every row were there. Short logs render whole, exactly as they always have.
// The selected row is always rendered: selecting one elsewhere moves the rendered rows to it.
import { untrack } from "svelte";
import { rootDayBreak, rootTimeBreak, type Layout, type Line } from "./outline";
import type { RootLayout } from "./rootlayout";
import { onResize } from "./resize";
import type { Outline } from "./selection.svelte";
import { guess, offsetOf, spanOf, type Span } from "./span";
import { track } from "./track";

/** Logs with more rows than this render only what's in view. */
const WHOLE = 40;
/** How far beyond the view rows are rendered anyway, either side (px), so scrolling a little
 *  never shows space where rows should be. */
const MARGIN = 300;
/** What's shown above row i besides the row: time in the thread, headings, a day or a time. */
interface Around {
  rows: Line[];
  layout: Layout;
  root: RootLayout;
  /** A log of its own (a thread's, or a filter's), not Today's sections. */
  logged: boolean;
}

function marksBefore(i: number, { rows, layout, root, logged }: Around): number {
  const focus = (layout.before.get(i) ?? []).reduce((h, m) => h + (m.time ? 40 : 18), 0);
  const headings = (root.before.get(i)?.length ?? 0) * 24;
  const divider = logged
    ? layout.rowDay.has(i) || layout.rowTime.has(i)
    : rootDayBreak(rows, i) || rootTimeBreak(rows, i);
  return focus + headings + (divider ? 22 : 0);
}

/** Where you are, and what's filtered there, so arriving somewhere (or a filter coming or going)
 *  starts where the selection will land: a thread or a filter's log at its newest rows (the end),
 *  Today and the pins view at the top. */
function placeOf(outline: Outline): string {
  const { view } = outline;
  const at = view.over ?? view.current?.id ?? `day:${view.looking ?? ""}`;
  const a = outline.applied;
  return a ? `${at} ${a.deep ? "/" : "g/"}${a.line}` : at;
}

class InView {
  constructor(private readonly outline: Outline) {}

  /** The log's scroll position and height, as last seen (px). */
  private top = $state(0);
  height = $state(800);
  /** The place `top` is about. */
  private place = $state("");
  /** Measured heights by row key; `seen` changes when one does. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a cache, read through `seen`
  private readonly sizes = new Map<string, number>();
  private seen = $state(0);
  readonly on = $derived.by(() => this.outline.rows.length > WHOLE);
  /** Every row's guessed height (worked out once per change to the rows), then with the
   *  measured ones in. */
  private guesses = $derived.by(() => {
    if (!this.on) return [];
    const around: Around = {
      rows: this.outline.rows,
      layout: this.outline.layout,
      root: this.outline.rootLayout,
      logged: this.outline.logged,
    };
    return around.rows.map((r, i) => guess(r) + marksBefore(i, around));
  });
  private heights = $derived.by(() => {
    track(this.seen);
    return this.outline.rows.map((r, i) => this.sizes.get(r.key) ?? this.guesses[i] ?? 0);
  });
  /** Just arrived somewhere, or jumped: until that's drawn, only the rows in view are rendered,
   *  and the ones around them come after. */
  private settling = $state(false);
  private last: Span = { from: 0, to: 0, above: 0, below: 0 };
  /** The rows rendered, and the space the others take (a span that hasn't changed is the same
   *  object, so the rows aren't sliced again for nothing). */
  readonly span = $derived.by((): Span => {
    const n = this.outline.rows.length;
    const here = this.place === placeOf(this.outline);
    const top = here ? this.top : this.outline.logged ? Infinity : 0;
    const margin = here && !this.settling ? MARGIN : 0;
    const s = this.on ? spanOf(this.heights, top, this.height, margin) : { from: 0, to: n, above: 0, below: 0 };
    const l = this.last;
    if (s.from !== l.from || s.to !== l.to || s.above !== l.above || s.below !== l.below) this.last = s;
    return this.last;
  });
  readonly rows = $derived.by(() => this.outline.rows.slice(this.span.from, this.span.to));

  /** The log scrolled (or was scrolled) to `top`. */
  scrolled(top: number): void {
    if (this.place !== placeOf(this.outline)) this.settle();
    this.top = top;
    this.place = placeOf(this.outline);
  }

  private settle(): void {
    if (this.settling) return;
    this.settling = true;
    requestAnimationFrame(() => setTimeout(() => (this.settling = false)));
  }

  /** A rendered row's height. */
  measured(key: string, height: number): void {
    if (Math.abs((this.sizes.get(key) ?? -1) - height) < 0.5) return;
    if (this.sizes.size > 20_000) this.sizes.clear();
    this.sizes.set(key, height);
    this.seen++;
  }

  /** Row i is about to be scrolled to: render the rows around it if they aren't. */
  reveal(i: number): void {
    untrack(() => {
      const { from, to } = this.span;
      if (!this.on || (i >= from && i < to)) return;
      this.settle();
      this.scrolled(i >= this.outline.rows.length - 1 ? Infinity : offsetOf(this.heights, i) - this.height / 3);
    });
  }

  /** use:inview.sized={key}: keep this rendered row's height. */
  readonly sized = (node: HTMLElement, key: string): { destroy: () => void } => ({
    destroy: onResize(node, () => this.measured(key, node.getBoundingClientRect().height)),
  });
}
export type { InView };
export const makeInView = (o: Outline): InView => new InView(o);
