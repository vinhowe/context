/**
 * Action helpers for `IssuesView`: issue approval/parking/dismissal and prompt submission.
 */
import type { IssueAttachment } from "@context/issues/core";

import { nav } from "../keys/nav.svelte";
import type { IssuePromptMode, IssuePromptSubmitPayload } from "./issues-helpers";
import { issuesStore, type CopyDecision, type Issue } from "./issues.svelte";

export async function approveIssueOrCopy(issue: Issue | null, copyItem: CopyDecision | null): Promise<void> {
  if (copyItem) {
    await issuesStore.saveCopy(copyItem.copyId, "approved");
    nav.message = `Approved copy ${copyItem.copyId}`;
    return;
  }
  if (!issue) return;
  await issuesStore.setStatus(issue.id, "closed");
  nav.message = `Closed ${issue.id}`;
}

export async function parkIssue(issue: Issue | null): Promise<void> {
  if (!issue) return;
  const next = await issuesStore.toggleLater(issue.id);
  if (next) nav.message = next === "later" ? `Parked ${issue.id} for later` : `Promoted ${issue.id} to open`;
}

export function confirmDismissIssue(issue: Issue | null): void {
  if (!issue) return;
  nav.ask(`Dismiss ${issue.id} (${issue.title})? y/n`, () => {
    void issuesStore.setStatus(issue.id, "dismissed").then(() => {
      nav.message = `Dismissed ${issue.id}`;
    });
  });
}

async function applyExistingPrompt(
  mode: Exclude<IssuePromptMode, { readonly kind: "new" }>,
  payload: Pick<IssuePromptSubmitPayload, "title" | "body" | "app">,
): Promise<void> {
  if (mode.kind === "edit") {
    await issuesStore.edit(mode.issueId, { title: payload.title, body: payload.body, app: payload.app });
    nav.message = `Updated ${mode.issueId}`;
  } else if (mode.kind === "reject") {
    const affected = await issuesStore.reject(mode.issueId, payload.title);
    const warnCount = affected.stale.length + affected.closed.length;
    nav.message =
      warnCount > 0
        ? `Reopened ${mode.issueId} (${String(warnCount)} downstream affected)`
        : `Reopened ${mode.issueId}`;
  } else {
    await issuesStore.addNote(mode.issueId, payload.title);
    nav.message = `Added note to ${mode.issueId}`;
  }
}

async function collectSubmitAttachments(payload: IssuePromptSubmitPayload): Promise<IssueAttachment[]> {
  const list: IssueAttachment[] = [...(payload.attachments ?? [])];
  if (payload.image) {
    const uploaded = await issuesStore.uploadAsset(payload.image.bytes, payload.image.ext);
    if (uploaded) list.push(uploaded);
  }
  const seen = new Set<string>();
  return list.filter((att) => {
    const key = `${att.sha}.${att.ext}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
  const attachments = await collectSubmitAttachments(payload);
  if (mode.kind === "new") {
    await createNewIssue(payload, attachments, onCreated);
    return;
  }
  await applyExistingPrompt(mode, payload);
  for (const att of attachments) await issuesStore.attach(mode.issueId, att);
}
