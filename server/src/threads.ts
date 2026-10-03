// Threads — an interrupt handler for attention (docs/threads.md).
//
// Threads are `##` sections inside a machine-owned region at the END of the daily note:
//
//   ------
//   # threads
//   ## eval sweep
//   - 14:02 from: paper eval
//   - 14:40 wait: sweep · 15:00
//   - 15:13 plot loss vs seed
//   ------
//
// The day is the only log. Everything else is DERIVED, never indexed: status is the last
// line's mark, current is the most recently stamped live thread, parent is the `from:` line,
// a thread's identity across days is its name (sections group until a `done`). A thread file
// (`threads/<slug>.md`) is an index of `![[day#name]]` embeds, auto-created on second-day
// touch — never a copy. Timed waits are one-shot specs in `specs/waits/` so the existing
// scheduler reaches back; the lens deletes them once the wait is over.
//
// Every op here is deterministic (no LLM) — this sits on the hot path.

import { readFile, writeFile, mkdir, unlink, access } from "node:fs/promises";
import { join } from "node:path";
import { config, todayStr } from "./config.js";
import { recordSelfWrite } from "./self-writes.js";
import { ensureDailyNote, shiftDay } from "./daily-note.js";
import { fuzzyScore } from "@note-agent/shared";
import type { Thread, ThreadsState, ThreadOp } from "@note-agent/shared";
import { capture, missingAsNull } from "./narrow.js";

export const RULE = "------";
const HEADER = "# threads";
/** The region: a long-dash rule, the header, sections, a closing rule. Anchored at the end
 *  of the note (trailing whitespace tolerated) so hand-written `------` above can't match. */
const REGION_RE = /(?:^|\n)------\n# threads\n([\s\S]*?)\n------[ \t]*\n?[ \t]*$/;
const LINE_RE = /^- (\d{2}:\d{2}) (.*)$/;
const DAILY_RE = /^\d{4}-\d{2}-\d{2}\.md$/;
const DUR_RE = /^(\d+)\s*(m|min|h|hr|hours?|minutes?)$/i;

/** How many days back the lens looks for live threads. Anything older is history. */
const LOOKBACK_DAYS = 7;

export interface ThreadLine {
  time: string; // "HH:MM"
  text: string; // everything after the stamp, verbatim
}
export interface Section {
  day: string;
  name: string;
  lines: ThreadLine[];
}

// ---- parsing / rendering (byte-preserving outside the region) ---------------------------

export function findRegion(text: string): { start: number; end: number; body: string } | null {
  const m = REGION_RE.exec(text);
  if (!m) return null;
  const full = m[0];
  const start = m.index + (full.startsWith("\n") ? 1 : 0);
  return { start, end: m.index + full.length, body: m[1] ?? "" };
}

/** The note with its threads region removed — what the settle pipeline should look at. */
export function stripThreadsRegion(text: string): string {
  const r = findRegion(text);
  if (!r) return text;
  return text.slice(0, r.start).replace(/\n+$/, "\n");
}

export function parseSections(body: string, day: string): Section[] {
  const out: Section[] = [];
  let cur: Section | null = null;
  for (const raw of body.split("\n")) {
    if (raw.startsWith("## ")) {
      cur = { day, name: raw.slice(3).trim(), lines: [] };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    const m = LINE_RE.exec(raw);
    if (m) cur.lines.push({ time: capture(m, 1), text: m[2] ?? "" });
    // anything else inside a section (hand-typed, unstamped) is preserved by never
    // rewriting sections we don't touch — see render()
  }
  return out;
}

function renderSection(s: Section): string {
  return [`## ${s.name}`, ...s.lines.map((l) => `- ${l.time} ${l.text}`)].join("\n");
}

function renderRegion(sections: Section[]): string {
  return [RULE, HEADER, ...sections.map(renderSection), RULE].join("\n") + "\n";
}

/** Splice a re-rendered region into the note (or append one). Text above is untouched. */
export function writeRegion(text: string, sections: Section[]): string {
  const region = renderRegion(sections);
  const r = findRegion(text);
  if (r) return text.slice(0, r.start) + region;
  const base = text.replace(/\s+$/, "");
  return (base ? base + "\n\n" : "") + region;
}

// ---- derived state -----------------------------------------------------------------------

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "thread"
  );
}

function markOf(text: string): { kind: "from" | "wait" | "done" | "park" | "resume" | "cue"; rest: string } {
  if (text.startsWith("from: ")) return { kind: "from", rest: text.slice(6) };
  if (text.startsWith("wait: ")) return { kind: "wait", rest: text.slice(6) };
  if (text === "done") return { kind: "done", rest: "" };
  if (text === "park") return { kind: "park", rest: "" };
  if (text === "resumed" || text === "continued" || text === "started") return { kind: "resume", rest: "" };
  return { kind: "cue", rest: text };
}

