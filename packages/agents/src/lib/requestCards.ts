/**
 * Pure derivation and helper logic for pending request cards (`secret_request`, `link_request`,
 * `handoff_request`, `feedback_request`) and per-question `user_input_request` attachments.
 */
import type { FeedbackRequestItem } from "@t3tools/client-runtime/feedback-request";
import type { HandoffRequestItem } from "@t3tools/client-runtime/handoff-request";
import type { LinkRequestItem } from "@t3tools/client-runtime/link-request";
import type { SecretRequestItem } from "@t3tools/client-runtime/secret-request";
import type {
  AuthMcpClientAccess,
  ChatAttachment,
  OrchestrationV2ProjectedTurnItem,
  UserInputAttachments,
} from "@t3tools/contracts";

import type { ComposerAttachmentItem } from "./composerAttachments";

export interface PendingCardRequests {
  readonly secrets: readonly SecretRequestItem[];
  readonly links: readonly LinkRequestItem[];
  readonly handoffs: readonly HandoffRequestItem[];
  readonly feedbacks: readonly FeedbackRequestItem[];
}

export const EMPTY_CARD_REQUESTS: PendingCardRequests = {
  secrets: [],
  links: [],
  handoffs: [],
  feedbacks: [],
};

export interface LinkAccessOption {
  readonly value: AuthMcpClientAccess;
  readonly copyKey: string;
}

export const LINK_ACCESS_OPTIONS: readonly LinkAccessOption[] = [
  { value: "read-only", copyKey: "agents.requests.access_read_only" },
  { value: "approval-required", copyKey: "agents.requests.access_approval" },
  { value: "auto-accept-edits", copyKey: "agents.requests.access_edits" },
  { value: "auto", copyKey: "agents.requests.access_auto" },
  { value: "full-access", copyKey: "agents.requests.access_full" },
];

function collectPendingRow(
  item: OrchestrationV2ProjectedTurnItem["item"],
  out: {
    secrets: SecretRequestItem[];
    links: LinkRequestItem[];
    handoffs: HandoffRequestItem[];
    feedbacks: FeedbackRequestItem[];
  },
): void {
  if (item.type === "secret_request" && item.secretStatus === "pending") out.secrets.push(item);
  else if (item.type === "link_request" && item.linkStatus === "pending") out.links.push(item);
  else if (item.type === "handoff_request" && item.handoffStatus === "pending") out.handoffs.push(item);
  else if (item.type === "feedback_request" && item.feedbackStatus === "pending") out.feedbacks.push(item);
}

/** Extracts actionable local pending turn-item request cards from projected visible turn items. */
export function derivePendingCardRequests(
  visibleTurnItems: readonly Pick<OrchestrationV2ProjectedTurnItem, "item" | "visibility">[],
): PendingCardRequests {
  const out = {
    secrets: [] as SecretRequestItem[],
    links: [] as LinkRequestItem[],
    handoffs: [] as HandoffRequestItem[],
    feedbacks: [] as FeedbackRequestItem[],
  };
  for (const row of visibleTurnItems) {
    if (row.visibility === "local") collectPendingRow(row.item, out);
  }
  return out;
}

/** Summarizes a question's pending attachments for `buildPendingUserInputAnswers`. */
export function questionAttachmentDraftMeta(items: readonly Pick<ComposerAttachmentItem, "status">[]): {
  readonly attachmentCount: number;
  readonly attachmentsBlocked: boolean;
} {
  let ready = 0;
  let blocked = false;
  for (const item of items) {
    if (item.status === "ready") ready += 1;
    else blocked = true;
  }
  return { attachmentCount: ready, attachmentsBlocked: blocked };
}

type QuestionAttachment = UserInputAttachments[string][number];

function isQuestionAttachment(attachment: ChatAttachment): attachment is QuestionAttachment {
  return attachment.type === "image" || attachment.type === "file";
}

/** Collects ready uploaded attachments per question id, omitting questions with none. */
export function collectQuestionAttachments(
  attachmentsByQuestion: Readonly<Record<string, readonly ChatAttachment[]>>,
): UserInputAttachments | undefined {
  const entries: Array<readonly [string, readonly QuestionAttachment[]]> = [];
  for (const [questionId, list] of Object.entries(attachmentsByQuestion)) {
    const valid = list.filter(isQuestionAttachment);
    if (valid.length > 0) entries.push([questionId, valid]);
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Extracts all uploaded attachments attached to a resolved `user_input_request` turn item. */
export function resolvedQuestionAttachments(
  questionAnswer:
    { readonly attachmentsByQuestionId?: Readonly<Record<string, readonly ChatAttachment[]>> } | undefined,
): readonly ChatAttachment[] {
  if (!questionAnswer?.attachmentsByQuestionId) return [];
  return Object.values(questionAnswer.attachmentsByQuestionId).flat();
}

export interface RequestNavEntry {
  readonly id: string;
  readonly activate: () => void;
}
