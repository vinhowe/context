// Screenshots around tasks, kept on this Mac only, for 14 days: one at each pedal press (before
// anything changes, so it's how you left what you were doing), then while a task is under way
// every second for its first five, then at 7s, 10s, 15s, 30s, 1m, 2m, 4m and 8m and every 10
// minutes after: densest at the switch, where it matters, and sparse in a long task. Each is kept
// shrunk whole and as a crop around the pointer (where you were looking, roughly: the picker
// plays them as a flipbook). Taken, cropped and shrunk in other processes (screencapture, sips),
// so main never waits on a 6K screen. A day's shots are in a folder of their own, named by time.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { Span } from "$shared/attention";
import { report } from "./diag.js";

/** Seconds into a task, for its shots; then every EVERY_S. */
const BACKOFF_S = [1, 2, 3, 4, 5, 7, 10, 15, 30, 60, 120, 240, 480];
const EVERY_S = 600;
const KEEP_DAYS = 14;
const DAY_MS = 24 * 60 * 60_000;
/** Shrunk to this wide. */
const WIDTH = 1600;
const QUALITY = 60;
/** Around the pointer: this much of the screen (points), shrunk to NEAR_WIDTH wide. */
const NEAR = { width: 1100, height: 700 };
const NEAR_WIDTH = 720;

/** Where the pointer is on the main display, and the display's size and scale. */
export interface Pointer {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

/** The crop around the pointer, in the screenshot's pixels, kept inside it: [y, x, height, width]. */
export function nearPointer(p: Pointer): [number, number, number, number] {
  const w = Math.min(NEAR.width, p.width) * p.scale;
  const h = Math.min(NEAR.height, p.height) * p.scale;
  const clamp = (v: number, max: number) => Math.round(Math.max(0, Math.min(v, max)));
  const x = clamp(p.x * p.scale - w / 2, p.width * p.scale - w);
  const y = clamp(p.y * p.scale - h / 2, p.height * p.scale - h);
  return [y, x, Math.round(h), Math.round(w)];
}

const pad = (n: number): string => String(n).padStart(2, "0");
const dayOf = (d: Date): string => `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** A shot this near a stretch's edge is the stretch's (the press shot comes just after it ends). */
const EDGE_MS = 3000;

const dataUrl = (file: string): string => `data:image/jpeg;base64,${readFileSync(file).toString("base64")}`;

const run = (cmd: string, args: string[]): Promise<boolean> =>
  new Promise((resolve) => {
    execFile(cmd, args, (err) => {
      resolve(!err);
    });
  });

export class Screenshots {
  private timer: NodeJS.Timeout | null = null;
  private task: string | null = null;
  private taking = false;

  constructor(
    private readonly dir: string,
    private readonly pointer: () => Pointer,
  ) {
    mkdirSync(dir, { recursive: true });
    this.prune();
    setInterval(() => {
      this.prune();
    }, DAY_MS);
  }

  /** A pedal was pressed: how things are, now. */
  press(): void {
    void this.take();
  }

  /** The current task (null: none under way): a new one starts its own shots. */
  follow(task: string | null): void {
    if (task === this.task) return;
    this.task = task;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (task) this.after(0);
  }

  private after(step: number): void {
    const at = BACKOFF_S[step];
    const secs = at === undefined ? EVERY_S : at - (BACKOFF_S[step - 1] ?? 0);
    this.timer = setTimeout(() => {
      void this.take();
      this.after(step + 1);
    }, secs * 1000);
  }

  private async take(): Promise<void> {
    if (this.taking) return;
    this.taking = true;
    const now = new Date();
    const folder = join(this.dir, dayOf(now));
    mkdirSync(folder, { recursive: true });
    const at = String(now.getTime());
    const full = join(folder, `${at}-full.jpg`);
    const [y, x, h, w] = nearPointer(this.pointer());
    const shrink = (to: number, file: string) => ["-Z", String(to), "-s", "formatOptions", String(QUALITY), file];
    // -x no sound, -C with the pointer, -m the main display, -t jpg.
    const ok =
      (await run("/usr/sbin/screencapture", ["-x", "-C", "-m", "-t", "jpg", full])) &&
      (await run("/usr/bin/sips", [...shrink(WIDTH, full), "--out", join(folder, `${at}.jpg`)])) &&
      (await run("/usr/bin/sips", [
        "-c",
        String(h),
        String(w),
        "--cropOffset",
        String(y),
        String(x),
        full,
        "--out",
        join(folder, `${at}-near.jpg`),
      ])) &&
      (await run("/usr/bin/sips", [...shrink(NEAR_WIDTH, join(folder, `${at}-near.jpg`))]));
    rmSync(full, { force: true });
    if (!ok) report({ source: "main", level: "warn", message: "screenshot: couldn't take or shrink it" });
    this.taking = false;
  }

  /** The shots over `spans` (and their edges: the shot at a press is taken as it ends), oldest
   *  first: the crops around the pointer, at most `most` of them, and the last one whole. */
  around(spans: readonly Span[], most = 24): { near: string[]; last: string | null } {
    const at = (f: string) => Number(f.split(/[-.]/)[0]);
    const inside = (t: number) => spans.some((s) => t >= s.from - EDGE_MS && t <= s.to + EDGE_MS);
    const days = new Set(spans.flatMap((s) => [dayOf(new Date(s.from)), dayOf(new Date(s.to))]));
    const files = [...days].flatMap((d) => {
      const folder = join(this.dir, d);
      return existsSync(folder) ? readdirSync(folder).map((f) => join(folder, f)) : [];
    });
    const shots = files.filter((f) => inside(at(basename(f)))).sort((a, b) => at(basename(a)) - at(basename(b)));
    const near = shots.filter((f) => f.endsWith("-near.jpg"));
    const whole = shots.filter((f) => !f.endsWith("-near.jpg"));
    const step = Math.max(1, near.length / most);
    const picked = near.filter((_, i) => Math.floor(i % step) === 0).slice(0, most);
    const last = whole.at(-1);
    return { near: picked.map(dataUrl), last: last ? dataUrl(last) : null };
  }

  private prune(): void {
    const before = dayOf(new Date(Date.now() - KEEP_DAYS * DAY_MS));
    for (const d of readdirSync(this.dir)) if (d < before) rmSync(join(this.dir, d), { recursive: true, force: true });
  }
}
