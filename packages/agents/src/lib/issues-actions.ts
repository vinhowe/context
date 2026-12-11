/**
 * Action helpers for `IssuesView`: issue approval/parking/dismissal and prompt submission.
 */
import { dedupAttachments, type IssueAttachment } from "@context/issues/core";

import { nav } from "../keys/nav.svelte";
import { countIssuesByApp, ISSUE_APPS, normalizeIssueApp, type IssueAppId } from "./issueApps";
import {
  issueStatusLabel,
  TAB_LABELS,
  tabForIssue,
  type IssuePromptMode,
  type IssuePromptSubmitPayload,
} from "./issues-helpers";
import {
  ISSUE_TABS,
  issuesStore,
  type CopyDecision,
  type Issue,
  type IssueTab,
  type IssueThreadRef,
} from "./issues.svelte";
import { applyIssueUndo, issueUndoStack } from "./issueUndo";
import { layout } from "./layout.svelte";
import { mruStore } from "./mru.svelte";
import { route } from "./route.svelte";
import {
  hasRestartableStaged,
  visibleVerifyNavIds,
  type VerifyBucketExpanded,
  type VerifyGroups,
} from "./verify-groups";

export function isIssuesViewIdle(promptOpen: boolean): boolean {
  return (
    !promptOpen && !nav.picker && !nav.help && !nav.confirm && mruStore.mode === "closed" && !layout.sidebarOverlay
  );
}

export function openIssueLinkedThread(issue: Issue | null, onOpenThread: (ref: IssueThreadRef) => void): void {
  const latest = issue?.threads?.at(-1);
  if (latest) onOpenThread(latest);
  else if (issue) nav.message = "No linked thread yet. Press s to spawn one.";
}

export function triggerVerifyRestart(
  verifyGroups: VerifyGroups | null,
  appFilter: IssueAppId | null,
  onRestartToUpdate: (() => void) | undefined,
): void {
  if (!verifyGroups || !onRestartToUpdate) return;
  if (!hasRestartableStaged(verifyGroups.staged, issuesStore.verifyStatuses, appFilter)) return;
  nav.message = "Restarting to apply staged update…";
  onRestartToUpdate();
}

export function issuesNavIds(
  tab: IssueTab,
  copyRows: readonly CopyDecision[],
  visibleRows: readonly Issue[],
  verify: { readonly groups: VerifyGroups | null; readonly expanded: VerifyBucketExpanded },
): string[] {
  if (tab === "copy") return copyRows.map((c) => `copy:${c.copyId}`);
  if (verify.groups) return visibleVerifyNavIds(verify.groups, verify.expanded);
  return visibleRows.map((i) => i.id);
}

function pushStatusUndo(issue: Pick<Issue, "id" | "status" | "verifiedCommit">, label: string): void {
  const verifiedCommit = issue.status === "verify" ? issue.verifiedCommit : undefined;
  issueUndoStack.push({
    kind: "status",
    issueId: issue.id,
    previousStatus: issue.status,
    ...(verifiedCommit ? { verifiedCommit } : {}),
    label,
  });
}

export async function approveIssueOrCopy(issue: Issue | null, copyItem: CopyDecision | null): Promise<void> {
  if (copyItem) {
    const previousStatus = copyItem.status;
    await issuesStore.saveCopy(copyItem.copyId, "approved");
    if (previousStatus !== "approved") {
      issueUndoStack.push({
        kind: "copy",
        copyId: copyItem.copyId,
        previousStatus,
        label: `approving copy ${copyItem.copyId}`,
      });
    }
    nav.message = `Approved copy ${copyItem.copyId}`;
    return;
  }
  if (!issue) return;
  const previousStatus = issue.status;
  await issuesStore.setStatus(issue.id, "closed");
  if (previousStatus !== "closed") pushStatusUndo(issue, `closing ${issue.id}`);
  nav.message = `Closed ${issue.id}`;
}

