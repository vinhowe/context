// What you're looking at: going somewhere only changes the view (nothing's recorded), and writing
// (entry box, s) goes into what you're looking at. At the top is glance
// (glance.ts): the month's, the week's, the day's and the next two days' threads, each a section
// that folds ([ and ] step through days); ↵ on a heading opens that one thread on its own
// (docs/day-threads.md), made or not. g' shows every pin, gt the threads and gL the day's log,
// each over wherever you are, and the same again goes back there.
import { bodyOf, titleOf, type Entry, type Id, type Model } from "$shared/model";
import { bufferOf, queueOf, type Span } from "$shared/buffers";
import { doneOn, isOnDay, linesOn } from "$shared/daythreads";
import { addDays, dayOf, waitingUntil } from "$shared/plan";
import { inThreadOrder } from "$shared/threadorder";
import { dayName } from "$shared/when";
import * as act from "./actions";
import { areasIn } from "./areas";
import { pinGroups, stripPins } from "./pinview";
import { childrenOf } from "./kin";
import { dateOf, type Chip } from "./plantext";
import { store } from "./store.svelte";
import { kindOf, logOf, mapOf, setOf, threadsTop, type DayAt, type ThreadSort } from "./today";
import { track } from "./track";
import { viewedStack } from "./viewed.svelte";
import { flash, ui } from "./ui.svelte";
import { forwarding } from "./forward";
import { glanceSaid, glanceTop } from "./glance";
import { privacyContext } from "./privacy-context.svelte";
import { folds } from "./sections.svelte";

const resolved = (t: Entry): boolean => t.state === "resolved";
/** A thread's entries: a buffer's are those of every thread made as it (buffers.ts). */
const membersOf = (m: Model, t: Id): readonly Entry[] => {
  const b = m.buffers.keyOf(t);
  return b ? queueOf(m, b.span, b.of) : m.members(t);
};

