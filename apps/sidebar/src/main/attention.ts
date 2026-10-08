// The window history: what's in front (app and window title), every 2s, written only when it
// changes, a file a day. Kept on this Mac only, never synced (it's private, and it's a lot), for 90
// days. The pedals' tasks are told by it: a task's top windows are what was in front while it was
// current (shared/attention.ts). The Mac idle for two minutes is "away".
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { powerMonitor } from "electron";
import { topWindows, type Seen, type Span, type TopWindow } from "$shared/attention";
import { report } from "./diag.js";

const SAMPLE_MS = 2000;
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

  constructor(
    private readonly dir: string,
    private readonly front: () => { app: string; title: string } | null,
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

  private sample(): void {
    const away = powerMonitor.getSystemIdleTime() >= IDLE_S;
    const f = away ? { app: "", title: "" } : this.front();
    if (!f) return;
    const key = `${f.app}\t${f.title}`;
    if (key === this.last) return;
    this.last = key;
    const at = Date.now();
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

  /** For each task (its stretches as the current one), the windows in front then, longest first. */
  tops(tasks: readonly (readonly Span[])[]): TopWindow[][] {
    const all = tasks.flat();
    if (!all.length) return tasks.map(() => []);
    const seen = this.seenOver(all);
    return tasks.map((spans) => topWindows(seen, spans, Date.now()));
  }

  private prune(): void {
    const before = dayOf(Date.now() - KEEP_DAYS * DAY_MS);
    for (const f of readdirSync(this.dir))
      if (f.endsWith(".jsonl") && f.slice(0, 10) < before) rmSync(join(this.dir, f), { force: true });
  }
}