export async function parkIssue(issue: Issue | null): Promise<void> {
  if (!issue) return;
  const next = await issuesStore.toggleLater(issue.id);
  if (!next) return;
  const label = next === "later" ? `parking ${issue.id}` : `promoting ${issue.id}`;
  pushStatusUndo(issue, label);
  nav.message = next === "later" ? `Parked ${issue.id} for later` : `Promoted ${issue.id} to open`;
}

export function confirmDismissIssue(issue: Issue | null): void {
  if (!issue) return;
  nav.ask(`Dismiss ${issue.id} (${issue.title})? y/n`, () => {
    const previous = issuesStore.byId.get(issue.id) ?? issue;
    void issuesStore.setStatus(issue.id, "dismissed").then(() => {
      if (previous.status !== "dismissed") pushStatusUndo(previous, `dismissing ${issue.id}`);
      nav.message = `Dismissed ${issue.id}`;
    });
  });
}

export async function undoLastIssueAction(
  onFocusIssue: (id: string) => void,
  onFocusCopy: (copyId: string) => void,
): Promise<void> {
  const entry = issueUndoStack.pop();
  if (!entry) {
    nav.message = "Nothing to undo";
    return;
  }
  const result = await applyIssueUndo(entry, issuesStore);
  if (result.focusIssueId) onFocusIssue(result.focusIssueId);
  else if (result.focusCopyId) onFocusCopy(result.focusCopyId);
  nav.message = result.message;
}

async function applyEditPrompt(
  mode: Extract<IssuePromptMode, { readonly kind: "edit" }>,
  payload: Pick<IssuePromptSubmitPayload, "title" | "body" | "app">,
): Promise<void> {
  const current = issuesStore.byId.get(mode.issueId);
  const previous = {
    title: current?.title ?? mode.title,
    body: current?.body ?? mode.body,
    app: current?.app ?? mode.app ?? null,
  };
  await issuesStore.edit(mode.issueId, { title: payload.title, body: payload.body, app: payload.app });
  issueUndoStack.push({ kind: "edit", issueId: mode.issueId, previous, label: `editing ${mode.issueId}` });
  nav.message = `Updated ${mode.issueId}`;
}

async function applyRejectPrompt(issueId: string, note: string): Promise<void> {
  const previous = issuesStore.byId.get(issueId);
  const affected = await issuesStore.reject(issueId, note);
  if (previous && previous.status !== "open") pushStatusUndo(previous, `reopening ${issueId}`);
  const warnCount = affected.stale.length + affected.closed.length;
  nav.message =
    warnCount > 0 ? `Reopened ${issueId} (${String(warnCount)} downstream affected)` : `Reopened ${issueId}`;
}

async function applyExistingPrompt(
  mode: Exclude<IssuePromptMode, { readonly kind: "new" }>,
  payload: Pick<IssuePromptSubmitPayload, "title" | "body" | "app">,
): Promise<void> {
  if (mode.kind === "edit") {
    await applyEditPrompt(mode, payload);
  } else if (mode.kind === "reject") {
    await applyRejectPrompt(mode.issueId, payload.title);
  } else {
    await issuesStore.addNote(mode.issueId, payload.title);
    nav.message = `Added note to ${mode.issueId}`;
  }
}

async function createNewIssue(
  payload: IssuePromptSubmitPayload,
  attachments: readonly IssueAttachment[],
  onCreated: (id: string) => void,
): Promise<void> {
  const id = await issuesStore.create({
    title: payload.title,
    ...(payload.body ? { body: payload.body } : {}),
    ...(payload.app ? { app: payload.app } : {}),
    status: payload.later ? "later" : "open",
    ...(payload.blockedBy?.length ? { blockedBy: payload.blockedBy } : {}),
    ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
  });
  if (!id) return;
  const blocker = payload.blockedBy?.[0];
  nav.message = blocker ? `Created ${id} (blocked by ${blocker})` : `Created ${id}`;
  onCreated(id);
}

