import { nav } from "../keys/nav.svelte";
import { issuesStore } from "./issues.svelte";
import { layout } from "./layout.svelte";
import { route } from "./route.svelte";
import type { AgentDraftSeed, AgentIssuesTarget, AgentThreadRef } from "./types";

export interface InitialTargetInput {
  readonly issues: AgentIssuesTarget | null;
  readonly thread: AgentThreadRef | null;
  readonly draft: AgentDraftSeed | null;
  readonly openOutliner: number | null;
  readonly openCanvas: number | null;
  readonly hasOutliner: boolean;
  readonly hasCanvas: boolean;
  readonly clearSpawning: () => void;
  readonly setDraftSeed: (draft: AgentDraftSeed | null) => void;
}

/** Apply an external navigation target pushed into `<AgentsView>` by its host window. */
export function applyInitialTarget(input: InitialTargetInput): void {
  if (input.issues) {
    input.clearSpawning();
    input.setDraftSeed(null);
    const defaultTab = input.issues.tab ?? (issuesStore.verify.length > 0 ? "verify" : "ready");
    route.openIssues(defaultTab, input.issues.issueId);
    nav.focus("issues");
    nav.leaveEditor();
  } else if (input.thread) {
    input.clearSpawning();
    input.setDraftSeed(null);
    route.openThread(input.thread.environmentId, input.thread.threadId);
    nav.leaveEditor();
  } else if (input.draft) {
    input.clearSpawning();
    input.setDraftSeed(input.draft);
    route.openNew();
    nav.focus("form");
    nav.leaveEditor();
  } else if (input.openOutliner && input.hasOutliner) {
    input.clearSpawning();
    input.setDraftSeed(null);
    layout.closeDrawer();
    route.openOutliner();
  } else if (input.openCanvas && input.hasCanvas) {
    input.clearSpawning();
    input.setDraftSeed(null);
    layout.closeDrawer();
    route.openCanvas();
  }
}
