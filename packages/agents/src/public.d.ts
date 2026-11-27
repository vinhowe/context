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

export interface AgentServerConfig {
  readonly url: string;
  readonly token?: string;
}

export interface AgentsViewProps {
  embedded?: boolean | undefined;
  copyStore?: CopyStore | undefined;
  initialThread?: AgentThreadRef | null | undefined;
  initialDraft?: AgentDraftSeed | null | undefined;
  onThreadCreated?: ((environmentId: string, threadId: string) => void) | undefined;
  onExit?: (() => void) | undefined;
}

export const AgentsView: Component<AgentsViewProps>;

export const DEFAULT_EMBEDDED_SERVER_URL: string;
export function isCustomServerMode(): boolean;
export function getServerConfig(): AgentServerConfig | null;
export function setServerConfig(
  config: { readonly url: string; readonly token?: string } | null,
): AgentServerConfig | null;
export function pairServer(url: string, pairingToken: string): Promise<AgentServerConfig>;