export async function submitIssuePrompt(
  mode: IssuePromptMode,
  payload: IssuePromptSubmitPayload,
  onCreated: (id: string) => void,
): Promise<void> {
  const attachments = dedupAttachments([...(payload.attachments ?? [])]);
  if (mode.kind === "new") {
    await createNewIssue(payload, attachments, onCreated);
    return;
  }
  await applyExistingPrompt(mode, payload);
  for (const att of attachments) await issuesStore.attach(mode.issueId, att);
}

// ── Blockers, filter pickers, and direct issue navigation ──────────────────────

export function openIssueBlockersPicker(issue: Issue | null): void {
  if (!issue) return;
  const candidates = [...issuesStore.byId.values()].filter((c) => c.id !== issue.id && c.status !== "dismissed");
  if (candidates.length === 0) {
    nav.message = "No other issues to link";
    return;
  }
  nav.openPicker({
    title: `Blockers for ${issue.id}`,
    items: candidates.map((c) => ({
      value: c.id,
      label: `${issue.blockedBy.includes(c.id) ? "[x] " : ""}${c.id} ${c.title}`,
      detail: issueStatusLabel(c.status),
    })),
    onPick: (blockerId) => {
      void issuesStore.toggleBlocker(issue.id, blockerId).then((res) => {
        if (res === "added" || res === "removed") {
          issueUndoStack.push({
            kind: "blocker",
            issueId: issue.id,
            blockerId,
            action: res === "added" ? "remove" : "add",
            label: `${res === "added" ? "blocking" : "unblocking"} ${issue.id}`,
          });
        }
        nav.message =
          res === "cycle"
            ? "Skipped: would create a cycle"
            : res === "added"
              ? `${issue.id} blocked by ${blockerId}`
              : `Unblocked ${issue.id} from ${blockerId}`;
      });
    },
  });
}

export interface IssueFilterPickerOptions {
  readonly onTab: (tab: IssueTab) => void;
  readonly onIssue: (id: string) => void;
  readonly onApp: (app: IssueAppId | null) => void;
  readonly currentApp: IssueAppId | null;
  readonly tabRows: readonly Issue[];
}

export function openIssueFilterPicker(opts: IssueFilterPickerOptions): void {
  const counts = countIssuesByApp(opts.tabRows);
  const appItems = [
    {
      value: "app:all",
      label: "App: All",
      detail: opts.currentApp === null ? `${String(opts.tabRows.length)} active` : String(opts.tabRows.length),
    },
    ...ISSUE_APPS.map((spec) => ({
      value: `app:${spec.id}`,
      label: `App: ${spec.label}`,
      detail: opts.currentApp === spec.id ? `${String(counts[spec.id])} active` : String(counts[spec.id]),
    })),
  ];
  const tabItems = ISSUE_TABS.map((t) => ({
    value: `tab:${t}`,
    label: `Tab: ${TAB_LABELS[t]}`,
    detail: String(issuesStore.countForTab(t)),
  }));
  const issueItems = issuesStore.all.map((i) => ({
    value: `issue:${i.id}`,
    label: `${i.id} ${i.title}`,
    detail: issueStatusLabel(i.status),
  }));
  nav.openPicker({
    title: "Filter by app, tab, or issue",
    items: [...appItems, ...tabItems, ...issueItems],
    onPick: (value) => {
      if (value === "app:all") opts.onApp(null);
      else if (value.startsWith("app:")) opts.onApp(normalizeIssueApp(value.slice(4)));
      else if (value.startsWith("tab:")) opts.onTab(value.slice(4) as IssueTab);
      else if (value.startsWith("issue:")) opts.onIssue(value.slice(6));
    },
  });
}

/** Navigate directly to an issue by ID from any view (issues detail, notes, or thread chat). */
export function openIssueRef(id: string): boolean {
  const target = issuesStore.byId.get(id);
  if (!target) {
    nav.message = `Issue ${id} not found`;
    return false;
  }
  layout.closeDrawer();
  route.openIssues(tabForIssue(target, issuesStore.byId), target.id);
  nav.focus("issues");
  nav.point("issues", target.id);
  return true;
}
