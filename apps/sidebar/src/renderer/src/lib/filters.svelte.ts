// The / filter on this device: each thread's own filter, kept until you change or clear it, and
// the filters you've used (the / line's history, one for every thread). It's how you're looking
// here, not a fact about the threads, so it stays out of the log: one localStorage key, and the
// app works as if nothing had been saved when storage is empty, unreadable or throws.
import type { Id, Stance } from "$shared/model";
import { matches, parseFilter, remember, shapeOf, type Filter } from "./filter";
import { flash, ui } from "./ui.svelte";
import { used } from "./usage";
import { view } from "./view.svelte";

const KEY = "sidebar.filters";

interface Saved {
  /** Each thread's filter line, by thread id. */
  threads: Record<Id, string>;
  /** Filters used, oldest first. */
  past: string[];
}

const strings = (x: unknown): string[] =>
  Array.isArray(x) ? (x as unknown[]).filter((s): s is string => typeof s === "string") : [];

/** What was saved, checked: anything that isn't what it should be is left out. */
function read(raw: unknown): Saved {
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as { threads?: unknown; past?: unknown };
  const threads = typeof o.threads === "object" && o.threads !== null ? o.threads : {};
  const lines = Object.entries(threads as Record<string, unknown>).filter(
    (kv): kv is [string, string] => typeof kv[1] === "string",
  );
  return { threads: Object.fromEntries(lines), past: strings(o.past) };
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
  threads = $state<Record<Id, string>>(saved.threads);
  past = $state<string[]>(saved.past);
}

export const filters = new Filters();

function save(): void {
  // (Field by field: a class's $state fields are accessors, which JSON.stringify doesn't see.)
  const saving: Saved = { threads: $state.snapshot(filters.threads), past: $state.snapshot(filters.past) };
  try {
    localStorage.setItem(KEY, JSON.stringify(saving));
  } catch {
    // Not kept past this run on this device; everything else still works.
  }
}

/** A thread's filter as typed ("": none). */
export const filterLine = (thread: Id | undefined): string => (thread ? (filters.threads[thread] ?? "") : "");

/** A thread's filter, read (none: everything shows). */
export function filterOf(thread: Id | undefined): Filter | undefined {
  const line = filterLine(thread);
  const f = line ? parseFilter(line) : undefined;
  return f && !("error" in f) ? f : undefined;
}

/** Set a thread's filter ("" clears it). A filter used is remembered for the / line. */
export function setFilter(thread: Id, line: string): void {
  const rest = Object.entries(filters.threads).filter(([id]) => id !== thread);
  filters.threads = Object.fromEntries(line ? [...rest, [thread, line]] : rest);
  filters.past = remember(filters.past, line);
  save();
}

/** /: the filter line, for the thread on screen. */
export function startFilter(): void {
  const c = view.current;
  if (c) ui.overlay = { kind: "filter", thread: c.id };
  else flash("Open a thread to filter it", "warn");
}

/** ↵ in the / line: the thread's filter, or with nothing typed, none. A line that doesn't read
 *  as a filter says why and changes nothing. */
export function applyFilter(thread: Id, typed: string): void {
  const line = typed.trim();
  const f = line ? parseFilter(line) : undefined;
  if (f && "error" in f) {
    used("filter.invalid");
    flash(f.error, "warn");
    return;
  }
  used(f ? "filter.set" : "filter.clear", f && shapeOf(f));
  if (line || filterLine(thread)) setFilter(thread, line);
}

/** Whether the thread on screen's filter hides something written there (the flash says so). */
export function hiddenHere(text: string, stance: Stance | null): boolean {
  const f = filterOf(view.current?.id);
  return !!f && !matches(f, text, stance ?? undefined);
}