/** A `wait: what · until` mark (`until` = the local wall-clock time, when stamped). */
function waitOf(rest: string): NonNullable<Thread["wait"]> {
  const [what, until] = rest.split(" · ");
  return { what: (what ?? "").trim(), untilLocal: until?.trim() ?? null, until: null };
}

const normName = (n: string) => n.trim().toLowerCase();

/** Group sections (in day order) into threads: a section joins the open thread of the same
 *  name unless that thread is done, in which case it starts a fresh one. */
export function deriveThreads(sections: Section[]): Thread[] {
  const threads: Thread[] = [];
  const open = new Map<string, Thread>(); // normName -> thread not yet done
  for (const s of sections) {
    const key = normName(s.name);
    let t = open.get(key);
    if (!t) {
      t = {
        name: s.name,
        slug: slugify(s.name),
        status: "active",
        parent: null,
        startedDay: s.day,
        days: [],
        lastAt: "",
        lastLine: "",
        cue: "",
        wait: null,
      };
      threads.push(t);
      open.set(key, t);
    }
    if (!t.days.includes(s.day)) t.days.push(s.day);
    for (const l of s.lines) {
      const m = markOf(l.text);
      t.lastAt = `${s.day} ${l.time}`;
      t.lastLine = l.text;
      switch (m.kind) {
        case "from":
          if (t.parent === null || t.parent === "") t.parent = m.rest.trim();
          t.status = "active";
          break;
        case "wait":
          t.wait = waitOf(m.rest);
          t.status = "waiting";
          break;
        case "done":
          t.status = "done";
          break;
        case "park":
          t.status = "parked";
          break;
        case "cue":
          t.cue = m.rest;
        // falls through: a cue, like a resume mark, makes the thread active again
        case "resume":
          t.status = "active";
          t.wait = null;
      }
    }
    if (t.status === "done") open.delete(key);
  }
  return threads;
}

/** Current = the most recently stamped thread that is active or waiting. Stamps are
 *  minute-granular, so ties are real (new then cue in the same minute): `prefer` — the thread
 *  the last op targeted — wins a tie; failing that, the later section in the file. */
export function currentOf(threads: Thread[], prefer: string | null = null): Thread | null {
  let best: Thread | null = null;
  for (const t of threads) {
    if (t.status !== "active" && t.status !== "waiting") continue;
    if (!best || t.lastAt > best.lastAt) best = t;
    else if (t.lastAt === best.lastAt && prefer !== null && normName(t.name) === normName(prefer)) best = t;
    else if (t.lastAt === best.lastAt && prefer === null) best = t; // later in file
  }
  return best;
}

export function parseDuration(tok: string): number | null {
  const m = DUR_RE.exec(tok);
  if (!m) return null;
  const n = Number(m[1]);
  return /^h/i.test(capture(m, 2)) ? n * 60 : n;
}

/** `~sweep 20m then plot loss` → { what: "sweep", minutes: 20, cue: "then plot loss" } */
export function parseWait(text: string): { what: string; minutes: number | null; cue: string } {
  const toks = text.trim().split(/\s+/).filter(Boolean);
  const i = toks.findIndex((t) => parseDuration(t) !== null);
  const tok = toks[i];
  if (tok === undefined) return { what: toks.join(" "), minutes: null, cue: "" };
  return { what: toks.slice(0, i).join(" "), minutes: parseDuration(tok), cue: toks.slice(i + 1).join(" ") };
}

// ---- the lens ------------------------------------------------------------------------------

export interface LensOptions {
  vaultDir?: string;
  timeZone?: string;
  now?: () => Date;
}

export class ThreadsLens {
  private readonly vaultDir: string;
  private readonly tz: string;
  private readonly now: () => Date;
  private chain: Promise<unknown> = Promise.resolve();
  /** Tiebreak for same-minute stamps: the thread the last op landed on. Ephemeral (a restart
   *  falls back to file order, which only matters within one minute). */
  private prefer: string | null = null;

  constructor(opts: LensOptions = {}) {
    this.vaultDir = opts.vaultDir ?? config.vaultDir;
    this.tz = opts.timeZone ?? config.timezone;
    this.now = opts.now ?? (() => new Date());
  }

