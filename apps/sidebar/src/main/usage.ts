// This device's usage counts ($shared/usage), one JSONL file a month in a usage/ folder: beside
// the diagnostics log, or in SIDEBAR_DATA when testing, so test runs never mix in. Kept twelve
// months. Written once a minute and on quitting: what main counted itself (global shortcuts, ⇧Esc,
// cancelled captures, the away rule, fullscreen) and what the window sent, each count checked
// again on the way in. Each start writes a line saying so, with a hash of this build's features,
// and the features themselves once a month per build, so the report knows what existed when.
// Nothing here may take the app down: a write that fails is dropped.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { FEATURES, type Feature } from "$shared/features";
import { minuteOf, Tally, type Catalog, type Count, type Line, type Start } from "$shared/usage";

const KEEP_MONTHS = 12;
const MONTH_FILE = /^(\d{4}-\d\d)\.jsonl$/;

/** What main counts itself, until the next write. */
const own = new Tally();

export function usedMain(f: Feature, via?: string): void {
  try {
    own.add({ f, ...(via ? { via } : {}) }, Date.now());
  } catch {
    /* counting must never get in the way */
  }
}

/** "2026-10" for a moment, `back` months earlier. */
function monthOf(t: number, back = 0): string {
  const d = new Date(t);
  d.setUTCMonth(d.getUTCMonth() - back, 1);
  return d.toISOString().slice(0, 7);
}

/** The hash a build's features go by. */
export const catalogOf = (features: readonly string[]): string =>
  createHash("sha256").update(features.join("\n")).digest("hex").slice(0, 12);

export class UsageLog {
  /** Counts from the window, until the next write. */
  private readonly window = new Tally();

  constructor(
    readonly dir: string,
    private readonly device: string,
  ) {}

  private file(month: string): string {
    return join(this.dir, `${month}.jsonl`);
  }

  private append(month: string, lines: (Line | Start | Catalog)[]): void {
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(this.file(month), lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
  }

  /** At startup: drop months past keeping, then say this build started, and what it has. */
  start(now = Date.now()): void {
    try {
      mkdirSync(this.dir, { recursive: true });
      this.prune(now);
      const month = monthOf(now);
      const catalog = catalogOf(FEATURES);
      const file = this.file(month);
      const known = existsSync(file) && readFileSync(file, "utf8").includes(`{"catalog":"${catalog}"`);
      const start: Start = { m: minuteOf(now), d: this.device, start: catalog };
      this.append(month, known ? [start] : [{ catalog, features: [...FEATURES] }, start]);
    } catch {
      /* usage is not worth failing over */
    }
  }

  private prune(now: number): void {
    const oldest = monthOf(now, KEEP_MONTHS - 1);
    for (const name of readdirSync(this.dir)) {
      const month = MONTH_FILE.exec(name)?.[1];
      if (month && month < oldest) rmSync(join(this.dir, name), { force: true });
    }
  }

  /** Counts the window sent (unknown until checked). */
  take(counts: unknown): void {
    this.window.take(counts);
  }

  /** Write everything counted so far, each count in its own month's file. */
  flush(): void {
    try {
      const counts: Count[] = [...this.window.drain(), ...own.drain()];
      const byMonth = new Map<string, Line[]>();
      for (const c of counts) {
        const month = c.m.slice(0, 7);
        byMonth.set(month, [...(byMonth.get(month) ?? []), { ...c, d: this.device }]);
      }
      for (const [month, lines] of byMonth) this.append(month, lines);
    } catch {
      /* dropped: usage is not worth failing over */
    }
  }
}
