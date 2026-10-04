// What you're looking at vs. the thread you're in. With focus tracking on (the default) they're
// the same: going somewhere records a focus. With it off, going somewhere only changes the view,
// and t records a focus by hand. Writing (entry box, s) goes into what you're looking at.
// Tracking itself is a fact in the log, so it's the same on every device. At the top is Today:
// the day's plan, then everything else (plan.ts says what goes where).
import { untrack } from "svelte";
import { bodyOf, titleOf, type Entry, type Id, type Model } from "$shared/model";
import { carryOver, dayOf, planFor, suggestions, waitingUntil, type DayItem } from "$shared/plan";
import { focusMinutes } from "$shared/record";
import { dayName } from "$shared/when";
import * as act from "./actions";
import type { TopSection } from "./outline";
import { carriedRow, pastLimit, plannedRow, suggestedRow, todayChip, type Chip, type RowPlan } from "./plantext";
import { store } from "./store.svelte";
import { track } from "./track";
import { flash, ui } from "./ui.svelte";

const resolved = (t: Entry): boolean => t.state === "resolved";
const entriesOf = (m: Model, items: { entry: Id }[]): Entry[] =>
  items.map((i) => m.get(i.entry)).filter((e): e is Entry => !!e);
/** Minutes spent today against an item's limit (none without one). */
const spentOn = (m: Model, item: DayItem, today: string): number =>
  item.limit ? focusMinutes(m, item.entry, today, ui.now) : 0;

class View {
  /** The thread on screen (null: Today). */
  id = $state<Id | null>(null);
  tracking = $derived.by(() => {
    track(store.rev);
    return store.model.tracking;
  });
  /** The thread you're in (recorded). */
  focused = $derived.by(() => {
    track(store.rev);
    return store.model.current;
  });
  /** The thread you're looking at. */
  current = $derived.by(() => {
    track(store.rev);
    const e = store.model.get(this.id);
    return e && !e.deleted ? e : undefined;
  });
  unfiledCount = $derived.by(() => {
    track(store.rev);
    return store.model.unfiled().length;
  });
  /** The zoomed-out view is organized by attention, not structure: every unfinished thread,
   *  most recently in first, wherever else it's associated. */
  topThreads = $derived.by(() => {
    track(store.rev);
    return store.model.threads().filter((t) => !resolved(t));
  });
  stack = $derived.by(() => {
    track(store.rev);
    return store.model.stack();
  });
  threads = $derived.by(() => {
    track(store.rev);
    const all = store.model.threads();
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
  /** Threads the current one sits inside (`_` goes up to one; with none, to Today). */
  parents = $derived.by(() => {
    track(store.rev);
    const c = this.current;
    return c ? [...c.filings.keys()].map((id) => ({ id, title: titleOf(store.model.get(id)) })) : [];
  });
  /** The day it is (days start at 4am). From the clock, so Today rolls over by itself. */
  today = $derived(dayOf(ui.now));
  /** Today's plan, commitments carried over from earlier days, and suggestions (plan.ts). */
  day = $derived.by(() => {
    track(store.rev);
    const m = store.model;
    return { plan: planFor(m, this.today), carried: carryOver(m, this.today), suggested: suggestions(m, this.today) };
  });
  /** Today's sections (an entry shows in one at most), and how many in the last two are left out
   *  because they're waiting for a later day. */
  top = $derived.by(() => {
    track(store.rev);
    const m = store.model;
    const { plan, carried, suggested } = this.day;
    const shown = new Set([...carried, ...plan, ...suggested].map((i) => i.entry));
    const later = (e: Entry) => waitingUntil(m, e.id, this.today) !== undefined;
    const threads = this.topThreads.filter((e) => !shown.has(e.id));
    const unfiled = m.unfiled().filter((e) => !shown.has(e.id));
    const sections: TopSection[] = [
      { section: "carried", entries: entriesOf(m, carried) },
      { section: "plan", entries: entriesOf(m, plan) },
      { section: "suggested", entries: entriesOf(m, suggested) },
      { section: "threads", entries: threads.filter((e) => !later(e)) },
      { section: "unfiled", entries: unfiled.filter((e) => !later(e)) },
    ];
    return { sections, waiting: { threads: threads.filter(later).length, unfiled: unfiled.filter(later).length } };
  });
  /** How each row in Today's day sections shows the day (limits fill with the clock). */
  rowPlans = $derived.by(() => {
    track(store.rev);
    const m = store.model;
    const { carried, plan, suggested } = this.day;
    return new Map<Id, RowPlan>([
      ...carried.map((c): [Id, RowPlan] => [c.entry, carriedRow(c, this.today)]),
      ...plan.map((i): [Id, RowPlan] => [i.entry, plannedRow(i, spentOn(m, i, this.today))]),
      ...suggested.map((s): [Id, RowPlan] => [s.entry, suggestedRow(s, this.today)]),
    ]);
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
      ...this.day.plan.map((i): [Id, string] => [i.entry, "today"]),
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
 *  like ⌥Tab or the away rule). Called while the app sets up. */
export function followFocus(): void {
  $effect(() => {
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
  if (id === view.current?.id) return;
  visited.push(view.current?.id ?? null);
  void goTo(id);
}

/** A thread made from the finder or the command line (inside `parent`, if given): go to it, by
 *  the same rules. */
export async function createAndGo(name: string, parent?: Id): Promise<void> {
  visited.push(view.current?.id ?? null);
  const id = await act.newThread(name, { parent, focus: view.tracking });
  if (!view.tracking) view.id = id;
}

/** q: to Today (with tracking on, that also means you're in no thread). */
export async function leave(): Promise<void> {
  const c = view.current;
  if (!c) {
    flash("Already at Today");
    return;
  }
  const t = titleOf(c);
  visited.push(c.id);
  await goTo(null);
  flash(view.tracking ? `Left ${t}, [[-]] to go back` : "Today, [[-]] to go back");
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

/** -: back to where you were before (repeat to keep going back). With nothing left: Today. */
export async function back(): Promise<void> {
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
