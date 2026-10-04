// Deterministic wake-time computation. Runs must never assemble a `date` string in their
// heads (we hit real timezone bugs doing that); they call the `compute_wake` tool, which is
// this function. Pure and unit-tested: (spec, now, tz) -> exact UTC ISO. The correct
// timezone/DST logic lives here in one place instead of being copy-pasted into every spec.

export interface WakeSpec {
  /** Relative offset from now, e.g. "10 minutes", "3 days", "1 week 2 days". */
  offset?: string;
  /** Local time of day "HH:MM". With offset: snap to it on the offset date. Alone: next
   *  occurrence today-or-tomorrow. With weekday: the time on that weekday. */
  time?: string;
  /** Next occurrence of this weekday (strictly future), e.g. "sunday". */
  weekday?: string;
  /** Explicit local wall-clock "YYYY-MM-DD HH:MM" (or with :SS). */
  datetime?: string;
  /** IANA timezone; defaults to the server's configured zone. */
  tz?: string;
}

import { capture } from "./narrow.js";

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** Compute an absolute wake timestamp as UTC ISO (`YYYY-MM-DDTHH:MM:SSZ`). */
export function computeWake(spec: WakeSpec, nowMs: number, defaultTz: string): string {
  const tz = (spec.tz ?? "").trim() || defaultTz;

  if (spec.datetime) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(spec.datetime.trim());
    if (!m) throw new Error(`bad datetime "${spec.datetime}" (want "YYYY-MM-DD HH:MM")`);
    const g = (i: number): number => Number(capture(m, i));
    return toIso(wallClockToUtc(g(1), g(2), g(3), g(4), g(5), Number(m[6] ?? 0), tz));
  }

  if (spec.weekday) {
    const target = WEEKDAYS.indexOf(spec.weekday.trim().toLowerCase());
    if (target < 0) throw new Error(`bad weekday "${spec.weekday}"`);
    const { hh, mm } = parseTime(spec.time ?? "09:00");
    const nowParts = zonedParts(nowMs, tz);
    // Days until the next occurrence of `target`, strictly in the future at (hh:mm).
    let delta = (target - nowParts.weekday + 7) % 7;
    const base = wallClockToUtc(nowParts.year, nowParts.month, nowParts.day, hh, mm, 0, tz);
    if (delta === 0 && base <= nowMs) delta = 7; // today's time already passed → next week
    const dayMs = addDaysWallClock(nowParts, delta, hh, mm, tz);
    return toIso(dayMs);
  }

  if (spec.offset || spec.time) {
    let atMs = nowMs;
    if (spec.offset) atMs += parseOffsetMs(spec.offset);
    if (spec.time) {
      const { hh, mm } = parseTime(spec.time);
      const p = zonedParts(atMs, tz);
      let snapped = wallClockToUtc(p.year, p.month, p.day, hh, mm, 0, tz);
      // time-of-day alone (no offset): roll to tomorrow if today's already past
      if (!spec.offset && snapped <= nowMs) {
        const t = zonedParts(snapped + 24 * 3600 * 1000, tz);
        snapped = wallClockToUtc(t.year, t.month, t.day, hh, mm, 0, tz);
      }
      atMs = snapped;
    }
    return toIso(atMs);
  }

  throw new Error("empty wake spec: give offset, time, weekday, or datetime");
}

function parseTime(t: string): { hh: number; mm: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  if (!m) throw new Error(`bad time "${t}" (want "HH:MM")`);
  const hh = Number(capture(m, 1));
  const mm = Number(capture(m, 2));
  if (hh > 23 || mm > 59) throw new Error(`bad time "${t}"`);
  return { hh, mm };
}

function parseOffsetMs(offset: string): number {
  const units: Record<string, number> = {
    minute: 60_000,
    min: 60_000,
    hour: 3_600_000,
    day: 86_400_000,
    week: 604_800_000,
  };
  let total = 0;
  let matched = false;
  for (const m of offset.matchAll(/(\d+)\s*(week|day|hour|minute|min)s?/gi)) {
    const unit = units[capture(m, 2).toLowerCase()];
    if (unit === undefined) throw new Error(`bad offset unit in "${offset}"`); // never: the pattern only matches known units
    total += Number(capture(m, 1)) * unit;
    matched = true;
  }
  if (!matched) throw new Error(`bad offset "${offset}" (e.g. "10 minutes", "3 days")`);
  return total;
}

/** The wall-clock parts a given instant shows in `tz`. */
function zonedParts(ms: number, tz: string): { year: number; month: number; day: number; weekday: number } {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  });
  const parts = Object.fromEntries(dtf.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday ?? "");
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), weekday };
}

/** Convert a wall clock (as seen in `tz`) to the UTC instant, DST-correct. */
function wallClockToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const asIfUtc = Date.UTC(y, mo - 1, d, h, mi, s);
  // What (y,mo,d,h,mi,s) does tz show for that guessed instant? The gap is tz's offset.
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(dtf.formatToParts(new Date(asIfUtc)).map((x) => [x.type, x.value]));
  const shown = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  );
  return asIfUtc - (shown - asIfUtc);
}

/** From now's local date, advance `days` and land at (hh:mm) local, DST-correct. */
function addDaysWallClock(
  now: { year: number; month: number; day: number },
  days: number,
  hh: number,
  mm: number,
  tz: string,
): number {
  // Move via a noon anchor to dodge DST-transition ambiguity, then set the real time.
  const anchor = Date.UTC(now.year, now.month - 1, now.day + days, 12, 0, 0);
  const p = zonedParts(anchor, tz);
  return wallClockToUtc(p.year, p.month, p.day, hh, mm, 0, tz);
}

function toIso(ms: number): string {
  return new Date(Math.round(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}
