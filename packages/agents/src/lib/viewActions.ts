import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { nav } from "../keys/nav.svelte";
import { issuesStore, type Issue, type IssueThreadRef } from "./issues.svelte";
import { layout } from "./layout.svelte";
import { route } from "./route.svelte";
import type { SwitchTarget } from "./switcher";

export interface ViewNavHooks {
  readonly setSpawning: (issue: Issue | null) => void;
  readonly getSpawning: () => Issue | null;
  readonly clearDraft: () => void;
  readonly onThreadCreated?: ((envId: EnvironmentId, threadId: ThreadId) => void) | undefined;
}

export function createViewActions(h: ViewNavHooks) {
  return {
    newThread: (): void => {
      layout.closeDrawer();
      h.setSpawning(null);
      h.clearDraft();
      route.openNew();
      nav.focus("form");
    },
    goIssues: (): void => {
      layout.closeDrawer();
      route.openIssues(issuesStore.verify.length > 0 ? "verify" : "ready");
      nav.focus("issues");
    },
    goVerify: (): void => {
      layout.closeDrawer();
      route.openIssues("verify");
      nav.focus("issues");
    },
    goOutliner: (): void => {
      layout.closeDrawer();
      route.openOutliner();
    },
    goCanvas: (): void => {
      layout.closeDrawer();
      route.openCanvas();
    },
    spawnIssue: (issue: Issue): void => {
      layout.closeDrawer();
      h.setSpawning(issue);
      h.clearDraft();
      route.openNew();
      nav.focus("form");
    },
    openIssueThread: (ref: IssueThreadRef): void => {
      layout.closeDrawer();
      route.openThread(ref.environmentId as EnvironmentId, ref.threadId as ThreadId);
      nav.focus("transcript");
    },
    threadCreated: (envId: EnvironmentId, threadId: ThreadId): void => {
      const linked = h.getSpawning();
      h.setSpawning(null);
      h.clearDraft();
      if (linked) void issuesStore.linkThread(linked.id, { environmentId: envId, threadId });
      h.onThreadCreated?.(envId, threadId);
    },
    switchTarget: (target: SwitchTarget): void => {
      layout.closeDrawer();
      h.setSpawning(null);
      h.clearDraft();
      if (target.kind === "thread") {
        route.openThread(target.environmentId, target.threadId);
        nav.focus("transcript");
      } else {
        route.openIssues(target.tab, target.issueId);
        nav.focus("issues");
      }
    },
  };
}