  // -- time helpers
  private today(): string {
    return todayStr(this.now());
  }
  private hhmm(d = this.now()): string {
    return new Intl.DateTimeFormat("en-GB", { timeZone: this.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  }

  // -- IO
  private dayPath(day: string): string {
    return join(this.vaultDir, `${day}.md`);
  }
  private async readDay(day: string): Promise<string | null> {
    return readFile(this.dayPath(day), "utf8").catch(missingAsNull);
  }
  private async write(rel: string, content: string): Promise<void> {
    recordSelfWrite(rel, content);
    await mkdir(join(this.vaultDir, rel, ".."), { recursive: true });
    await writeFile(join(this.vaultDir, rel), content, "utf8");
  }

  /** All sections from the lookback window, oldest day first. */
  private async loadSections(): Promise<Section[]> {
    const today = this.today();
    const out: Section[] = [];
    for (let i = LOOKBACK_DAYS; i >= 0; i--) {
      const day = shiftDay(today, -i);
      const text = await this.readDay(day);
      if (!text) continue;
      const r = findRegion(text);
      if (r) out.push(...parseSections(r.body, day));
    }
    return out;
  }

  private async waitUntil(slug: string): Promise<string | null> {
    const text = await readFile(join(this.vaultDir, "specs", "waits", `${slug}.md`), "utf8").catch(() => null);
    const m = text && /^wake:\s*(\S+)/m.exec(text);
    return m ? capture(m, 1) : null;
  }

  async state(): Promise<ThreadsState> {
    const sections = await this.loadSections();
    const threads = deriveThreads(sections);
    for (const t of threads) {
      if (t.wait) t.wait.until = await this.waitUntil(t.slug);
    }
    const cur = currentOf(threads, this.prefer);
    // Newest first; done threads are hidden from the surface (they live in the notes).
    const live = threads.filter((t) => t.status !== "done").sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1));
    return { threads: live, current: cur?.name ?? null, day: this.today() };
  }

