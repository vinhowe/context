// Outliner entry <-> agent session links (livestore/standing.ts). Each entry can point to at most
// one agent session (`environmentId` + `threadId`); the latest `agent` fact stands, and `null`
// clears the link.
import type { AgentSessionRef, EventData, Id } from "./events";
import type { Draft, Model } from "./model";
import type { Standing } from "./livestore/standing";

export function agentSessionFrom(v: unknown): AgentSessionRef | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.environmentId !== "string" || !r.environmentId) return null;
  if (typeof r.threadId !== "string" || !r.threadId) return null;
  return { environmentId: r.environmentId, threadId: r.threadId };
}

/** Which entries are linked to an agent session, as it stands (livestore/standing.ts). */
export class AgentLinks {
  private readonly said: Standing<AgentSessionRef>;

  constructor(said: Standing<AgentSessionRef>) {
    this.said = said;
  }

  get(entry: Id): AgentSessionRef | undefined {
    return this.said.get(entry);
  }

  has(entry: Id): boolean {
    return this.said.get(entry) !== undefined;
  }

  /** Reverse lookup: the entry linked to a given agent session, if any. */
  entryOf(environmentId: string, threadId: string): Id | undefined {
    for (const [entryId, session] of this.said.entries()) {
      if (session.environmentId === environmentId && session.threadId === threadId) return entryId;
    }
    return undefined;
  }

  entries(): [Id, AgentSessionRef][] {
    return this.said.entries();
  }
}

/** What puts an entry's linked agent session back as it is now. */
export const AGENT_UNDO = {
  agent: ({ data }: { data: EventData["agent"] }, { model }: { model: Model }): Draft[] => [
    { type: "agent", data: { entry: data.entry, session: model.agents.get(data.entry) ?? null } },
  ],
};
