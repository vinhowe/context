// The / filter on this device: each thread's own filter, and Today's, each with where it looks
// (`/`: the thread and everything inside it, at Today everything; g/: only the thread's own
// entries, at Today those in no thread; scope.ts), kept until you change or clear it, and the
// filters you've used (the / line's history, one for every place). It's how you're looking here,
// not a fact about the threads, so it stays out of the log: one localStorage key, and the app
// works as if nothing had been saved when storage is empty, unreadable or throws.
import type { Id } from "$shared/model";
import { matches, parseFilter, remember, shapeOf, type Filter, type Seen } from "./filter";
import { flash, ui } from "./ui.svelte";
import { used } from "./usage";
import { view } from "./view.svelte";

const KEY = "sidebar.filters";

/** A place's filter as typed, and whether it looks inside (`/`) or only at the place's own (g/). */
export interface Kept {
  line: string;
  deep: boolean;
}

interface Saved {
  /** Each thread's filter, by thread id. */
  threads: Record<Id, Kept>;
  /** Today's (everything, or what's in no thread). */
  today?: Kept;
  /** Filters used, oldest first. */
  past: string[];
}

const strings = (x: unknown): string[] =>
  Array.isArray(x) ? (x as unknown[]).filter((s): s is string => typeof s === "string") : [];

/** A filter as saved. Saved by a build before scopes, as its line alone: it looked only at the
 *  thread's own entries, so it still does (g/), until it's changed. */
function keptOf(x: unknown): Kept | undefined {
  if (typeof x === "string") return x ? { line: x, deep: false } : undefined;
  const o = (typeof x === "object" && x !== null ? x : {}) as { line?: unknown; deep?: unknown };
  return typeof o.line === "string" && o.line && typeof o.deep === "boolean"
    ? { line: o.line, deep: o.deep }
    : undefined;
}

/** What was saved, checked: anything that isn't what it should be is left out. */
function read(raw: unknown): Saved {
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as {
    threads?: unknown;
    today?: unknown;
    past?: unknown;
  };
  const threads = typeof o.threads === "object" && o.threads !== null ? o.threads : {};
  const kept = Object.entries(threads as Record<string, unknown>).flatMap(([id, x]): [string, Kept][] => {
    const k = keptOf(x);
    return k ? [[id, k]] : [];
  });
  const today = keptOf(o.today);
  return { threads: Object.fromEntries(kept), ...(today ? { today } : {}), past: strings(o.past) };
}

function load(): Saved {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return read(raw);
  } catch {
    return { threads: {}, past: [] };
  }
}

const saved = load();

class Filters {
  threads = $state<Record<Id, Kept>>(saved.threads);
  today = $state<Kept | undefined>(saved.today);
  past = $state<string[]>(saved.past);
}

export const filters = new Filters();

function save(): void {
  // (Field by field: a class's $state fields are accessors, which JSON.stringify doesn't see.)
  const today = $state.snapshot(filters.today);
  const saving: Saved = {
    threads: $state.snapshot(filters.threads),
    ...(today ? { today } : {}),
    past: $state.snapshot(filters.past),
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(saving));
  } catch {
    // Not kept past this run on this device; everything else still works.
  }
}

/** A place's filter as typed, and where it looks (none: no filter). `place` null: Today. */
export const keptAt = (place: Id | null): Kept | undefined => (place ? filters.threads[place] : filters.today);

/** A filter in force: read, with its line and where it looks. */
export interface Applied extends Kept {
  place: Id | null;
  filter: Filter;
}

/** A place's filter, read (none: everything shows). */
export function appliedAt(place: Id | null): Applied | undefined {
  const k = keptAt(place);
  const f = k ? parseFilter(k.line) : undefined;
  return k && f && !("error" in f) ? { ...k, place, filter: f } : undefined;
}

/** As it's typed (the / bar, FilterBar.svelte): the place's filter, live, without remembering it
 *  among the filters used; a line that doesn't read yet ("#>") leaves what shows. */
export function previewFilter(place: Id | null, deep: boolean, typed: string): void {
  const line = typed.trim();
  const f = line ? parseFilter(line) : undefined;
  if (!(f && "error" in f)) setFilter(place, line, deep, false);
}

/** No filter here: the bar's × or Esc, or Esc in the log while one is on. */
export function clearFilter(place: Id | null, how = "×"): void {
  used("filter.clear", how);
  setFilter(place, "", true, false);
}

/** Set a place's filter ("" clears it). A filter used is remembered for the / line. */
export function setFilter(place: Id | null, line: string, deep: boolean, keep = true): void {
  const kept = line ? { line, deep } : undefined;
  if (!place) filters.today = kept;
  else {
    const rest = Object.entries(filters.threads).filter(([id]) => id !== place);
    filters.threads = Object.fromEntries(kept ? [...rest, [place, kept]] : rest);
  }
  if (keep) filters.past = remember(filters.past, line);
  save();
}

/** Where the filter keys act: the thread on screen, or Today. From the pins view, where it was
 *  opened over (it closes: the pins view is every pin, never filtered). */
function here(): Id | null {
  view.pins = false;
  return view.current?.id ?? null;
}

/** / (`deep`) or g/: the filter line, for the thread on screen or Today. */
export function startFilter(deep: boolean): void {
  ui.overlay = { kind: "filter", place: here(), deep };
}

/** ↵ in the / line: the place's filter, looking where the line said, or with nothing typed, none.
 *  A line that doesn't read as a filter says why and changes nothing. */
export function applyFilter(place: Id | null, deep: boolean, typed: string): void {
  const line = typed.trim();
  const f = line ? parseFilter(line) : undefined;
  if (f && "error" in f) {
    used("filter.invalid");
    flash(f.error, "warn");
    return;
  }
  used(f ? "filter.set" : "filter.clear", f && shapeOf(f));
  if (line || keptAt(place)) setFilter(place, line, deep);
}

/** ' and ": that filter here, looking inside (at Today, everywhere); pressed again while it's the
 *  filter, none. */
export function toggleFilter(line: string): void {
  const place = here();
  const k = keptAt(place);
  const again = k?.deep === true && k.line === line;
  setFilter(place, again ? "" : line, true);
  if (again) flash("Filter cleared");
}

/** Whether the filter on screen hides something just written here (`filed`: into threads; at
 *  Today, g/ shows only what's in none). The flash says so. */
export function hiddenHere(row: Seen, filed: boolean): boolean {
  const a = view.over ? undefined : appliedAt(view.current?.id ?? null);
  return !!a && ((!a.place && !a.deep && filed) || !matches(a.filter, row));
}