  /** Serialize ops: two hot-path writes must never interleave on the same note. */
  op(op: ThreadOp, text = ""): Promise<ThreadsState> {
    const run = this.chain.then(() => this.apply(op, text), () => this.apply(op, text));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async apply(op: ThreadOp, raw: string): Promise<ThreadsState> {
    const text = raw.trim();
    const today = this.today();
    await ensureDailyNote({ vaultDir: this.vaultDir, date: today, now: this.now() });
    const sections = await this.loadSections();
    const threads = deriveThreads(sections);
    const cur = currentOf(threads, this.prefer);
    const time = this.hhmm();
    let landed: Thread | null = cur; // where this op leaves me

    // Append stamped lines to a thread's TODAY section (creating it with `continued` on a new day).
    const append = (t: Thread, lines: string[]) => {
      let s = sections.find((x) => x.day === today && normName(x.name) === normName(t.name) && t.days.includes(today));
      if (!s) {
        s = { day: today, name: t.name, lines: [{ time, text: "continued" }] };
        sections.push(s);
        t.days.push(today);
      }
      for (const l of lines) s.lines.push({ time, text: l });
    };
    const touched = new Set<string>([today]);

    switch (op) {
      case "get":
        return this.state();

      case "cue": {
        if (!cur) throw new Error("no current thread — start one with +name");
        if (!text) throw new Error("empty cue");
        append(cur, [text]);
        break;
      }

      case "wait": {
        if (!cur) throw new Error("no current thread — start one with +name");
        const w = parseWait(text);
        if (!w.what && !w.minutes) throw new Error("wait on what? (~sweep 20m)");
        let untilLocal: string | null = null;
        if (w.minutes) {
          const until = new Date(this.now().getTime() + w.minutes * 60_000);
          untilLocal = this.hhmm(until);
          await this.armWait(cur, w.what || "…", w.cue || cur.cue, until, today);
        }
        // Cue first, wait mark last: status derives from the LAST line.
        append(cur, [...(w.cue ? [w.cue] : []), `wait: ${w.what || "…"}${untilLocal ? ` · ${untilLocal}` : ""}`]);
        break;
      }

      case "new": {
        if (!text) throw new Error("name?");
        let name = text;
        const live = threads.filter((t) => t.status !== "done");
        let n = 2;
        while (live.some((t) => normName(t.name) === normName(name))) name = `${text} (${n++})`;
        sections.push({ day: today, name, lines: [{ time, text: cur ? `from: ${cur.name}` : "started" }] });
        landed = { name } as Thread;
        break;
      }

      case "go": {
        if (!text) throw new Error("go where? (@name)");
        const target = text === ".." ? this.parentOf(cur, threads) : this.match(text, threads);
        if (!target) throw new Error(`no thread matches "${text}"`);
        landed = target;
        if (target === cur) break;
        append(target, ["resumed"]);
        break;
      }

      case "done":
      case "park": {
        if (!cur) throw new Error("no current thread");
        append(cur, [op]);
        const parent = this.parentOf(cur, threads);
        if (parent && parent.status !== "done") append(parent, ["resumed"]);
        landed = parent && parent.status !== "done" ? parent : null;
        await this.disarmWait(cur);
        break;
      }
    }

    // Write every day whose sections changed (only today can change, but keep it general).
    for (const day of touched) {
      const text = (await this.readDay(day)) ?? "";
      const daySections = sections.filter((s) => s.day === day);
      await this.write(`${day}.md`, writeRegion(text, daySections));
    }
    this.prefer = landed?.name ?? null;
    const next = await this.state();
    // Wait specs live exactly as long as their thread is waiting: a cue/go/done after a wait
    // drops the one-shot spec. Decided from the POST-op state so a no-op never disarms.
    for (const t of next.threads) {
      if (t.status !== "waiting" && t.wait === null) await this.disarmWait(t);
    }
    await this.promote(next);
    return next;
  }

  private parentOf(t: Thread | null, threads: Thread[]): Thread | null {
    if (!t?.parent) return null;
    const key = normName(t.parent);
    // The open thread of that name (a done parent is history).
    return [...threads].reverse().find((x) => normName(x.name) === key && x.status !== "done") ?? null;
  }

  private match(query: string, threads: Thread[]): Thread | null {
    let best: Thread | null = null;
    let bestScore = 0;
    for (const t of threads) {
      if (t.status === "done") continue;
      const s = fuzzyScore(query, t.name);
      if (s > bestScore || (s === bestScore && best && t.lastAt > best.lastAt)) {
        best = t;
        bestScore = s;
      }
    }
    return bestScore > 0 ? best : null;
  }

  // -- waits as one-shot specs
  private async armWait(t: Thread, what: string, cue: string, until: Date, day: string): Promise<void> {
    const rel = `specs/waits/${t.slug}.md`;
    const body = [
      "---",
      `wake: ${until.toISOString()}`,
      "---",
      `# wait: ${t.name}`,
      "",
      `One-shot wait armed from the threads bar on ${day} at ${this.hhmm()} — thread [[${day}#${t.name}]].`,
      `Waiting on: ${what}.${cue ? ` Resumption cue: ${cue}.` : ""}`,
      "",
      `When this wakes, call the \`notify\` tool with body "${t.name} — ${what} should be done${cue ? ` · ${cue}` : ""}" and suggestions ["go", "10m", "done"]. Edit nothing.`,
      "",
      `If I reply "10m", re-arm this note via \`compute_wake\` (\`offset: "10 minutes"\`) and update \`wake:\` verbatim.`,
      `If I reply "go" or "done", append exactly one line to the \`## ${t.name}\` section inside the \`# threads\` region at the end of today's daily note — \`- HH:MM resumed\` or \`- HH:MM done\` with HH:MM from the shell in ${this.tz} — and change nothing else.`,
      "",
    ].join("\n");
    await this.write(rel, body);
  }

  private async disarmWait(t: Thread): Promise<void> {
    const abs = join(this.vaultDir, "specs", "waits", `${t.slug}.md`);
    await unlink(abs).catch(() => undefined);
  }

  // -- promotion: an embed index for any thread that has lived more than one day
  private async promote(state: ThreadsState): Promise<void> {
    for (const t of state.threads) {
      if (t.days.length < 2) continue;
      const rel = `threads/${t.slug}.md`;
      const abs = join(this.vaultDir, rel);
      const existing = await readFile(abs, "utf8").catch(() => null);
      const embeds = t.days.map((d) => `![[${d}#${t.name}]]`);
      const region = [RULE, ...embeds, RULE].join("\n") + "\n";
      let next: string;
      if (existing === null) {
        next = `${t.parent ? `from: ${t.parent} · ` : ""}started ${t.startedDay}\n\n${region}`;
      } else {
        const m = /(?:^|\n)------\n([\s\S]*?)\n------[ \t]*\n?[ \t]*$/.exec(existing);
        next = m ? existing.slice(0, m.index + (m[0].startsWith("\n") ? 1 : 0)) + region : existing.replace(/\s+$/, "") + "\n\n" + region;
      }
      if (next !== existing) await this.write(rel, next);
    }
  }
}

export function isDailyRel(rel: string): boolean {
  return DAILY_RE.test(rel);
}

/** True if a change to a daily note touched anything OUTSIDE the threads region. */
export function changedOutsideRegion(before: string, after: string): boolean {
  return stripThreadsRegion(before) !== stripThreadsRegion(after);
}

export async function fileExists(p: string): Promise<boolean> {
  return access(p).then(() => true, () => false);
}
