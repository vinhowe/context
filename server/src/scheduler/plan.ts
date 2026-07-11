// Pure scheduler core. Given the vault's `wake:` notes, an injected clock, and a
// ledger view, decide which notes to fire, skip, or flag — with each guardrail's
// verdict. No IO, no side effects: the returned FirePlan is the assertable output.
// The thin executor (index.ts) does the actual scanning and firing.

/** A note carrying a `wake:` frontmatter value (raw string, unparsed). */
export interface WakeNote {
  path: string; // vault-relative
  wakeRaw: string;
}

/** A note the ledger says fired recently (for the dead-man scan). */
export interface FiredNote {
  path: string;
  lastFiredAt: Date;
}

/** Read-only view over the run ledger. Faked in tests; backed by the run store in prod. */
export interface LedgerView {
  lastFiredAt(path: string): Date | null;
  runsInWindow(path: string, windowMs: number): number;
  globalRunsInWindow(windowMs: number): number;
}

export interface SchedulerConfig {
  doubleFireWindowMs: number; // a note that fired this recently is skipped (sync double-fire guard)
  maxPerNotePerHour: number; // per-note rate limit
  maxGlobalPerHour: number; // global rate limit (cascade-loop backstop)
  deadManWindowMs: number; // only flag recently-fired notes as dead within this window
  suspiciousFutureMs: number; // a wake farther out than this is flagged, not fired
  floorTime: Date; // a wake before this is flagged (likely a compile error)
}

export const DEFAULT_CONFIG: SchedulerConfig = {
  // Short: catches rapid sync double-fires without blocking legitimate short re-fires
  // (e.g. a 10-min snooze). Longer sync races are handled by arm-before-act.
  doubleFireWindowMs: 2 * 60 * 1000, // 2m
  maxPerNotePerHour: 4,
  maxGlobalPerHour: 30,
  deadManWindowMs: 14 * 24 * 60 * 60 * 1000, // 14d
  suspiciousFutureMs: 365 * 24 * 60 * 60 * 1000, // 1y
  floorTime: new Date("2020-01-01T00:00:00Z"),
};

export type SkipReason =
  | "not-due"
  | "conflict-copy"
  | "double-fire"
  | "rate-limited-note"
  | "rate-limited-global";
export type FlagReason = "invalid-wake" | "suspicious-wake" | "dead-man";

export interface FireDecision {
  path: string;
  wakeRaw: string;
  at: string; // ISO of the (parsed) wake time; fire order is by this ascending
}
export interface SkipDecision {
  path: string;
  reason: SkipReason;
  wakeRaw?: string;
}
export interface FlagDecision {
  path: string;
  reason: FlagReason;
  wakeRaw?: string;
  detail?: string;
}

export interface FirePlan {
  fire: FireDecision[];
  skip: SkipDecision[];
  flag: FlagDecision[];
}

export interface PlanInput {
  notes: WakeNote[];
  firedNotes: FiredNote[]; // recently-fired notes from the ledger (for dead-man)
  now: Date;
  ledger: LedgerView;
  config?: Partial<SchedulerConfig>;
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** Parse a `wake:` value strictly as ISO-ish. Returns null for anything non-date. */
export function parseWake(raw: string): Date | null {
  const s = raw.trim();
  if (!ISO_RE.test(s)) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export type WakeClass =
  | { kind: "invalid" }
  | { kind: "suspicious"; time: Date; why: string }
  | { kind: "future"; time: Date }
  | { kind: "due"; time: Date };

export function classifyWake(raw: string, now: Date, cfg: SchedulerConfig): WakeClass {
  const time = parseWake(raw);
  if (!time) return { kind: "invalid" };
  if (time < cfg.floorTime) return { kind: "suspicious", time, why: "before floor" };
  if (time.getTime() - now.getTime() > cfg.suspiciousFutureMs) {
    return { kind: "suspicious", time, why: "too far in the future" };
  }
  if (time.getTime() <= now.getTime()) return { kind: "due", time };
  return { kind: "future", time };
}

/** Obsidian/Dropbox/iCloud sync conflict artifacts — never fire these. */
export function isConflictCopy(path: string): boolean {
  const base = path.split("/").pop() ?? path;
  return /conflict/i.test(base);
}

/** A note deliberately retired lives under a retired/ folder. */
export function isRetired(path: string): boolean {
  return /(^|\/)retired\//.test(path);
}

const HOUR_MS = 60 * 60 * 1000;

/** Decide, deterministically, what this tick should do. */
export function planTick(input: PlanInput): FirePlan {
  const cfg = { ...DEFAULT_CONFIG, ...input.config };
  const { notes, firedNotes, now, ledger } = input;
  const fire: FireDecision[] = [];
  const skip: SkipDecision[] = [];
  const flag: FlagDecision[] = [];

  for (const note of notes) {
    if (isConflictCopy(note.path)) {
      skip.push({ path: note.path, reason: "conflict-copy", wakeRaw: note.wakeRaw });
      continue;
    }
    const c = classifyWake(note.wakeRaw, now, cfg);
    if (c.kind === "invalid") {
      flag.push({ path: note.path, reason: "invalid-wake", wakeRaw: note.wakeRaw });
      continue;
    }
    if (c.kind === "suspicious") {
      flag.push({ path: note.path, reason: "suspicious-wake", wakeRaw: note.wakeRaw, detail: c.why });
      continue;
    }
    if (c.kind === "future") {
      skip.push({ path: note.path, reason: "not-due", wakeRaw: note.wakeRaw });
      continue;
    }
    // due — apply the fire guardrails in order
    const last = ledger.lastFiredAt(note.path);
    if (last && now.getTime() - last.getTime() < cfg.doubleFireWindowMs) {
      skip.push({ path: note.path, reason: "double-fire", wakeRaw: note.wakeRaw });
      continue;
    }
    if (ledger.runsInWindow(note.path, HOUR_MS) >= cfg.maxPerNotePerHour) {
      skip.push({ path: note.path, reason: "rate-limited-note", wakeRaw: note.wakeRaw });
      continue;
    }
    if (ledger.globalRunsInWindow(HOUR_MS) >= cfg.maxGlobalPerHour) {
      skip.push({ path: note.path, reason: "rate-limited-global", wakeRaw: note.wakeRaw });
      continue;
    }
    fire.push({ path: note.path, wakeRaw: note.wakeRaw, at: c.time.toISOString() });
  }

  // Fire earliest-due first (the executor runs them one at a time under the mutex).
  fire.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  // Dead-man: a note that fired recently but now carries no wake and wasn't retired
  // has silently stopped scheduling itself. Flag it (never auto-fix).
  const hasWake = new Set(notes.map((n) => n.path));
  for (const f of firedNotes) {
    if (hasWake.has(f.path)) continue;
    if (isRetired(f.path)) continue;
    if (now.getTime() - f.lastFiredAt.getTime() > cfg.deadManWindowMs) continue;
    flag.push({ path: f.path, reason: "dead-man" });
  }

  return { fire, skip, flag };
}
