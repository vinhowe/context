// A LedgerView over run records — "when did note X last fire / how many lately."
// Decoupled from the full RunRecord (takes RunLite) so it's testable in isolation.

import { relative, isAbsolute } from "node:path";
import type { LedgerView, FiredNote } from "./plan.js";

export interface RunLite {
  notePath: string; // absolute or vault-relative
  createdAt: string; // ISO
  initiator?: "user" | "scheduled" | "system";
}

export class RunLedger implements LedgerView {
  private rel: { path: string; at: number; scheduled: boolean }[];

  constructor(
    runs: RunLite[],
    private nowMs: number,
    vaultDir: string,
  ) {
    this.rel = runs.map((r) => ({
      path: isAbsolute(r.notePath) ? relative(vaultDir, r.notePath) : r.notePath,
      at: Date.parse(r.createdAt),
      scheduled: r.initiator === "scheduled",
    }));
  }

  lastFiredAt(path: string): Date | null {
    let max = -Infinity;
    for (const r of this.rel) if (r.path === path && r.at > max) max = r.at;
    return max === -Infinity ? null : new Date(max);
  }

  runsInWindow(path: string, windowMs: number): number {
    const since = this.nowMs - windowMs;
    return this.rel.filter((r) => r.path === path && r.at >= since).length;
  }

  globalRunsInWindow(windowMs: number): number {
    const since = this.nowMs - windowMs;
    return this.rel.filter((r) => r.at >= since).length;
  }

  /** Distinct *scheduled* fires within the window, with their most recent time. Only
   *  scheduled runs feed the dead-man scan — a user editing a note isn't a spec that died. */
  recentlyFired(windowMs: number): FiredNote[] {
    const since = this.nowMs - windowMs;
    const last = new Map<string, number>();
    for (const r of this.rel) {
      if (!r.scheduled || r.at < since) continue;
      last.set(r.path, Math.max(last.get(r.path) ?? 0, r.at));
    }
    return [...last].map(([path, at]) => ({ path, lastFiredAt: new Date(at) }));
  }
}
