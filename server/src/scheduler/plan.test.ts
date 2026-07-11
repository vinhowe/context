import { describe, it, expect } from "vitest";
import {
  parseWake,
  classifyWake,
  isConflictCopy,
  isRetired,
  planTick,
  DEFAULT_CONFIG,
  type LedgerView,
  type PlanInput,
} from "./plan.js";

const NOW = new Date("2026-07-11T12:00:00Z");

/** A ledger that knows nothing — nothing has ever fired. */
const emptyLedger: LedgerView = {
  lastFiredAt: () => null,
  runsInWindow: () => 0,
  globalRunsInWindow: () => 0,
};

/** Build a ledger from simple facts for a test. */
function ledger(opts: {
  last?: Record<string, Date>;
  perNote?: Record<string, number>;
  global?: number;
}): LedgerView {
  return {
    lastFiredAt: (p) => opts.last?.[p] ?? null,
    runsInWindow: (p) => opts.perNote?.[p] ?? 0,
    globalRunsInWindow: () => opts.global ?? 0,
  };
}

function plan(partial: Partial<PlanInput>) {
  return planTick({
    notes: [],
    firedNotes: [],
    now: NOW,
    ledger: emptyLedger,
    ...partial,
  });
}

describe("parseWake", () => {
  it("accepts ISO dates and datetimes", () => {
    expect(parseWake("2026-07-11")).toBeInstanceOf(Date);
    expect(parseWake("2026-07-11T09:00")).toBeInstanceOf(Date);
    expect(parseWake("2026-07-11T09:00:00Z")).toBeInstanceOf(Date);
    expect(parseWake("2026-07-11T09:00:00-06:00")).toBeInstanceOf(Date);
    expect(parseWake("  2026-07-11T09:00Z  ")).toBeInstanceOf(Date);
  });
  it("rejects prose and loose junk", () => {
    expect(parseWake("every 2 days")).toBeNull();
    expect(parseWake("2026")).toBeNull(); // loose year — must be full date
    expect(parseWake("next tuesday")).toBeNull();
    expect(parseWake("")).toBeNull();
  });
});

describe("classifyWake", () => {
  const cfg = DEFAULT_CONFIG;
  it("classifies due / future", () => {
    expect(classifyWake("2026-07-11T11:00:00Z", NOW, cfg).kind).toBe("due");
    expect(classifyWake("2026-07-11T13:00:00Z", NOW, cfg).kind).toBe("future");
    expect(classifyWake("2026-07-11T12:00:00Z", NOW, cfg).kind).toBe("due"); // exactly now
  });
  it("flags invalid and suspicious", () => {
    expect(classifyWake("soon", NOW, cfg).kind).toBe("invalid");
    expect(classifyWake("1999-01-01", NOW, cfg).kind).toBe("suspicious"); // before floor
    expect(classifyWake("2030-01-01", NOW, cfg).kind).toBe("suspicious"); // >1y out
  });
  it("respects timezone offsets when deciding due-ness", () => {
    // 09:00-06:00 == 15:00Z, which is after NOW (12:00Z) -> future, not due
    expect(classifyWake("2026-07-11T09:00:00-06:00", NOW, cfg).kind).toBe("future");
    // 06:00-06:00 == 12:00Z == now -> due
    expect(classifyWake("2026-07-11T06:00:00-06:00", NOW, cfg).kind).toBe("due");
  });
});

describe("isConflictCopy / isRetired", () => {
  it("detects conflict artifacts", () => {
    expect(isConflictCopy("notes/habits (conflict 2026-07-10).md")).toBe(true);
    expect(isConflictCopy("habits.conflicted-copy.md")).toBe(true);
    expect(isConflictCopy("specs/habits.md")).toBe(false);
  });
  it("detects retired notes by folder", () => {
    expect(isRetired("specs/retired/old-habit.md")).toBe(true);
    expect(isRetired("retired/x.md")).toBe(true);
    expect(isRetired("specs/habits.md")).toBe(false);
  });
});

describe("planTick — firing", () => {
  it("fires a due note", () => {
    const p = plan({ notes: [{ path: "a.md", wakeRaw: "2026-07-11T11:00:00Z" }] });
    expect(p.fire.map((f) => f.path)).toEqual(["a.md"]);
    expect(p.skip).toHaveLength(0);
  });
  it("skips a future note as not-due", () => {
    const p = plan({ notes: [{ path: "a.md", wakeRaw: "2026-07-12T11:00:00Z" }] });
    expect(p.fire).toHaveLength(0);
    expect(p.skip).toEqual([{ path: "a.md", reason: "not-due", wakeRaw: "2026-07-12T11:00:00Z" }]);
  });
  it("fires due notes earliest-first", () => {
    const p = plan({
      notes: [
        { path: "late.md", wakeRaw: "2026-07-11T11:59:00Z" },
        { path: "early.md", wakeRaw: "2026-07-11T09:00:00Z" },
      ],
    });
    expect(p.fire.map((f) => f.path)).toEqual(["early.md", "late.md"]);
  });
});