class View {
  /** The thread on screen (null: Today, the buffer thread of `span` for `date`). */
  id = $state<Id | null>(null);
  /** Over the thread or day you were looking at: every pin (g'), the threads (gt), or the day's
   *  log (gL). */
  over = $state<"pins" | "threads" | "log" | null>(null);
  /** The pins view is on screen. (Setting it false leaves whatever is over the view.) */
  get pins(): boolean {
    return this.over === "pins";
  }
  set pins(on: boolean) {
    this.over = on ? "pins" : null;
  }
  /** The threads view is on screen: Recent/By area (`active`) or Largest (`largest`), and No thread. */
  get threadsView(): boolean {
    return this.over === "threads";
  }
  /** How the threads view (`gt`) is ordered: by activity/structure or by direct live entry count. */
  threadSort = $state<ThreadSort>("active");
  /** At the top, collapsed glance (glance.ts); false: one day's, week's or month's thread, as
   *  `span` and `date` say (↵ on glance's heading, and gl's panes). */
  glance = $state(true);
  /** At the top, with glance on screen. */
  get atGlance(): boolean {
    return !this.id && !this.over && this.glance;
  }
  /** The thread you're looking at: at the top, one day's (or week's, month's) buffer thread, if
   *  it's been made (none at glance, or over it: the pins view, the threads view, the log). */
  current = $derived.by(() => {
    track(store.rev);
    if (this.over || this.atGlance) return undefined;
    const e = this.id ? store.model.get(this.id) : bufferOf(store.model, this.span, this.date);
    return e && !e.deleted ? e : undefined;
  });
  /** At Today: whose buffer thread is on screen, the day's, the week's or the month's. */
  span = $state<Span>("day");
  /** The thread you went into (none at Today, even with the day's thread on screen). */
  get inThread(): Entry | undefined {
    return this.id ? this.current : undefined;
  }
  /** Everything private (privacy.ts), and whether you're in it: then nothing's out of sight. */
  private privateScope = $derived.by(() => {
    track(store.rev);
    return store.model.privacy.scope(store.model);
  });
  secret = $derived(!!this.current && this.privateScope.has(this.current.id));
  /** What's out of sight from here: everything private, unless you're in it or its task is active. */
  hidden: ReadonlySet<Id> = $derived.by(() => {
    track(store.rev);
    return this.secret ? setOf<Id>() : privacyContext.hiddenScope(store.model);
  });
  /** Private threads, for the finder to show to their whole name typed. */
  hiddenThreads = $derived.by(() => {
    track(store.rev);
    return store.model.threads().filter((t) => this.hidden.has(t.id));
  });
  /** The model as the outline sees it: what's out of sight left out (outline.ts). */
  seen = $derived({
    members: (t: Id) => membersOf(store.model, t),
    closed: (t: Id, e: Entry) => {
      const day = store.model.buffers.dayOf(t);
      return e.crossed === true || (!!day && doneOn(store.model, e.id, day));
    },
    hidden: this.hidden,
    inOrder: (t: Id, entries: readonly Entry[]) => inThreadOrder(store.model, t, entries),
  });
  unfiledCount = $derived.by(() => {
    track(store.rev);
    return store.model.unfiled().length;
  });
  /** Every unfinished thread, most recently in first (Today shows them by attention, then by
   *  structure). */
  topThreads = $derived.by(() => {
    track(store.rev);
    return store.model.threads().filter((t) => !resolved(t) && !this.hidden.has(t.id));
  });
  /** What ⌥Tab walks: the threads last looked at (viewed.svelte.ts). */
  stack = $derived.by(() => {
    track(store.rev);
    return viewedStack(store.model).filter((t) => !this.hidden.has(t.id));
  });
  threads = $derived.by(() => {
    track(store.rev);
    const all = store.model.threads().filter((t) => !this.hidden.has(t.id));
    return [...all.filter((t) => !resolved(t)), ...all.filter(resolved)];
  });
  body = $derived.by(() => {
    track(store.rev);
    return bodyOf(this.current);
  });
  // Plain view values: model entries are mutated in place, so anything shown from them is
  // re-derived per store revision (a same-reference $derived would never re-render).
  head = $derived.by(() => {
    track(store.rev);
    const c = this.current;
    return c ? { id: c.id, title: titleOf(c), state: c.state, outcome: c.outcome, text: c.text } : null;
  });
  /** Threads inside the current one: first in the pickers (kin.ts). */
  children = $derived.by(() => {
    track(store.rev);
    return childrenOf(store.model, this.current?.id);
  });
  /** Threads the current one sits inside (`_` goes up to one; with none, to Today). */
  parents = $derived.by(() => {
    track(store.rev);
    const c = this.current;
    return c
      ? [...c.filings.keys()]
          .filter((id) => store.model.get(id)?.deleted !== true)
          .map((id) => ({ id, title: titleOf(store.model.get(id)) }))
      : [];
  });
  /** The day it is (days start at 4am). From the clock, so Today rolls over by itself. */
  today = $derived(dayOf(ui.now));
  /** The day [ and ] moved to (null: today, so it follows the clock). */
  looking = $state<string | null>(null);
  /** The day on screen at Today, and what kind of day it is (in the pins view, the keys act on
   *  today; in the threads view, on the day you were looking at, so c there plans for it). */
  date = $derived(this.pins ? this.today : (this.looking ?? this.today));
  kind = $derived(kindOf(this.date, this.today));
  private at: DayAt = $derived({ day: this.date, today: this.today, now: ui.now });
  /** The threads' structure and when each last had your attention (areas.ts), once per fact. */
  areas = $derived.by(() => {
    track(store.rev);
    return areasIn(store.model, this.today);
  });
  /** In the threads view, Recent, By area and No thread, and how many are left out because
   *  they're waiting for a later day; over a day, its log. */
  top = $derived.by(() => {
    track(store.rev);
    if (this.threadsView)
      return threadsTop(store.model, this.at, this.areas, { sort: this.threadSort, hidden: this.hidden });
    if (this.atGlance) return { sections: glanceTop(store.model, this.date), waiting: {} };
    const log = this.over === "log" ? [{ section: "log" as const, entries: logOf(store.model, this.date) }] : [];
    return { sections: log, waiting: {} };
  });
  /** At glance, what each section's heading says: its thread's name and how much is in it. */
  said = $derived.by(() => {
    track(store.rev);
    return this.atGlance ? glanceSaid(store.model, this.date, this.today, this.hidden) : {};
  });
  /** Every pin, in the pins view's groups (pinview.ts); only while it's on screen. */
  pinGroups = $derived.by(() => {
    track(store.rev);
    return this.pins ? pinGroups(store.model, this.today) : [];
  });
  /** The pinned strip at the top: the thread's pins, or at Today the overall ones (none in the
   *  pins view, which is all pins). Due ones first. */
  strip = $derived.by(() => {
    track(store.rev);
    return this.pins ? [] : stripPins(store.model, this.current?.id ?? null, this.today, this.hidden);
  });
  /** The thread on screen as today sees it: on today's thread, or put off. */
  chip = $derived.by((): Chip | null => {
    track(store.rev);
    const c = this.current;
    if (c && isOnDay(store.model, c.id, this.today)) return { text: "today", warn: false };
    const until = c && waitingUntil(store.model, c.id, this.today);
    return until ? { text: `until ${dayName(until, this.today)}`, warn: false } : null;
  });
  /** For the finder: threads on today's thread, and ones put off until a later day. */
  dayTags = $derived.by(() => {
    track(store.rev);
    const later = [...store.model.plans.waiting].filter(([, opens]) => opens > this.today);
    return mapOf<Id, string>([
      ...later.map(([entry, opens]): [Id, string] => [entry, `until ${dayName(opens, this.today)}`]),
      ...linesOn(store.model, this.today).map((e): [Id, string] => [e.id, "today"]),
    ]);
  });
  /** For _ (up): the threads this one is in, most recently visited first. */
  upItems = $derived.by(() => {
    track(store.rev);
    const c = this.current;
    return c ? this.threads.filter((t) => c.filings.has(t.id)) : [];
  });
  /** Where you've been in this pane, like a browser's back list (null = Today). Every navigation
   *  records where it came from; going back doesn't. */
  readonly visited: (Id | null)[] = [];
}

