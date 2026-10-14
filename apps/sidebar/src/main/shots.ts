// Screenshots around tasks, kept on this Mac only, for 14 days. Two kinds, each on its own clock
// from the moment a task becomes current (and both at each pedal press, before anything
// changes, so they show how you left what you were doing):
//  - near: just the part of the screen around the pointer (where you were looking, roughly),
//    cheap enough to take often: every quarter second for the first two, then easing off to a
//    minute apart. The picker plays them as a flipbook.
//  - whole: the whole main display, shrunk: at 5s, 15s, 30s, 1m, 2m, 4m and 8m in, then every
//    10 minutes.
// Taken and shrunk in other processes (screencapture, sips), so main never waits; a shot that
// would start while the last of its kind is still being taken is skipped. A day's shots are in a
// folder of their own, named by time.
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Span } from "$shared/attention";
import type { NearShot } from "$shared/ipc";
import { report } from "./diag.js";

/** How long until the next near shot, `ms` into a task. */
export function nearGap(ms: number): number {
  if (ms < 2000) return 250;
  if (ms < 5000) return 500;
  if (ms < 10_000) return 1000;
  if (ms < 30_000) return 2500;
  if (ms < 120_000) return 10_000;
  if (ms < 600_000) return 30_000;
  return 60_000;
}
/** Seconds into a task for its whole shots; then every EVERY_S. */
const WHOLE_S = [5, 15, 30, 60, 120, 240, 480];
const EVERY_S = 600;
const KEEP_DAYS = 14;
const DAY_MS = 24 * 60 * 60_000;
const QUALITY = 60;
/** A whole shot is shrunk to this wide; a near one, of NEAR (points) around the pointer, to NEAR_WIDTH. */
const WIDTH = 1600;
const NEAR = { width: 1000, height: 640 };
const NEAR_WIDTH = 640;
/** What screencapture says when a part of the screen can't be shot: the display is off. */
const DARK = /could not create image from rect/i;
/** Input this recent (seconds) after the display went off: it's on again. */
const WAKE_S = 5;
/** A shot this near a stretch's edge is the stretch's (the press shot comes just after it ends). */
const EDGE_MS = 3000;

