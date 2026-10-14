// The gateway's copy of the log: the hub's events, pulled over its HTTP side (hub/src/http.ts)
// before each answer, so the threads it finds are the ones there are now; and its own facts,
// sent there. The hub is trusted (it's this machine's); only the shape of its answers is checked.
import type { Draft, Ev } from "../shared/model";
import { Timeline } from "../shared/timeline";
import type { Stamped } from "./go";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

interface Pulled {
  events: Ev[];
  seq: number;
  hub?: string;
}

function readPulled(v: unknown): Pulled {
  if (!isRecord(v) || !Array.isArray(v.events) || typeof v.seq !== "number") throw new Error("not the hub's answer");
  const events = (v.events as unknown[]).filter(
    (e): e is Ev => isRecord(e) && typeof e.id === "string" && typeof e.type === "string" && typeof e.at === "string",
  );
  return { events, seq: v.seq, ...(typeof v.hub === "string" ? { hub: v.hub } : {}) };
}

async function hubJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`hub: ${String(res.status)}`);
  return res.json();
}

export class HubLog {
  private timeline = new Timeline();
  private seq = 0;
  private hub: string | undefined;
  private readonly url: string;
  /** Who its facts say wrote them: Claude Code's hook, or the Canvas sync (src/canvas). */
  private readonly actor: string;

  constructor(url: string, actor = "claude-code") {
    this.url = url;
    this.actor = actor;
  }

  get model() {
    return this.timeline.model;
  }

  /** Everything the hub has that this hasn't. A hub whose log was started again (the dev hub,
   *  reset) means starting again here too. */
  async pull(): Promise<void> {
    const got = readPulled(await hubJson(`${this.url}/events?after=${String(this.seq)}`));
    if (got.hub !== undefined && this.hub !== undefined && got.hub !== this.hub) {
      this.timeline = new Timeline();
      this.seq = 0;
      this.hub = got.hub;
      return this.pull();
    }
    this.hub = got.hub;
    this.timeline.add(got.events);
    this.seq = got.seq;
  }

  /** Stamp `facts` as this device's and send them; they're in the model at once. */
  async send(facts: Stamped[], device: string, at: string): Promise<void> {
    if (!facts.length) return;
    const events = facts.map(({ id, draft }) => envelope(id, draft, { actor: this.actor, device }, at));
    await hubJson(`${this.url}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events }),
    });
    this.timeline.add(events);
  }
}

function envelope(id: string, draft: Draft, by: { actor: string; device: string }, at: string): Ev {
  return { id, v: 1, at, actor: by.actor, device: by.device, ...draft };
}