export type { View };
export const makeView = (): View => new View();

const at = $state({ view: new View() });
/** The view of the pane with the keyboard (panes.svelte.ts): what the keys act on. */
export const view: View = forwarding(() => at.view);
/** The pane with the keyboard's view itself (read reactively, it follows a move between panes). */
export const focusedView = (): View => at.view;
export function focusView(v: View): void {
  at.view = v;
}

// ---- navigation between threads ------------------------------------------------------------

/** Go somewhere (null = Today). */
function goTo(id: Id | null): void {
  view.id = id;
  if (id !== null) folds.arriveThread();
}

/** Into a thread (from the pins view too). */
export function switchTo(id: Id): void {
  view.pins = false;
  if (id === view.inThread?.id) return;
  view.visited.push(view.inThread?.id ?? null);
  goTo(id);
}

/** A thread made from the finder or the command line (inside `parent`, if given): go to it, by
 *  the same rules. */
export async function createAndGo(name: string, parent?: Id): Promise<void> {
  view.pins = false;
  view.visited.push(view.inThread?.id ?? null);
  const id = await act.newThread(name, { parent });
  goTo(id);
}

/** g': every pin, from every thread; g' again (or q, -) goes back to where you were. */
export function togglePins(): void {
  view.over = view.pins ? null : "pins";
}

/** gt: the threads (Recent, By area, No thread); gt again (or q, -) goes back to where you were. */
export function toggleThreads(): void {
  view.over = view.threadsView ? null : "threads";
}

/** gs: in the threads view, switch between Active (Recent / By area) and Largest (most entries);
 *  outside it, open the threads view sorted by Largest. */
export function toggleThreadSort(target: View = view): void {
  if (!target.threadsView) {
    target.threadSort = "largest";
    target.over = "threads";
    return;
  }
  target.threadSort = target.threadSort === "largest" ? "active" : "largest";
}

/** gL: the day's log, everything written that day from every thread (in a thread, today's); gL
 *  again (or q, -) goes back to where you were. */
export function toggleLog(): void {
  view.over = view.over === "log" ? null : "log";
}

/** q: to the top, glance for the day it is, the week and the day open. From the pins, threads or
 *  log view, back to where you were. */
export function leave(): void {
  if (view.over) {
    view.over = null;
    return;
  }
  const c = view.inThread;
  const away = view.looking !== null || !view.glance;
  view.looking = null;
  view.span = "day";
  view.glance = true;
  folds.arrive();
  if (!c) {
    if (away) ui.message = null;
    else flash("Already at Today");
    return;
  }
  view.visited.push(c.id);
  goTo(null);
  flash("Today, [[-]] to go back");
}

/** [ and ]: at Today, the day (or week, month) before or after the one on screen, by a day. Back
 *  at today, nothing to say: it's where q goes. */
export function shiftDay(n: number): void {
  if (view.id || view.over) return;
  const day = addDays(view.date, n);
  view.looking = day === view.today ? null : day;
  if (view.looking) flash(`${dateOf(day, view.today)}, [[q]] back to today`);
  else ui.message = null;
}

/** A spot in the back list that no longer makes sense: deleted, or where you already are. */
function stale(id: Id): boolean {
  const e = store.model.get(id);
  return id === view.id || !e || !!e.deleted;
}

/** -: back to where you were before (repeat to keep going back). With nothing left: Today. From
 *  the pins or threads view, back to where you were. */
export function back(): void {
  if (view.over) {
    view.over = null;
    return;
  }
  let prev: Id | null | undefined;
  do {
    prev = view.visited.pop();
  } while (prev && stale(prev));
  if (prev) goTo(prev);
  else if (view.id) goTo(null);
  else if (prev === undefined) flash("Nothing to go back to");
}

/** ⌃6: the previous thread. */
export function alternate(): void {
  const prev = view.stack.find((t) => t.id !== view.current?.id);
  if (prev) switchTo(prev.id);
  else flash("No previous thread");
}
