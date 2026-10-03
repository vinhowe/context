import type { RunRecord, ServerMessage } from "@note-agent/shared";

/** The server messages that carry run state; the rest belong to other parts of the overlay. */
const RUN_TYPES = ["runs.list", "run.started", "run.event", "run.updated", "run.error"] as const;
type RunMessage = Extract<ServerMessage, { type: (typeof RUN_TYPES)[number] }>;
const isRunMessage = (msg: ServerMessage): msg is RunMessage => (RUN_TYPES as readonly string[]).includes(msg.type);

/** Reactive store of sessions (runs), fed by the main-process server stream. */
export class SessionStore {
  runs = $state<Record<string, RunRecord>>({});
  order = $state<string[]>([]); // run ids, oldest first
  activeId = $state<string | null>(null);
  /** Set when a fresh submit is in flight so we can adopt its run.started as active. */
  pendingNew = $state(false);

  get active(): RunRecord | null {
    return this.activeId ? (this.runs[this.activeId] ?? null) : null;
  }

  apply(msg: ServerMessage): void {
    if (!isRunMessage(msg)) return;
    switch (msg.type) {
      case "runs.list":
        for (const r of msg.runs) this.upsert(r);
        break;
      case "run.started":
        this.upsert(msg.run);
        this.adopt(msg.run);
        break;
      case "run.event": {
        const r = this.runs[msg.runId];
        if (r) r.events = [...r.events, msg.event];
        break;
      }
      case "run.updated":
        this.upsert(msg.run);
        break;
      case "run.error": {
        const r = this.runs[msg.runId];
        if (r) {
          r.status = "error";
          r.error = msg.message;
        }
        break;
      }
    }
  }

  /** Adopt only the run *I* just submitted — a scheduled run firing at the same
   *  moment must not steal the fresh-compose slot. */
  private adopt(run: RunRecord): void {
    if (!this.pendingNew || run.initiator !== "user") return;
    this.activeId = run.id;
    this.pendingNew = false;
  }

  private upsert(run: RunRecord): void {
    const existing = this.runs[run.id];
    // Preserve locally-streamed events if the summary record lags behind.
    if (existing && existing.events.length > run.events.length) {
      this.runs[run.id] = { ...run, events: existing.events };
    } else {
      this.runs[run.id] = run;
    }
    if (!this.order.includes(run.id)) this.order = [...this.order, run.id];
  }

  /** Runs that are currently working. */
  get runningCount(): number {
    return this.order.filter((id) => this.runs[id]?.status === "running").length;
  }
}
