// The daily note is a backend-owned artifact: exactly ONE place creates it — here — from the
// human-editable template at `_templates/daily.md`. Everything else (Codex runs, the overlay's
// "open today", the settle pipeline, Obsidian on another device once synced) finds it already
// there. Obsidian's own Daily notes plugin, pointed at the same template file, is the offline
// fallback; the variable set below matches what that plugin understands so one template serves
// both creators.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { config, todayStr } from "./config.js";
import { recordSelfWrite } from "./self-writes.js";
import { errorCode, missingAsNull } from "./narrow.js";

/** Vault-relative path of the template. Missing template → an empty daily note. */
export const DAILY_TEMPLATE_REL = "_templates/daily.md";

const DAILY_RE = /^\d{4}-\d{2}-\d{2}\.md$/;

/** Is this vault-relative path a daily note (`YYYY-MM-DD.md` at the vault root)? */
export function isDailyNoteRel(rel: string): boolean {
  return DAILY_RE.test(rel);
}

function dailyNoteRel(date: string): string {
  return `${date}.md`;
}

// ---- date formatting (moment-style subset, the tokens Obsidian templates use) ----------

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

interface Parts {
  y: number;
  m: number;
  d: number;
  wd: number;
  H: number;
  min: number;
  s: number;
}

/** Calendar parts of a `YYYY-MM-DD` string (no timezone involved — it's a calendar day). */
function partsOfDay(date: string, time?: { H: number; min: number; s: number }): Parts {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return { y, m, d, wd, H: time?.H ?? 0, min: time?.min ?? 0, s: time?.s ?? 0 };
}

/** Wall-clock parts of `now` in the configured timezone. */
function partsOfNow(now: Date, timeZone: string): Parts {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const get = (t: string) => Number(f.formatToParts(now).find((p) => p.type === t)?.value ?? 0);
  const y = get("year"),
    m = get("month"),
    d = get("day");
  return { ...partsOfDay(`${y}-${pad(m)}-${pad(d)}`), H: get("hour"), min: get("minute"), s: get("second") };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Shift a `YYYY-MM-DD` string by whole days (calendar arithmetic, DST-proof). */
export function shiftDay(date: string, days: number): string {
  const { y, m, d } = partsOfDay(date);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

const TOKEN_RE = /\[[^\]]*\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|mm|m|ss|s/g;

/** Format calendar/time parts with a moment-style subset: YYYY YY MMMM MMM MM M DD D dddd ddd
 *  HH H mm m ss s; `[literal]` escapes. Unknown characters pass through. */
function formatParts(p: Parts, fmt: string): string {
  return fmt.replace(TOKEN_RE, (tok) => {
    switch (tok) {
      case "YYYY":
        return String(p.y);
      case "YY":
        return pad(p.y % 100);
      case "MMMM":
        return MONTHS[p.m - 1] ?? "";
      case "MMM":
        return (MONTHS[p.m - 1] ?? "").slice(0, 3);
      case "MM":
        return pad(p.m);
      case "M":
        return String(p.m);
      case "DD":
        return pad(p.d);
      case "D":
        return String(p.d);
      case "dddd":
        return WEEKDAYS[p.wd] ?? "";
      case "ddd":
        return (WEEKDAYS[p.wd] ?? "").slice(0, 3);
      case "HH":
        return pad(p.H);
      case "H":
        return String(p.H);
      case "mm":
        return pad(p.min);
      case "m":
        return String(p.min);
      case "ss":
        return pad(p.s);
      case "s":
        return String(p.s);
      default:
        return tok.slice(1, -1); // [literal]
    }
  });
}

// ---- template rendering -----------------------------------------------------------------

const VAR_RE = /\{\{\s*(date|time|title|yesterday|tomorrow)(?::([^}]*))?\s*\}\}/g;

/**
 * Render the daily template for a given day. Variables (Obsidian-compatible):
 *   {{date}} {{date:FMT}}      the note's day (default YYYY-MM-DD)
 *   {{title}}                   the note's filename stem (= the date)
 *   {{yesterday}} {{tomorrow}}  ±1 calendar day, same formats
 *   {{time}} {{time:FMT}}       wall-clock now in the vault timezone (default HH:mm)
 */
export function renderDailyTemplate(template: string, opts: { date: string; now?: Date; timeZone?: string }): string {
  const tz = opts.timeZone ?? config.timezone;
  const now = partsOfNow(opts.now ?? new Date(), tz);
  return template.replace(VAR_RE, (_m, name: string, fmt?: string) => {
    switch (name) {
      case "date":
        return formatParts(partsOfDay(opts.date), fmt ?? "YYYY-MM-DD");
      case "title":
        return opts.date;
      case "yesterday":
        return formatParts(partsOfDay(shiftDay(opts.date, -1)), fmt ?? "YYYY-MM-DD");
      case "tomorrow":
        return formatParts(partsOfDay(shiftDay(opts.date, 1)), fmt ?? "YYYY-MM-DD");
      case "time":
        return formatParts(now, fmt ?? "HH:mm");
      default:
        return _m;
    }
  });
}

// ---- the one creation path --------------------------------------------------------------

export interface EnsureResult {
  rel: string;
  path: string;
  content: string;
  created: boolean;
}

/**
 * Make sure the daily note for `date` (default: today in the vault timezone) exists, creating
 * it from the template if not. Idempotent and race-safe (`wx`): an existing note — however it
 * got there, including one synced in from another device — is never touched. The write is
 * registered as a self-write so the vault watcher doesn't mistake it for a hand edit.
 */
export async function ensureDailyNote(
  opts: { date?: string; vaultDir?: string; now?: Date } = {},
): Promise<EnsureResult> {
  const vaultDir = opts.vaultDir ?? config.vaultDir;
  const date = opts.date ?? todayStr(opts.now);
  const rel = dailyNoteRel(date);
  const path = join(vaultDir, rel);

  const existing = await readFile(path, "utf8").catch(missingAsNull);
  if (existing !== null) return { rel, path, content: existing, created: false };

  const template = await readFile(join(vaultDir, DAILY_TEMPLATE_REL), "utf8").catch(() => "");
  const content = renderDailyTemplate(template, { date, now: opts.now });
  recordSelfWrite(rel, content);
  try {
    await writeFile(path, content, { encoding: "utf8", flag: "wx" });
    return { rel, path, content, created: true };
  } catch (err) {
    if (errorCode(err) !== "EEXIST") throw err;
    // Lost a race (sync, or a concurrent ensure) — whatever landed is the note.
    const raced = await readFile(path, "utf8");
    return { rel, path, content: raced, created: false };
  }
}
