import { describe, it, expect, vi } from "vitest";
import { runTick, type TickDeps } from "./executor.js";
import { RunLedger } from "./ledger.js";
import type { FiredNote, FlagDecision, LedgerView, SchedulerConfig, WakeNote } from "./plan.js";

const NOW = new Date("2026-07-11T12:00:00Z");
const emptyLedger: LedgerView = {
  lastFiredAt: () => null,
  runsInWindow: () => 0,
  globalRunsInWindow: () => 0,
};

function deps(over: {
  notes: WakeNote[];
  firedNotes?: FiredNote[];
  view?: LedgerView;
  disarm?: (p: string) => Promise<void>;
  fire?: (p: string) => Promise<void>;
  onFlag?: (f: FlagDecision) => void;
  config?: Partial<SchedulerConfig>;
}): TickDeps {
  return {
    now: () => NOW,
    scan: async () => over.notes,
    loadLedger: async () => ({ view: over.view ?? emptyLedger, firedNotes: over.firedNotes ?? [] }),
    disarm: over.disarm ?? (async () => {}),
    fire: over.fire ?? (async () => {}),
    onFlag: over.onFlag ?? (() => {}),
    config: over.config,
  };
}

describe("runTick", () => {
  it("fires due notes and skips future ones", async () => {
    const fire = vi.fn(async () => {});
    const plan = await runTick(
      deps({
        notes: [
          { path: "due.md", wakeRaw: "2026-07-11T11:00:00Z" },
          { path: "later.md", wakeRaw: "2026-07-12T11:00:00Z" },
        ],
        fire,
      }),
    );
    expect(fire).toHaveBeenCalledTimes(1);
    expect(fire).toHaveBeenCalledWith("due.md");
    expect(plan.skip.map((s) => s.path)).toEqual(["later.md"]);
  });

  it("arms-before-act: disarms each note before firing it, in order", async () => {
    const calls: string[] = [];
    await runTick(
      deps({
        notes: [
          { path: "b.md", wakeRaw: "2026-07-11T11:59:00Z" },
          { path: "a.md", wakeRaw: "2026-07-11T09:00:00Z" },
        ],
        disarm: async (p) => void calls.push(`disarm:${p}`),
        fire: async (p) => void calls.push(`fire:${p}`),
      }),
    );
    // earliest-due first, and each disarm immediately precedes its own fire
    expect(calls).toEqual(["disarm:a.md", "fire:a.md", "disarm:b.md", "fire:b.md"]);
  });

  it("fires sequentially — the next disarm waits for the previous fire (the mutex)", async () => {
    const calls: string[] = [];
    let enteredFirst: () => void = () => {};
    const inFirstFire = new Promise<void>((r) => (enteredFirst = r));
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    const tick = runTick(
      deps({
        notes: [
          { path: "a.md", wakeRaw: "2026-07-11T09:00:00Z" },
          { path: "b.md", wakeRaw: "2026-07-11T10:00:00Z" },
        ],
        disarm: async (p) => void calls.push(`disarm:${p}`),
        fire: async (p) => {
          calls.push(`fire:${p}`);
          if (n++ === 0) {
            enteredFirst();
            await gate; // hold a's fire open
          }
        },
      }),
    );
    await inFirstFire; // deterministically: we're now inside a's fire
    expect(calls).toEqual(["disarm:a.md", "fire:a.md"]); // b not touched yet
    release();
    await tick;
    expect(calls).toEqual(["disarm:a.md", "fire:a.md", "disarm:b.md", "fire:b.md"]);
  });

  it("surfaces flags and does not fire them", async () => {
    const fire = vi.fn(async () => {});
    const onFlag = vi.fn();
    await runTick(
      deps({
        notes: [{ path: "bad.md", wakeRaw: "every 2 days" }],
        firedNotes: [{ path: "specs/dead.md", lastFiredAt: new Date("2026-07-10T12:00:00Z") }],
        fire,
        onFlag,
      }),
    );
    expect(fire).not.toHaveBeenCalled();
    const reasons = onFlag.mock.calls.map((c) => c[0].reason).sort();
    expect(reasons).toEqual(["dead-man", "invalid-wake"]);
  });

  it("integrates with RunLedger: a recent fire is double-fire-guarded", async () => {
    const fire = vi.fn(async () => {});
    const view = new RunLedger(
      [{ notePath: "shave.md", createdAt: "2026-07-11T11:40:00Z" }], // 20m ago
      NOW.getTime(),
      "/vault",
    );
    await runTick(deps({ notes: [{ path: "shave.md", wakeRaw: "2026-07-11T11:00:00Z" }], view, fire }));
    expect(fire).not.toHaveBeenCalled();
  });
});
