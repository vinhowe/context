// What was in front, and for how long, over some stretches of time: the window history's samples
// (each is in front until the next) clipped to the stretches. How a task is told by its windows
// (main/attention.ts keeps the history).

/** What was in front from `at` (ms) on; app "" is time that doesn't count: away (the Mac idle),
 *  or the pedal box open (as though those moments never were). */
export interface Seen {
  at: number;
  app: string;
  title: string;
}

export interface Span {
  from: number;
  to: number;
}

/** Spans, checked (from another process). */
export const isSpans = (v: unknown): v is Span[] =>
  Array.isArray(v) &&
  v.every(
    (s) =>
      typeof s === "object" && s !== null && typeof (s as Span).from === "number" && typeof (s as Span).to === "number",
  );

export interface TopWindow {
  app: string;
  title: string;
  ms: number;
}

/** The windows in front over `spans`, longest first (away aside); samples oldest first. */
export function topWindows(seen: readonly Seen[], spans: readonly Span[], now: number, n = 3): TopWindow[] {
  const by = new Map<string, TopWindow>();
  seen.forEach((s, i) => {
    if (!s.app) return;
    const until = seen[i + 1]?.at ?? now;
    let ms = 0;
    for (const sp of spans) ms += Math.max(0, Math.min(until, sp.to) - Math.max(s.at, sp.from));
    if (!ms) return;
    const key = `${s.app}\t${s.title}`;
    const w = by.get(key) ?? { app: s.app, title: s.title, ms: 0 };
    w.ms += ms;
    by.set(key, w);
  });
  return [...by.values()].sort((a, b) => b.ms - a.ms).slice(0, n);
}

/** Over some stretches: the windows in front, longest first, and how long, all told, counted
 *  (away and the pedal box aside). */
export interface InFront {
  windows: TopWindow[];
  ms: number;
}

/** What was in front over `spans`, and for how long all told. */
export function inFront(seen: readonly Seen[], spans: readonly Span[], now: number): InFront {
  const all = topWindows(seen, spans, now, Infinity);
  return { windows: all.slice(0, 3), ms: all.reduce((sum, w) => sum + w.ms, 0) };
}

/** A window in a few words: "Xcode, Context.swift" (the app alone if the title says nothing). */
export function windowWords(w: { app: string; title: string }): string {
  const title = w.title.trim();
  return title && title !== w.app ? `${w.app}, ${title}` : w.app;
}
