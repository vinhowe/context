import { dateWords } from "$shared/format";

const pad = (n: number) => String(n).padStart(2, "0");

export function clock(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The local day a time falls on, kept by time (a long log asks for thousands on every change). */
const days = new Map<string, string>();
export function dayKey(iso: string): string {
  let day = days.get(iso);
  if (day === undefined) {
    const d = new Date(iso);
    if (days.size > 50_000) days.clear();
    days.set(iso, (day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`));
  }
  return day;
}

export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(now) - start(d)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  const opts: Intl.DateTimeFormatOptions =
    days < 7 ? { weekday: "long" } : { weekday: "short", month: "short", day: "numeric" };
  if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  return dateWords(d, undefined, opts);
}

/** When something happened, with the day unless it's today: 14:05, Yesterday 14:05,
 *  Thursday 14:05, Sat, Sep 12 14:05. */
export function stamp(iso: string, now = new Date()): string {
  const day = dayLabel(iso, now);
  return day === "Today" ? clock(iso) : `${day} ${clock(iso)}`;
}

/** A length of time: 40s, 38m, 1h 20m, 3h. */
export function duration(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return `${Math.max(0, Math.round(ms / 1000))}s`;
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** Compact "how long ago": now, 5m, 3h, 2d, 6w. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 14) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / (86400 * 7))}w`;
}
