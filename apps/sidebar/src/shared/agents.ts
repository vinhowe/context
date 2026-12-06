// Outliner entry <-> agent session links. Each entry can point to at most one agent session
// (`environmentId` + `threadId`); the latest `agent` fact stands, and `null` clears the link.
import type { AgentSessionRef, EventData, Id } from "./events";
import type { Draft, Model } from "./model";

/** Which entries are linked to an agent session, as it stands. */
export class AgentLinks {
  private readonly byEntry = new Map<Id, AgentSessionRef>();

  set(entry: Id, session: AgentSessionRef | null): void {
    if (session?.environmentId && session.threadId) this.byEntry.set(entry, session);
    else this.byEntry.delete(entry);
  }

  get(entry: Id): AgentSessionRef | undefined {
    return this.byEntry.get(entry);
  }

  has(entry: Id): boolean {
    return this.byEntry.has(entry);
  }

  /** Reverse lookup: the entry linked to a given agent session, if any. */
  entryOf(environmentId: string, threadId: string): Id | undefined {
    for (const [entryId, session] of this.byEntry) {
      if (session.environmentId === environmentId && session.threadId === threadId) return entryId;
    }
    return undefined;
  }

  entries(): [Id, AgentSessionRef][] {
    return [...this.byEntry];
  }
}

/** What puts an entry's linked agent session back as it is now. */
export const AGENT_UNDO = {
  agent: ({ data }: { data: EventData["agent"] }, { model }: { model: Model }): Draft[] => [
    { type: "agent", data: { entry: data.entry, session: model.agents.get(data.entry) ?? null } },
  ],
};
