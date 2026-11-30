import type { Component, Snippet } from "svelte";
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

export interface AgentIssuesTarget {
  readonly tab?: "verify" | "ready" | "active" | "blocked" | "later" | "copy" | "all" | undefined;
  readonly issueId?: string | undefined;
}

export interface AgentBuildInfo {
  readonly runningSha: string | null;
  readonly stagedSha: string | null;
  readonly subject?: string | undefined;
  readonly builtAt?: string | undefined;
}

export interface AgentsViewProps {
  embedded?: boolean | undefined;
  copyStore?: CopyStore | undefined;
  defaultSshPeers?: readonly string[] | undefined;
  issuesUrl?: string | undefined;
  buildCommit?: string | undefined;
  buildInfo?: AgentBuildInfo | null | undefined;
  initialThread?: AgentThreadRef | null | undefined;
  initialDraft?: AgentDraftSeed | null | undefined;
  initialIssues?: AgentIssuesTarget | null | undefined;
  initialOutliner?: number | null | undefined;
  initialCanvas?: number | null | undefined;
  outliner?: Snippet<[{ active: boolean }]> | undefined;
  canvas?: Snippet<[{ active: boolean }]> | undefined;
  onCaptureScreenshot?: (() => Promise<{ bytes: Uint8Array; ext: string } | null>) | undefined;
  onThreadCreated?: ((environmentId: string, threadId: string) => void) | undefined;
  onRestartToUpdate?: (() => void) | undefined;
  onExit?: (() => void) | undefined;
  fetchLinkTitle?: ((url: string) => Promise<string | null>) | undefined;
  fetchLinkIcon?: ((url: string) => Promise<string | null>) | undefined;
}

export const AgentsView: Component<AgentsViewProps>;
