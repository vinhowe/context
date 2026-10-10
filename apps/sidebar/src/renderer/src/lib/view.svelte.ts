// What you're looking at vs. the thread you're in. With focus tracking on (the default) they're
// the same: going somewhere records a focus. With it off, going somewhere only changes the view,
// and t records a focus by hand. Writing (entry box, s) goes into what you're looking at.
// Tracking itself is a fact in the log, so it's the same on every device. At the top is Today,
// for any day ([ and ] move between them): the day's plan, then everything else (today.ts says
// what goes where). g' shows every pin, over wherever you are, and g' again goes back there.
import { untrack } from "svelte";
import { bodyOf, titleOf, type Entry, type Id, type Model } from "$shared/model";
import { addDays, dayOf, planFor, waitingUntil, type DayItem } from "$shared/plan";
import { focusMinutes } from "$shared/record";
import { dayName } from "$shared/when";
import * as act from "./actions";
import { areasIn } from "./areas";
import { pinGroups, stripPins } from "./pinview";
import { childrenOf } from "./kin";
import { MORE_STEP, type MoreSection } from "./lately";

const FIVE_EACH: Record<MoreSection, number> = { suggested: MORE_STEP, unsorted: MORE_STEP };
import { recentOf } from "./recency";
import { dateOf, pastLimit, todayChip, type Chip } from "./plantext";
import { store } from "./store.svelte";
import { dayParts, kindOf, rowPlansOf, threadsTop, topSections, type DayAt } from "./today";
import { track } from "./track";
import { viewedStack } from "./viewed.svelte";
import { flash, ui } from "./ui.svelte";

const resolved = (t: Entry): boolean => t.state === "resolved";
/** Minutes spent today against an item's limit (none without one). */
const spentOn = (m: Model, item: DayItem, today: string): number =>
  item.limit ? focusMinutes(m, item.entry, today, ui.now) : 0;

class View {
  /** The thread on screen (null: Today). */
  id = $state<Id | null>(null);
  /** Over the thread or day you were looking at: every pin (g'), or the threads (gt). */
  over = $state<"pins" | "threads" | null>(null);
  /** The pins view is on screen. (Setting it false leaves whatever is over the view.) */
  get pins(): boolean {
    return this.over === "pins";
  }
  set pins(on: boolean) {
    this.over = on ? "pins" : null;
  }
  /** The threads view is on screen: Recent, By area, and what's in no thread. */
  get threadsView(): boolean {
    return this.over === "threads";
  }
  tracking = $derived.by(() => {
    track(store.rev);
    return store.model.tracking;
  });
  /** The thread you're in (recorded). */
  focused = $derived.by(() => {
    track(store.rev);
    return store.model.current;
  });
  /** The thread you're looking at (none in the pins view: it's at the top, like Today). */
  current = $derived.by(() => {
    track(store.rev);
    const e = this.over ? undefined : store.model.get(this.id);
    return e && !e.deleted ? e : undefined;
  });
  /** Everything private (privacy.ts), and whether you're in it: then nothing's out of sight. */
  private privateScope = $derived.by(() => {
    track(store.rev);
    return store.model.privacy.scope(store.model);
  });
  secret = $derived(!!this.current && this.privateScope.has(this.current.id));
  /** What's out of sight from here: everything private, unless you're in it. */
  hidden: ReadonlySet<Id> = $derived(this.secret ? new Set<Id>() : this.privateScope);
  /** Private threads, for the finder to show to their whole name typed. */
  hiddenThreads = $derived(store.model.threads().filter((t) => this.hidden.has(t.id)));
  /** The model as the outline sees it: what's out of sight left out (outline.ts). */
  seen = $derived({ members: (t: Id) => store.model.members(t), hidden: this.hidden });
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
  /** How many of each list that shows five at a time is shown (lately.ts; "more" adds to it),
   *  and the day that was: each day starts again at five. */
  private shownOn = $state({ day: "", n: FIVE_EACH });
  private shownToday = (): Record<MoreSection, number> =>
    this.shownOn.day === this.today ? this.shownOn.n : FIVE_EACH;
  shown = (list: MoreSection): number => this.shownToday()[list];
  setShown(list: MoreSection, n: number): void {
    this.shownOn = { day: this.today, n: { ...this.shownToday(), [list]: n } };
  }