describe("planTick — flags", () => {
  it("flags invalid wakes", () => {
    const p = plan({ notes: [{ path: "a.md", wakeRaw: "every 2 days" }] });
    expect(p.flag).toEqual([{ path: "a.md", reason: "invalid-wake", wakeRaw: "every 2 days" }]);
    expect(p.fire).toHaveLength(0);
  });
  it("flags suspicious wakes without firing", () => {
    const p = plan({ notes: [{ path: "a.md", wakeRaw: "2035-01-01" }] });
    expect(p.flag[0]).toMatchObject({ path: "a.md", reason: "suspicious-wake" });
    expect(p.fire).toHaveLength(0);
  });
});

describe("planTick — guardrails on due notes", () => {
  it("skips a note that fired within the double-fire window", () => {
    const p = plan({
      notes: [{ path: "a.md", wakeRaw: "2026-07-11T11:00:00Z" }],
      ledger: ledger({ last: { "a.md": new Date("2026-07-11T11:59:00Z") } }), // 1m ago
    });
    expect(p.fire).toHaveLength(0);
    expect(p.skip[0]).toMatchObject({ path: "a.md", reason: "double-fire" });
  });
  it("fires again once outside the double-fire window (e.g. a 10-min snooze)", () => {
    const p = plan({
      notes: [{ path: "a.md", wakeRaw: "2026-07-11T11:00:00Z" }],
      ledger: ledger({ last: { "a.md": new Date("2026-07-11T11:50:00Z") } }), // 10m ago
    });
    expect(p.fire.map((f) => f.path)).toEqual(["a.md"]);
  });
  it("skips a note over its per-note hourly rate limit", () => {
    const p = plan({
      notes: [{ path: "a.md", wakeRaw: "2026-07-11T11:00:00Z" }],
      ledger: ledger({ perNote: { "a.md": DEFAULT_CONFIG.maxPerNotePerHour } }),
    });
    expect(p.skip[0]).toMatchObject({ path: "a.md", reason: "rate-limited-note" });
  });
  it("skips when the global hourly rate limit is hit", () => {
    const p = plan({
      notes: [{ path: "a.md", wakeRaw: "2026-07-11T11:00:00Z" }],
      ledger: ledger({ global: DEFAULT_CONFIG.maxGlobalPerHour }),
    });
    expect(p.skip[0]).toMatchObject({ path: "a.md", reason: "rate-limited-global" });
  });
  it("skips conflict copies before anything else", () => {
    const p = plan({
      notes: [{ path: "a (conflict 2026-07-10).md", wakeRaw: "2026-07-11T11:00:00Z" }],
    });
    expect(p.fire).toHaveLength(0);
    expect(p.skip[0]).toMatchObject({ reason: "conflict-copy" });
  });
});

describe("planTick — dead-man scan", () => {
  it("flags a note that fired recently but now has no wake", () => {
    const p = plan({
      notes: [], // no current wakes
      firedNotes: [{ path: "specs/weekly-review.md", lastFiredAt: new Date("2026-07-09T12:00:00Z") }],
    });
    expect(p.flag).toEqual([{ path: "specs/weekly-review.md", reason: "dead-man" }]);
  });
  it("does not flag a retired note", () => {
    const p = plan({
      notes: [],
      firedNotes: [{ path: "specs/retired/old.md", lastFiredAt: new Date("2026-07-09T12:00:00Z") }],
    });
    expect(p.flag).toHaveLength(0);
  });
  it("does not flag a note that still carries a wake", () => {
    const p = plan({
      notes: [{ path: "specs/x.md", wakeRaw: "2026-07-20T12:00:00Z" }],
      firedNotes: [{ path: "specs/x.md", lastFiredAt: new Date("2026-07-09T12:00:00Z") }],
    });
    expect(p.flag).toHaveLength(0);
  });
  it("does not flag a stale fire older than the dead-man window", () => {
    const p = plan({
      notes: [],
      firedNotes: [{ path: "specs/x.md", lastFiredAt: new Date("2026-06-01T12:00:00Z") }], // >14d
    });
    expect(p.flag).toHaveLength(0);
  });
});
