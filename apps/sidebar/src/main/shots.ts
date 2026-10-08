// Screenshots around tasks, kept on this Mac only, for 14 days: one at each pedal press (before
// anything changes, so it's how you left what you were doing), then while a task is under way at
// 15s, 30s, 1m, 2m, 4m and 8m into it and every 10 minutes after: dense around a switch, where it
// matters, and sparse in a long task. Taken and shrunk in other processes (screencapture, sips),
// so main never waits on a 6K screen. A day's shots are in a folder of their own, named by time.
import { execFile } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { report } from "./diag.js";

/** Seconds into a task, for its shots; then every EVERY_S. */
const BACKOFF_S = [15, 30, 60, 120, 240, 480];
const EVERY_S = 600;
const KEEP_DAYS = 14;
const DAY_MS = 24 * 60 * 60_000;
/** Shrunk to this wide. */
const WIDTH = 1600;
const QUALITY = 60;

const pad = (n: number): string => String(n).padStart(2, "0");
const dayOf = (d: Date): string => `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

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

  constructor(private readonly dir: string) {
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
    const full = join(folder, `${String(now.getTime())}-full.jpg`);
    const out = join(folder, `${String(now.getTime())}.jpg`);
    // -x no sound, -C with the pointer, -m the main display, -t jpg.
    const ok =
      (await run("/usr/sbin/screencapture", ["-x", "-C", "-m", "-t", "jpg", full])) &&
      (await run("/usr/bin/sips", ["-Z", String(WIDTH), "-s", "formatOptions", String(QUALITY), full, "--out", out]));
    rmSync(full, { force: true });
    if (!ok) report({ source: "main", level: "warn", message: "screenshot: couldn't take or shrink it" });
    this.taking = false;
  }

  private prune(): void {
    const before = dayOf(new Date(Date.now() - KEEP_DAYS * DAY_MS));
    for (const d of readdirSync(this.dir)) if (d < before) rmSync(join(this.dir, d), { recursive: true, force: true });
  }
}