  /** That day's plan, what's carried over to it, what else got time, and suggestions (today.ts). */
  day = $derived.by(() => {
    track(store.rev);
    // Suggested offers a few of Recent's threads too, so choosing doesn't need the threads view.
    const recent = recentOf(this.topThreads, this.areas.activity, this.at.now, Infinity);
    return dayParts(store.model, this.at, recent, this.shown("suggested"));
  });
  /** The threads' structure and when each last had your attention (areas.ts), once per fact. */
  areas = $derived.by(() => {
    track(store.rev);
    return areasIn(store.model, this.today);
  });
  /** At Today, that day's sections (the day, then its log); in the threads view, Recent, By area
   *  and No thread, and how many are left out because they're waiting for a later day. */
  top = $derived.by(() => {
    track(store.rev);
    return this.threadsView
      ? threadsTop(store.model, this.at, this.areas)
      : topSections(store.model, this.day, this.at, this.shown("unsorted"));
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
    return this.pins ? [] : stripPins(store.model, this.current?.id ?? null, this.today);
  });
  /** How each row in the day's sections shows the day (limits and Also fill with the clock). */
  rowPlans = $derived.by(() => {
    track(store.rev);
    return rowPlansOf(store.model, this.day, this.at);
  });
  /** The thread on screen as today sees it: on the plan, and how it's going; or put off. */
  chip = $derived.by((): Chip | null => {
    track(store.rev);
    const c = this.current;
    const item = c && store.model.plans.item(this.today, c.id);
    if (item?.choice === "in") return todayChip(item, spentOn(store.model, item, this.today));
    const until = c && waitingUntil(store.model, c.id, this.today);
    return until ? { text: `until ${dayName(until, this.today)}`, warn: false } : null;
  });
  /** Said quietly in the mode line: the thread you're in is past the limit you gave it today. */
  overLimit = $derived.by(() => {
    track(store.rev);
    const f = this.focused;
    const item = f && store.model.plans.item(this.today, f.id);
    if (item?.choice !== "in" || !item.limit || item.outcome === "done") return null;
    return spentOn(store.model, item, this.today) >= item.limit ? pastLimit(item.limit, titleOf(f)) : null;
  });
  /** For the finder: threads on today's plan, and ones put off until a later day. */
  dayTags = $derived.by(() => {
    track(store.rev);
    const later = [...store.model.plans.waiting].filter(([, opens]) => opens > this.today);
    return new Map<Id, string>([
      ...later.map(([entry, opens]): [Id, string] => [entry, `until ${dayName(opens, this.today)}`]),
      ...planFor(store.model, this.today).map((i): [Id, string] => [i.entry, "today"]),
    ]);
  });
  /** The ⌥Tab stack behind the thread on screen. */
  behind = $derived.by(() => {
    track(store.rev);
    return this.stack
      .filter((t) => t.id !== this.current?.id)
      .slice(0, 4)
      .map((t) => ({ id: t.id, title: titleOf(t) }));
  });
  /** For _ (up): the threads this one is in, most recently visited first. */
  upItems = $derived.by(() => {
    track(store.rev);
    const c = this.current;
    return c ? this.threads.filter((t) => c.filings.has(t.id)) : [];
  });
  /** For F: the threads this one is already in (picking removes), then everything else. */
  inItems = $derived.by(() => {
    track(store.rev);
    const c = this.current;
    if (!c) return [];
    const isIn = (t: Entry) => c.filings.has(t.id);
    return [...this.threads.filter(isIn), ...this.threads.filter((t) => t.id !== c.id && !isIn(t))];
  });
}

export const view = new View();

/** Tracking on: the view follows the recorded focus (including focus changes from elsewhere,
 *  like ⌥Tab or the away rule). Called while the app sets up. Before the screen updates, so a
 *  focus that arrives moves the view in the same update, not after drawing where it was. */
export function followFocus(): void {
  $effect.pre(() => {
    const f = view.focused?.id ?? null;
    const on = view.tracking;
    untrack(() => {
      if (on) view.id = f;
    });
  });
}

// ---- navigation between threads ------------------------------------------------------------
// Where you've been this session, like a browser's back list (null = Today). Every
// navigation records where it came from; going back doesn't.
const visited: (Id | null)[] = [];

/** Go somewhere (null = Today). Tracking on: that's a recorded focus or unfocus.
 *  Off: only the view changes. */
async function goTo(id: Id | null): Promise<void> {
  if (!view.tracking) view.id = id;
  else if (id) await act.focusThread(id);
  else if (view.focused) await act.leaveThread(view.focused.id);
  else view.id = null;
}

