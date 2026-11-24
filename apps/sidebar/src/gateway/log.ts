// The gateway's copy of the log: the hub's events, pulled over its HTTP side (hub/src/http.ts)
// before each answer, so the threads it finds are the ones there are now; and its own facts,
// sent there. In the hub's order, as every device has them; each fact checked (facts.ts).
import { checkFact } from "../shared/livestore/facts";
import { localModel } from "../shared/livestore/local";
import type { Draft, Ev } from "../shared/model";
import type { Stamped } from "./go";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

interface Pulled {
  events: Ev[];
  seq: number;
  hub?: string;
}

function readPulled(v: unknown): Pulled {
  if (!isRecord(v) || !Array.isArray(v.events) || typeof v.seq !== "number") throw new Error("not the hub's answer");
  const events = (v.events as unknown[]).flatMap((e) => checkFact(e) ?? []);
  return { events, seq: v.seq, ...(typeof v.hub === "string" ? { hub: v.hub } : {}) };
}

async function hubJson(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`hub: ${String(res.status)}`);
  return res.json();
}

export class HubLog {
  model = localModel();
  /** The facts taken in (its own, sent, come back from the hub too). */
  private ids = new Set<string>();
  private seq = 0;
  private hub: string | undefined;
  private readonly url: string;
  /** Who its facts say wrote them: Claude Code's hook. */
  private readonly actor: string;

  constructor(url: string, actor = "claude-code") {
    this.url = url;
    this.actor = actor;
  }

  private take(evs: Ev[]): void {
    for (const e of evs) {
      if (this.ids.has(e.id)) continue;
      this.ids.add(e.id);
      this.model.apply(e);
    }
  }

  /** Everything the hub has that this hasn't. A hub whose log was started again (the dev hub,
   *  reset) means starting again here too. */
  async pull(): Promise<void> {
    const got = readPulled(await hubJson(`${this.url}/events?after=${String(this.seq)}`));
    if (got.hub !== undefined && this.hub !== undefined && got.hub !== this.hub) {
      this.model = localModel();
      this.ids = new Set();
      this.seq = 0;
      this.hub = got.hub;
      return this.pull();
    }
    this.hub = got.hub;
    this.take(got.events);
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
    this.take(events);
  }
}

function envelope(id: string, draft: Draft, by: { actor: string; device: string }, at: string): Ev {
  return { id, at, actor: by.actor, device: by.device, ...draft };
}
