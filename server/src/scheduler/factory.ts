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

export function schedulerDeps(engine: Engine): TickDeps {
  const scanner = new VaultScanner(config.vaultDir);
  return {
    now: () => new Date(),
    scan: () => scanner.scan(),
    loadLedger: async (now) => {
      const runs = engine
        .listRuns(1000)
        .map((r) => ({ notePath: r.notePath, createdAt: r.createdAt, initiator: r.initiator }));
      const led = new RunLedger(runs, now.getTime(), config.vaultDir);
      return { view: led, firedNotes: led.recentlyFired(DEFAULT_CONFIG.deadManWindowMs) };
    },
    disarm: async (relPath) => {
      const abs = join(config.vaultDir, relPath);
      const content = await readFile(abs, "utf8");
      await writeFile(abs, setWake(content, null), "utf8");
    },
    fire: async (relPath) => {
      await engine.fireScheduled(relPath);
    },
    onFlag: (flag) => {
      console.log(
        `[scheduler] flag ${flag.reason}: ${flag.path}${flag.detail ? ` (${flag.detail})` : ""}`,
      );
    },
  };
}

export function createScheduler(engine: Engine, intervalMs = 30_000): Scheduler {
  return new Scheduler(schedulerDeps(engine), intervalMs);
}
