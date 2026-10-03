// Assembles the real TickDeps from the engine + config: mtime scan, ledger over the run
// store, arm-before-act via the wake writer, and fire = engine.fireScheduled.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.js";
import type { Engine } from "../engine.js";
import { VaultScanner } from "./vault-scanner.js";
import { RunLedger } from "./ledger.js";
import { setWake } from "./wake.js";
import { Scheduler, type TickDeps } from "./executor.js";
import { DEFAULT_CONFIG } from "./plan.js";
import { recordSelfWrite } from "../self-writes.js";

/** Last time each note+reason flag was escalated to a notification (in-memory is fine:
 *  a restart re-notifying a still-broken spec is a feature). */
const flagNotified = new Map<string, number>();

export function schedulerDeps(engine: Engine): TickDeps {
  const scanner = new VaultScanner(config.vaultDir);
  return {
    now: () => new Date(),
    scan: () => scanner.scan(),
    loadLedger: (now) => {
      const runs = engine
        .listRuns(1000)
        .map((r) => ({ notePath: r.notePath, createdAt: r.createdAt, initiator: r.initiator }));
      const led = new RunLedger(runs, now.getTime(), config.vaultDir);
      return Promise.resolve({ view: led, firedNotes: led.recentlyFired(DEFAULT_CONFIG.deadManWindowMs) });
    },
    disarm: async (relPath) => {
      const abs = join(config.vaultDir, relPath);
      const content = await readFile(abs, "utf8");
      const disarmed = setWake(content, null);
      recordSelfWrite(relPath, disarmed);
      await writeFile(abs, disarmed, "utf8");
    },
    fire: async (relPath) => {
      await engine.fireScheduled(relPath);
    },
    onFlag: (flag) => {
      console.log(
        `[scheduler] flag ${flag.reason}: ${flag.path}${flag.detail ? ` (${flag.detail})` : ""}`,
      );
      // A flag only a log file sees is a safety net that catches and tells no one —
      // the weekly summary died for 13 days exactly this way. Escalate to a real
      // notification, once per note+reason per day (the tick repeats every 30s).
      const key = `${flag.reason}:${flag.path}`;
      const last = flagNotified.get(key) ?? 0;
      if (Date.now() - last > 24 * 3600 * 1000) {
        flagNotified.set(key, Date.now());
        const what =
          flag.reason === "dead-man"
            ? "fired recently but no longer schedules itself (its wake is missing or unreadable)"
            : flag.reason === "invalid-wake"
              ? `has an unparseable wake: ${flag.wakeRaw}`
              : `has a suspicious wake: ${flag.wakeRaw} (${flag.detail})`;
        engine.systemNotify(`Scheduler: ${flag.path} ${what}. It will not fire until fixed.`, flag.path);
      }
    },
  };
}

export function createScheduler(engine: Engine, intervalMs = 30_000): Scheduler {
  return new Scheduler(schedulerDeps(engine), intervalMs);
}
