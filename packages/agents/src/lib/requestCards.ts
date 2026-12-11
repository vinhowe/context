/**
 * Pure derivation and helper logic for pending request cards (`secret_request`, `link_request`,
 * `handoff_request`, `feedback_request`) and per-question `user_input_request` attachments.
 */
import type { IconName } from "@context/ui";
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
import { getContext, setContext } from "svelte";

import { nav } from "../keys/nav.svelte";
import type { ComposerAttachmentItem } from "./composerAttachments.svelte";
import type { Text as Shown } from "./copy";

export interface PendingCardRequests {
  readonly secrets: readonly SecretRequestItem[];
  readonly links: readonly LinkRequestItem[];
  readonly handoffs: readonly HandoffRequestItem[];
  readonly feedbacks: readonly FeedbackRequestItem[];
}

export const EMPTY_CARD_REQUESTS: PendingCardRequests = { secrets: [], links: [], handoffs: [], feedbacks: [] };

export const LINK_ACCESS_OPTIONS: readonly { readonly value: AuthMcpClientAccess; readonly copyKey: string }[] = [
  { value: "read-only", copyKey: "agents.requests.access_read_only" },
  { value: "approval-required", copyKey: "agents.requests.access_approval" },
  { value: "auto-accept-edits", copyKey: "agents.requests.access_edits" },
  { value: "auto", copyKey: "agents.requests.access_auto" },
  { value: "full-access", copyKey: "agents.requests.access_full" },
];

/** Extracts actionable local pending turn-item request cards from projected visible turn items. */
export function derivePendingCardRequests(
  visibleTurnItems: readonly Pick<OrchestrationV2ProjectedTurnItem, "item" | "visibility">[],
): PendingCardRequests {
  const secrets: SecretRequestItem[] = [];
  const links: LinkRequestItem[] = [];
  const handoffs: HandoffRequestItem[] = [];
  const feedbacks: FeedbackRequestItem[] = [];
  for (const row of visibleTurnItems) {
    if (row.visibility !== "local") continue;
    const { item } = row;
    if (item.type === "secret_request" && item.secretStatus === "pending") secrets.push(item);
    else if (item.type === "link_request" && item.linkStatus === "pending") links.push(item);
    else if (item.type === "handoff_request" && item.handoffStatus === "pending") handoffs.push(item);
    else if (item.type === "feedback_request" && item.feedbackStatus === "pending") feedbacks.push(item);
  }
  return { secrets, links, handoffs, feedbacks };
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
  return questionAnswer?.attachmentsByQuestionId ? Object.values(questionAnswer.attachmentsByQuestionId).flat() : [];
}

export interface RequestNavEntry {
  readonly id: string;
  readonly activate: () => void;
}

export interface RequestsContext {
  readonly register: (key: string, entries: readonly RequestNavEntry[]) => () => void;
  readonly fail: (cause: unknown) => void;
  readonly answering: Set<string>;
}

const REQUESTS_CTX = Symbol("requests-ctx");

export function setRequestsContext(ctx: RequestsContext): void {
  setContext(REQUESTS_CTX, ctx);
}

export function getRequestsContext(): RequestsContext {
  return getContext<RequestsContext>(REQUESTS_CTX);
}

export function requestCursorRing(id: string): string {
  if (id !== nav.cursor("requests")) return "";
  return nav.isActive("requests")
    ? "outline-2 outline-offset-2 outline-ring"
    : "outline-2 outline-offset-2 outline-border";
}

export function isRequestCursor(id: string): true | undefined {
  return id === nav.cursor("requests") || undefined;
}

export interface RequestCardAction {
  readonly id: string;
  readonly label: Shown;
  readonly variant?: "default" | "outline" | "ghost" | "secondary";
  readonly icon?: IconName;
  readonly iconClass?: string;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}

export interface RequestOptionPill {
  readonly key: string;
  readonly entryId: string;
  readonly label: string | Shown;
  readonly selected: boolean;
  readonly disabled?: boolean;
  readonly tooltip?: string | undefined;
  readonly onSelect: () => void;
}

export interface RequestSubmitState {
  submitting: boolean;
  error: string | null;
}

export const REQUEST_INPUT_CLASS =
  "h-7 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring";

export function pillNavEntries(pills: readonly RequestOptionPill[]): readonly RequestNavEntry[] {
  return pills.filter((pill) => !pill.disabled).map((pill) => ({ id: pill.entryId, activate: pill.onSelect }));
}

export async function runRequestSubmit(
  state: RequestSubmitState,
  run: () => Promise<unknown>,
  options?: { readonly formatError?: (cause: unknown) => string; readonly onError?: () => void },
): Promise<void> {
  if (state.submitting) return;
  state.submitting = true;
  state.error = null;
  try {
    await run();
  } catch (cause: unknown) {
    options?.onError?.();
    state.error = options?.formatError
      ? options.formatError(cause)
      : cause instanceof Error
        ? cause.message
        : String(cause);
  } finally {
    state.submitting = false;
  }
}

export function onRequestInputKeydown(
  event: KeyboardEvent,
  options: { readonly canSubmit: boolean; readonly onSubmit: () => void; readonly onEscape: () => void },
): void {
  if (event.key === "Escape") {
    event.preventDefault();
    if (event.currentTarget instanceof HTMLElement) event.currentTarget.blur();
    options.onEscape();
  } else if (event.key === "Enter" && options.canSubmit) {
    event.preventDefault();
    options.onSubmit();
  }
}
