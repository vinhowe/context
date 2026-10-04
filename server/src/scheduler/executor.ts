// The executor: one tick = scan -> planTick -> surface flags -> (arm-before-act, fire)
// each due note sequentially (the run mutex). Everything IO/LLM is injected, so the
// orchestration is deterministically testable and `fire` (the agent-initiated run) is
// swapped in from the engine in prod.

import {
  planTick,
  type FirePlan,
  type FlagDecision,
  type LedgerView,
  type FiredNote,
  type WakeNote,
  type SchedulerConfig,
} from "./plan.js";

export interface TickDeps {
  now: () => Date;
  scan: () => Promise<WakeNote[]>;
  loadLedger: (now: Date) => Promise<{ view: LedgerView; firedNotes: FiredNote[] }>;
  /** Arm-before-act: clear the note's wake so a failed run goes silent (dead-man catches it),
   *  never re-fires. A recurring run re-arms as part of its work. */
  disarm: (path: string) => Promise<void>;
  /** Start the agent-initiated run for a note (engine in prod; a spy in tests). */
  fire: (path: string) => Promise<void>;
  /** Surface a guardrail flag (dead-man / invalid / suspicious) — e.g. to a health note. */
  onFlag: (flag: FlagDecision) => void;
  config?: Partial<SchedulerConfig>;
}

/** Run a single tick. Returns the plan for observability/testing. */
export async function runTick(deps: TickDeps): Promise<FirePlan> {
  const now = deps.now();
  const notes = await deps.scan();
  const { view, firedNotes } = await deps.loadLedger(now);
  const plan = planTick({ notes, firedNotes, now, ledger: view, config: deps.config });

  for (const flag of plan.flag) deps.onFlag(flag);

  // Sequential: this loop IS the run mutex — one agent-initiated run at a time.
  for (const decision of plan.fire) {
    await deps.disarm(decision.path); // arm-before-act, before any LLM work
    await deps.fire(decision.path);
  }
  return plan;
}

/** The tick loop. Non-reentrant: a slow tick never overlaps the next. */
export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private deps: TickDeps,
    private intervalMs = 30_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tickOnce(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tickOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await runTick(this.deps);
    } catch (err) {
      console.error("[scheduler] tick error", err);
    } finally {
      this.running = false;
    }
  }
}