/** Where the pointer is on the main display, and the display's size (points). */
export interface Pointer {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The part of the screen around the pointer (points), kept on it: [x, y, width, height]. */
export function nearPointer(p: Pointer): [number, number, number, number] {
  const w = Math.min(NEAR.width, p.width);
  const h = Math.min(NEAR.height, p.height);
  const clamp = (v: number, max: number) => Math.round(Math.max(0, Math.min(v, max)));
  return [clamp(p.x - w / 2, p.width - w), clamp(p.y - h / 2, p.height - h), w, h];
}

const pad = (n: number): string => String(n).padStart(2, "0");
const dayOf = (d: Date): string => `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** A shot as a data URL, read without holding main up (a replay reads up to 40 of them). */
const dataUrl = async (file: string): Promise<string> =>
  `data:image/jpeg;base64,${(await readFile(file)).toString("base64")}`;
const listed = async (folder: string): Promise<string[]> =>
  (await readdir(folder).catch(() => [])).map((f) => join(folder, f));
const atOf = (file: string): number => Number(basename(file).split(/[-.]/)[0]);

/** Run a tool: nothing when it worked, else what went wrong (its name, and what it said). */
const run = (cmd: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) => {
    execFile(cmd, args, (err, _out, said) => {
      resolve(err ? `${basename(cmd)}: ${(said.trim() || err.message).slice(0, 200)}` : null);
    });
  });

type Kind = "near" | "whole";

export class Screenshots {
  private timers: NodeJS.Timeout[] = [];
  private task: string | null = null;
  private readonly taking = new Set<Kind>();
  /** The pedal box is open: its moments aren't shot. */
  private held = false;
  /** The display is off (a part of it can't be shot): nothing is, until there's input again. */
  private dark = false;

  constructor(
    private readonly dir: string,
    private readonly pointer: () => Pointer,
    /** Seconds since the last input (keys, pointer). */
    private readonly idle: () => number = () => 0,
  ) {
    mkdirSync(dir, { recursive: true });
    this.prune();
    setInterval(() => {
      this.prune();
    }, DAY_MS);
  }

  /** The pedal box opened (or closed): no shots while it's open. */
  hold(on: boolean): void {
    this.held = on;
  }

  /** A pedal was pressed: how things are, now. */
  press(): void {
    void this.take("near");
    void this.take("whole");
  }

  /** The current task (null: none under way): a new one starts its own shots. */
  follow(task: string | null): void {
    if (task === this.task) return;
    this.task = task;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    if (!task) return;
    const start = Date.now();
    this.near(start, nearGap(0));
    this.whole(0);
  }

  private near(start: number, wait: number): void {
    this.timers[0] = setTimeout(() => {
      void this.take("near");
      this.near(start, nearGap(Date.now() - start));
    }, wait);
  }

  private whole(step: number): void {
    const at = WHOLE_S[step];
    const secs = at === undefined ? EVERY_S : at - (WHOLE_S[step - 1] ?? 0);
    this.timers[1] = setTimeout(() => {
      void this.take("whole");
      this.whole(step + 1);
    }, secs * 1000);
  }

  /** Still dark: no input since the display went off. */
  private stillDark(): boolean {
    if (this.dark && this.idle() < WAKE_S) this.dark = false;
    return this.dark;
  }

  private async take(kind: Kind): Promise<void> {
    if (this.taking.has(kind) || this.held || this.stillDark()) return;
    this.taking.add(kind);
    const now = new Date();
    const folder = join(this.dir, dayOf(now));
    mkdirSync(folder, { recursive: true });
    // A near shot's name says where on the screen it is (points), so it can be replayed there.
    const region = nearPointer(this.pointer());
    const file = join(folder, `${String(now.getTime())}${kind === "near" ? `-near-${region.join("-")}` : ""}.jpg`);
    // -x no sound, -C with the pointer, -R a part of the screen (points) or -m the main display.
    const where = kind === "near" ? ["-R", region.join(",")] : ["-m"];
    const width = String(kind === "near" ? NEAR_WIDTH : WIDTH);
    const failed =
      (await run("/usr/sbin/screencapture", ["-x", "-C", ...where, "-t", "jpg", file])) ??
      (await run("/usr/bin/sips", ["-Z", width, "-s", "formatOptions", String(QUALITY), file]));
    if (failed) {
      rmSync(file, { force: true });
      this.failed(kind, region, failed);
    }
    this.taking.delete(kind);
  }

  /** A shot that didn't come: a part of the screen that can't be shot means the display is off
   *  (said once, and nothing is shot until there's input); anything else is said as it was. */
  private failed(kind: Kind, region: readonly number[], why: string): void {
    if (DARK.test(why)) {
      this.dark = true;
      report({ source: "main", level: "warn", message: "screenshots paused: the display is off, until there's input" });
      return;
    }
    const at = kind === "near" ? ` at ${region.join(",")}` : "";
    report({ source: "main", level: "warn", message: `screenshot (${kind}${at}): ${why}` });
  }

  /** The shots over `spans` (and their edges), oldest first: the near ones (with where they were
   *  on the screen), at most `most` of them spread evenly, and the last whole one. */
  async around(spans: readonly Span[], most = 40): Promise<{ near: NearShot[]; last: string | null }> {
    const inside = (t: number) => spans.some((s) => t >= s.from - EDGE_MS && t <= s.to + EDGE_MS);
    const days = new Set(spans.flatMap((s) => [dayOf(new Date(s.from)), dayOf(new Date(s.to))]));
    const shots = (await Promise.all([...days].map((d) => listed(join(this.dir, d)))))
      .flat()
      .filter((f) => inside(atOf(f)))
      .sort((a, b) => atOf(a) - atOf(b));
    const near = shots.flatMap((f) => {
      const r = /-near-(\d+)-(\d+)-(\d+)-(\d+)\.jpg$/.exec(f);
      return r ? [{ file: f, at: atOf(f), x: Number(r[1]), y: Number(r[2]), w: Number(r[3]), h: Number(r[4]) }] : [];
    });
    const step = Math.max(1, near.length / most);
    const picked = near.filter((_, i) => Math.floor(i % step) === 0).slice(0, most);
    const last = shots.filter((f) => !f.includes("-near")).at(-1);
    return {
      near: await Promise.all(picked.map(async ({ file, ...at }) => ({ src: await dataUrl(file), ...at }))),
      last: last ? await dataUrl(last) : null,
    };
  }

  private prune(): void {
    const before = dayOf(new Date(Date.now() - KEEP_DAYS * DAY_MS));
    for (const d of readdirSync(this.dir)) if (d < before) rmSync(join(this.dir, d), { recursive: true, force: true });
  }
}
