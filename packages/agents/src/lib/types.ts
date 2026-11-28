import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

export interface AgentThreadRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface AgentDraftSeed {
  readonly text: string;
  readonly entryTitle?: string | undefined;
}

export interface AgentIssuesTarget {
  readonly tab?: "verify" | "ready" | "active" | "blocked" | "later" | "copy" | "all" | undefined;
  readonly issueId?: string | undefined;
}
