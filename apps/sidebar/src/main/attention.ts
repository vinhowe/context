// The window history: what's in front (app and window title), every 2s, written only when it
// changes, a file a day. Kept on this Mac only, never synced (it's private, and it's a lot), for 90
// days. The pedals' tasks are told by it: a task's top windows are what was in front while it was
// current (shared/attention.ts). The Mac idle for two minutes is "away".
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { powerMonitor } from "electron";
import { inFront, type InFront, type Seen, type Span } from "$shared/attention";
import { report } from "./diag.js";

const SAMPLE_MS = 2000;
/** The sidebar's own windows, as macOS names the app in front. */
const OURS = "Electron";
const IDLE_S = 120;
const KEEP_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;

const pad = (n: number): string => String(n).padStart(2, "0");
/** The local day of a moment: the file it's kept in. */
const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function isSeen(v: unknown): v is Seen {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return typeof s.at === "number" && typeof s.app === "string" && typeof s.title === "string";
}

export class WindowHistory {
  private last = "";
  /** The pedal box is open: these moments don't count, and nothing is sampled. */
  private held = false;

  constructor(
    private readonly dir: string,
    private readonly front: () => Promise<{ app: string; title: string } | null>,
    /** Something else came to the front (another window, or a new title): not away, not ours. */
    private readonly changed: () => void = () => undefined,
  ) {
    mkdirSync(dir, { recursive: true });
    this.prune();
  }

  start(): void {
    setInterval(() => {
      this.sample();
    }, SAMPLE_MS);
    setInterval(() => {
      this.prune();
    }, DAY_MS);
  }

  /** The pedal box opened (or closed): from now, time doesn't count (or does again). */
  hold(on: boolean): void {
    if (on === this.held) return;
    this.held = on;
    this.last = "";
    if (on) this.write({ app: "", title: "" });
    else this.sample();
  }

  /** A look at what's in front is on its way (asked off the main thread, native/front.m). */
  private asking = false;

  private sample(): void {
    if (this.held || this.asking) return;
    if (powerMonitor.getSystemIdleTime() >= IDLE_S) {
      this.write({ app: "", title: "" });
      return;
    }
    this.asking = true;
    void this.front().then((f) => {
      this.asking = false;
      // (Held meanwhile: the box opened, and that moment doesn't count.)
      if (f && !this.held) this.write(f);
    });
  }

  /** What's in front now, if it's changed. */
  private write(f: { app: string; title: string }): void {
    const key = `${f.app}\t${f.title}`;
    if (key === this.last) return;
    this.last = key;
    const at = Date.now();
    if (f.app && f.app !== OURS) this.changed();
    try {
      appendFileSync(join(this.dir, `${dayOf(at)}.jsonl`), JSON.stringify({ at, ...f }) + "\n");
    } catch (e) {
      report({
        source: "main",
        level: "warn",
        message: `window history: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  /** The samples on the days `spans` touch, oldest first. */
  private seenOver(spans: readonly Span[]): Seen[] {
    const days = new Set<string>();
    for (const s of spans) for (let t = s.from; t <= s.to + DAY_MS; t += DAY_MS) days.add(dayOf(Math.min(t, s.to)));
    const out: Seen[] = [];
    for (const day of [...days].sort()) {
      const file = join(this.dir, `${day}.jsonl`);
      if (!existsSync(file)) continue;
      for (const line of readFileSync(file, "utf8").split("\n")) {
        try {
          const v: unknown = line ? JSON.parse(line) : null;
          if (isSeen(v)) out.push(v);
        } catch {
          /* a torn line */
        }
      }
    }
    return out;
  }

  /** For each task (its stretches as the current one), the windows in front then and how long it
   *  counted. */
  tops(tasks: readonly (readonly Span[])[]): InFront[] {
    const seen = tasks.flat().length ? this.seenOver(tasks.flat()) : [];
    return tasks.map((spans) => inFront(seen, spans, Date.now()));
  }

  private prune(): void {
    const before = dayOf(Date.now() - KEEP_DAYS * DAY_MS);
    for (const f of readdirSync(this.dir))
      if (f.endsWith(".jsonl") && f.slice(0, 10) < before) rmSync(join(this.dir, f), { force: true });
  }
}
