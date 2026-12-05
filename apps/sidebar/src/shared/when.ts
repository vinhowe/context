// What you type after > and P (or :defer and :pin), and how days read back. Days are local
// dates ("2026-10-03", plan.ts).
import { dateWords } from "./format";
import { addDays, dayStart } from "./plan";

const pad = (n: number) => String(n).padStart(2, "0");

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const weekday = (tok: string) => (tok.length >= 3 ? WEEKDAYS.findIndex((d) => d.startsWith(tok.slice(0, 3))) : -1);
const month = (tok: string) => (tok.length >= 3 ? MONTHS.findIndex((d) => d.startsWith(tok.slice(0, 3))) : -1);
const weekdayOf = (day: string) => dayStart(day).getDay();
const isDate = (y: number, m: number, d: number) => new Date(y, m, d).getDate() === d && d > 0;

/** A month and day on or after `today` (this year, else next). */
function nextDate(m: number, d: number, today: string): string | undefined {
  const year = Number(today.slice(0, 4));
  if (!isDate(year, m, d) && !isDate(year + 1, m, d)) return undefined;
  const day = (y: number) => `${String(y)}-${pad(m + 1)}-${pad(d)}`;
  return isDate(year, m, d) && day(year) >= today ? day(year) : day(year + 1);
}

type DayWord = (tok: string, today: string) => string | undefined;

/** One word for a day: today, tomorrow, fri (the next one), 3d, 2w, 2026-10-20, 10/20. */
const DAY_WORDS: DayWord[] = [
  (tok, today) => (tok === "today" ? today : undefined),
  (tok, today) => (["tomorrow", "tom", "tmr", "tmrw"].includes(tok) ? addDays(today, 1) : undefined),
  (tok, today) => {
    const wd = /^[a-z]{3,9}$/.test(tok) ? weekday(tok) : -1;
    return wd < 0 ? undefined : addDays(today, ((wd - weekdayOf(today) + 6) % 7) + 1);
  },
  (tok, today) => {
    const rel = /^(\d+)([dw])$/.exec(tok);
    return rel ? addDays(today, Number(rel[1]) * (rel[2] === "w" ? 7 : 1)) : undefined;
  },
  (tok) => {
    const [y = 0, m = 0, d = 0] = /^\d{4}-\d{2}-\d{2}$/.test(tok) ? tok.split("-").map(Number) : [];
    return y && isDate(y, m - 1, d) ? tok : undefined;
  },
  (tok, today) => {
    const md = /^(\d{1,2})\/(\d{1,2})$/.exec(tok);
    return md ? nextDate(Number(md[1]) - 1, Number(md[2]), today) : undefined;
  },
];

function oneWordDay(tok: string, today: string): string | undefined {
  for (const read of DAY_WORDS) {
    const day = read(tok, today);
    if (day) return day;
  }
  return undefined;
}

/** A day at the start of what was typed, and how many words it took (oct 20 and 20 oct take
 *  two). */
export function parseDay(words: string[], today: string): { day: string; used: number } | undefined {
  const [a = "", b = ""] = words.map((w) => w.toLowerCase());
  const one = oneWordDay(a, today);
  if (one) return { day: one, used: 1 };
  const num = (s: string) => (/^\d{1,2}(st|nd|rd|th)?$/.test(s) ? parseInt(s, 10) : NaN);
  const [m, d] = month(a) >= 0 && /^[a-z]+$/.test(a) ? [month(a), num(b)] : [month(b), num(a)];
  if (m < 0 || Number.isNaN(d)) return undefined;
  const day = nextDate(m, d, today);
  return day ? { day, used: 2 } : undefined;
}

/** >'s line: a day after today, then optionally why ("fri waiting on Sam"). */
export function parseDefer(arg: string, today: string): { opens: string; reason: string } | { error: string } {
  const words = arg.split(/\s+/).filter(Boolean);
  const parsed = parseDay(words, today);
  if (!parsed) return { error: "When? tomorrow, fri, 3d, 2w, oct 20, then an optional reason" };
  if (parsed.day <= today) return { error: "Put it off to a day after today (dd: not today)" };
  return { opens: parsed.day, reason: words.slice(parsed.used).join(" ") };
}

/** A pin's term when none is given. */
const DEFAULT_TERM = "1w";

/** :pin's line: how long (a week if nothing's said), until a day, or always → the day the term
 *  ends (null: always). */
export function parseTerm(arg: string, today: string): { until: string | null } | { error: string } {
  const words = (arg.trim() || DEFAULT_TERM).toLowerCase().split(/\s+/);
  if (words.length === 1 && (words[0] === "always" || words[0] === "forever")) return { until: null };
  const parsed = parseDay(words, today);
  if (parsed?.used !== words.length) return { error: "How long? 1w, 10d, oct 31, or always" };
  if (parsed.day <= today) return { error: "Pin it until a day after today (or always)" };
  return { until: parsed.day };
}

/** The line P starts from: a pin's term as it can be typed back ("oct 11", "always"); for one
 *  that's new or due, the default. */
export function termLine(until: string | null | undefined, today: string): string {
  if (until === null) return "always";
  if (!until || until <= today) return DEFAULT_TERM;
  const d = dayStart(until);
  return `${MONTHS[d.getMonth()] ?? ""} ${String(d.getDate())}`;
}

/** A day in a few letters, relative to today: today, tomorrow, yesterday, Tue (within a week
 *  either way), Oct 20 (with the year if it isn't this one). */
export function dayName(day: string, today: string): string {
  if (day === today) return "today";
  if (day === addDays(today, 1)) return "tomorrow";
  if (day === addDays(today, -1)) return "yesterday";
  const d = dayStart(day);
  if (day > addDays(today, -7) && day < addDays(today, 7)) return dateWords(d, "en-US", { weekday: "short" });
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return dateWords(d, "en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}