export function switchTo(id: Id): void {
  void goInto(id);
}

/** switchTo, done once you're there (from the pins view too). */
export async function goInto(id: Id): Promise<void> {
  view.pins = false;
  if (id === view.current?.id) return;
  visited.push(view.current?.id ?? null);
  await goTo(id);
}

/** A thread made from the finder or the command line (inside `parent`, if given): go to it, by
 *  the same rules. */
export async function createAndGo(name: string, parent?: Id): Promise<void> {
  view.pins = false;
  visited.push(view.current?.id ?? null);
  const id = await act.newThread(name, { parent, focus: view.tracking });
  if (!view.tracking) view.id = id;
}

/** g': every pin, from every thread; g' again (or q, -) goes back to where you were. */
export function togglePins(): void {
  view.over = view.pins ? null : "pins";
}

/** gt: the threads (Recent, By area, No thread); gt again (or q, -) goes back to where you were. */
export function toggleThreads(): void {
  view.over = view.threadsView ? null : "threads";
}

/** q: to Today, the day it is (with tracking on, that also means you're in no thread). From the
 *  pins or threads view, back to where you were. */
export async function leave(): Promise<void> {
  if (view.over) {
    view.over = null;
    return;
  }
  const c = view.current;
  const away = view.looking;
  view.looking = null;
  if (!c) {
    if (away) ui.message = null;
    else flash("Already at Today");
    return;
  }
  const t = titleOf(c);
  visited.push(c.id);
  await goTo(null);
  flash(view.tracking ? `Left ${t}, [[-]] to go back` : "Today, [[-]] to go back");
}

/** [ and ]: at Today, the day before or after the one on screen. Back at today, nothing to say:
 *  it's where q goes. */
export function shiftDay(n: number): void {
  if (view.current || view.over) return;
  const day = addDays(view.date, n);
  view.looking = day === view.today ? null : day;
  if (view.looking) flash(`${dateOf(day, view.today)}, [[q]] back to today`);
  else ui.message = null;
}

/** t: record that you're in what you're looking at (at Today: in no thread). */
export async function recordFocus(): Promise<void> {
  const c = view.current;
  if (c) {
    if (view.focused?.id !== c.id) await act.focusThread(c.id);
    flash(`In ${titleOf(c)}`);
  } else {
    if (view.focused) await act.leaveThread(view.focused.id);
    flash("In no thread");
  }
}

/** T: focus tracking on/off, on every device. Turning it on records where you are now. */
export async function toggleTracking(): Promise<void> {
  const on = !view.tracking;
  if (on) await recordFocus();
  await act.setTracking(on);
  flash(on ? "Focus tracking on" : "Focus tracking off: looking around isn't recorded, [[t]] records by hand");
}

/** A spot in the back list that no longer makes sense: deleted, or where you already are. */
function stale(id: Id): boolean {
  const e = store.model.get(id);
  return id === view.current?.id || !e || !!e.deleted;
}

/** -: back to where you were before (repeat to keep going back). With nothing left: Today. From
 *  the pins or threads view, back to where you were. */
export async function back(): Promise<void> {
  if (view.over) {
    view.over = null;
    return;
  }
  let prev: Id | null | undefined;
  do {
    prev = visited.pop();
  } while (prev && stale(prev));
  if (prev) await goTo(prev);
  else if (view.current) await goTo(null);
  else if (prev === undefined) flash("Nothing to go back to");
}

/** _: up to a thread this one is in. One: go there. Several: pick. None: Today. */
export function goUp(): void {
  if (!view.current) {
    flash("Already at Today");
    return;
  }
  const [first, ...more] = view.parents.filter((p) => !store.model.get(p.id)?.deleted);
  if (!first) void leave();
  else if (!more.length) switchTo(first.id);
  else ui.overlay = { kind: "switcher", purpose: "up", back: "root" };
}

/** ⌃6: the previous thread. */
export function alternate(): void {
  const prev = view.stack.find((t) => t.id !== view.current?.id);
  if (prev) switchTo(prev.id);
  else flash("No previous thread");
}

/** F / :in: put the thread on screen into another, or take it out if it's already there. */
export async function toggleIn(id: Id): Promise<void> {
  const c = view.current;
  if (!c) return;
  const t = titleOf(store.model.get(id));
  if (c.filings.has(id)) {
    await act.unfile(c.id, id);
    flash(`No longer in ${t}`);
  } else {
    await act.fileInto(c.id, id);
    flash(`Now in ${t}`);
  }
}
