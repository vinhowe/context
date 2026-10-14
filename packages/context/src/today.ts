// Today's looks, kept by the service worker as it sends them, for the pages' totals ("23m on X
// today"), every tab's together. A day starts at 4am, as the threads' days do.
import type { Said } from "./looking";

type Kept = Omit<Said, "id">;
interface Today {
  day: string;
  looks: Record<string, Kept>;
}

const DAY_STARTS_H = 4;

/** The day `ms` is in, as a local date ("2026-10-13"); before 4am, the day before. */
export function dayOf(ms: number): string {
  const d = new Date(ms - DAY_STARTS_H * 3600_000);
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** `today` with `look` said (a new day starts empty). */
export function withLook(today: Today | undefined, look: Said, now: number): Today {
  const day = dayOf(now);
  const looks = today?.day === day ? { ...today.looks } : {};
  looks[look.id] = { app: look.app, from: look.from, to: look.to, over: look.over };
  return { day, looks };
}

/** Today's time on `app` (ms), but for the look `except` (the page's own, which it counts live). */
export function totalOf(today: Today | undefined, app: string, except: string | null, now: number): number {
  if (today?.day !== dayOf(now)) return 0;
  return Object.entries(today.looks)
    .filter(([id, l]) => l.app === app && id !== except)
    .reduce((ms, [, l]) => ms + l.to - l.from, 0);
}

export type { Today };
