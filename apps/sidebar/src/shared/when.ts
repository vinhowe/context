// What you type after c and > (or :commit and :defer), and how days read back. Days are local
// dates ("2026-10-03", plan.ts); limits are minutes; times of day are "HH:MM".
import { dateWords } from "./format";
import { addDays, dayStart } from "./plan";

export interface CommitArgs {
  limit?: number;
  at?: string;
  /** The part of the day it's for: morning, afternoon, evening (arrange.ts says where they start). */
  part?: string;
  /** What done means that day, in words (aim.ts makes it an entry). */
  aim?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 60m, 1h, 1h30m (minutes, more than none). */
export function parseLimit(tok: string): number | undefined {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?$/.exec(tok);
  if (!m || (!m[1] && !m[2])) return undefined;
  const minutes = Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
  return minutes > 0 ? minutes : undefined;
}

const clockOf = (h: number, min: number) => (h < 24 && min < 60 ? `${pad(h)}:${pad(min)}` : undefined);

/** 15:00, 9:30, 3pm, 3:30pm → "HH:MM". */
function parseClock(tok: string): string | undefined {
  const h24 = /^(\d{1,2}):(\d{2})$/.exec(tok);
  if (h24) return clockOf(Number(h24[1]), Number(h24[2]));
  const h12 = /^(\d{1,2})(?::(\d{2}))?(am|pm)$/.exec(tok);
  const h = Number(h12?.[1]);
  if (!h12 || h < 1 || h > 12) return undefined;
  return clockOf((h % 12) + (h12[3] === "pm" ? 12 : 0), Number(h12[2] ?? 0));
}

/** A limit or a time that didn't read as one (25:00, 0m, 13pm): said so, not taken as words. */
const looksLikeDetail = (tok: string) => /^\d+(?:[hm]|:|am|pm)/.test(tok);

const PARTS = ["morning", "afternoon", "evening"];

/** A limit, a time, or a part of the day. */
const isDetail = (tok: string) => parseLimit(tok) !== undefined || !!parseClock(tok) || PARTS.includes(tok);

/** One token of c's line taken as a detail, if it is one: a part of the day only with nothing but
 *  details after it ("c 1h afternoon"), so an aim can start with one ("c morning pages"). */
function readDetail(out: CommitArgs, tok: string, rest: string[]): boolean | { error: string } {
  const limit = parseLimit(tok);
  const at = limit === undefined ? parseClock(tok) : undefined;
  if (limit !== undefined) out.limit = limit;
  else if (at) out.at = at;
  else if (PARTS.includes(tok) && rest.every((w) => isDetail(w.toLowerCase()))) out.part = tok;
  else if (looksLikeDetail(tok)) return { error: `“${tok}” isn't a limit (60m, 1h30m) or a time (15:00, 3pm)` };
  else return false;
  return true;
}

/** c's line: an optional limit, time of day and part of the day, in any order, then the aim in
 *  words. */
export function parseCommit(arg: string): CommitArgs | { error: string } {
  const out: CommitArgs = {};
  const words = arg.split(/\s+/).filter(Boolean);
  let i = 0;
  for (; i < words.length; i++) {
    const read = readDetail(out, (words[i] ?? "").toLowerCase(), words.slice(i + 1));
    if (typeof read === "object") return read;
    if (!read) break;
  }
  const aim = words.slice(i).join(" ");
  return aim ? { ...out, aim } : out;
}

/** The line c starts from: what's committed now, so editing it edits them. */
export function commitLine({ limit, at, part, aim }: CommitArgs): string {
  const h = Math.floor((limit ?? 0) / 60);
  const m = (limit ?? 0) % 60;
  const l = limit ? `${h ? `${String(h)}h` : ""}${m ? `${String(m)}m` : ""}` : "";
  return [l, at ?? "", part ?? "", aim ?? ""].filter(Boolean).join(" ");
}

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
