import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { nav } from "../keys/nav.svelte";
import { issuesStore, type Issue, type IssueThreadRef } from "./issues.svelte";
import { layout } from "./layout.svelte";
import { route } from "./route.svelte";
import type { SwitchTarget } from "./switcher";
import type { AgentSurfaceIntent } from "./types";

export interface ViewNavHooks {
  readonly setSpawning: (issue: Issue | null) => void;
  readonly getSpawning: () => Issue | null;
  readonly clearDraft: () => void;
  readonly onThreadCreated?: ((envId: EnvironmentId, threadId: ThreadId) => void) | undefined;
  readonly onOpenSurface?: ((intent: AgentSurfaceIntent) => boolean) | undefined;
}

function openRegion(action: () => void, region?: "form" | "issues" | "providers" | "transcript"): void {
  layout.closeDrawer();
  nav.held = false;
  action();
  if (region) {
    nav.focus(region);
    nav.focusRootIfOutside();
  }
}

export function createViewActions(h: ViewNavHooks) {
  const clearDraftState = () => {
    h.setSpawning(null);
    h.clearDraft();
  };
  const openOrFallback = (intent: AgentSurfaceIntent, fallback: () => void): void => {
    if (!h.onOpenSurface?.(intent)) fallback();
  };
  return {
    newThread: () =>
      openRegion(() => {
        clearDraftState();
        route.openNew();
      }, "form"),
    goIssues: () => openRegion(() => route.openIssues(issuesStore.verify.length > 0 ? "verify" : "ready"), "issues"),
    goVerify: () => openRegion(() => route.openIssues("verify"), "issues"),
    goProviders: (environmentId?: EnvironmentId) => openRegion(() => route.openProviders(environmentId), "providers"),
    goOutliner: () => openRegion(() => openOrFallback({ kind: "outliner" }, () => route.openOutliner())),
    goCanvas: () => openRegion(() => openOrFallback({ kind: "canvas" }, () => route.openCanvas())),
    spawnIssue: (issue: Issue) =>
      openRegion(() => {
        h.setSpawning(issue);
        h.clearDraft();
        route.openNew();
      }, "form"),
    openIssueThread: (ref: IssueThreadRef) => {
      const envId = ref.environmentId as EnvironmentId;
      const threadId = ref.threadId as ThreadId;
      openRegion(
        () =>
          openOrFallback({ kind: "thread", environmentId: envId, threadId }, () => route.openThread(envId, threadId)),
        "transcript",
      );
    },
    threadCreated: (envId: EnvironmentId, threadId: ThreadId): void => {
      const linked = h.getSpawning();
      clearDraftState();
      if (linked) void issuesStore.linkThread(linked.id, { environmentId: envId, threadId });
      h.onThreadCreated?.(envId, threadId);
    },
    switchTarget: (target: SwitchTarget): void => {
      clearDraftState();
      if (target.kind === "thread") {
        openRegion(
          () =>
            openOrFallback({ kind: "thread", environmentId: target.environmentId, threadId: target.threadId }, () =>
              route.openThread(target.environmentId, target.threadId),
            ),
          "transcript",
        );
      } else {
        openRegion(() => route.openIssues(target.tab, target.issueId), "issues");
      }
    },
  };
}
