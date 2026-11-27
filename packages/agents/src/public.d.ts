import type { Component } from "svelte";
import type { createCopyStore } from "@context/dev-review";

export type CopyStore = ReturnType<typeof createCopyStore>;

export interface AgentThreadRef {
  readonly environmentId: string;
  readonly threadId: string;
}

export interface AgentDraftSeed {
  readonly text: string;
  readonly entryTitle?: string | undefined;
}

export interface AgentsViewProps {
  embedded?: boolean | undefined;
  copyStore?: CopyStore | undefined;
  defaultSshPeers?: readonly string[] | undefined;
  initialThread?: AgentThreadRef | null | undefined;
  initialDraft?: AgentDraftSeed | null | undefined;
  onThreadCreated?: ((environmentId: string, threadId: string) => void) | undefined;
  onExit?: (() => void) | undefined;
}

export const AgentsView: Component<AgentsViewProps>;
