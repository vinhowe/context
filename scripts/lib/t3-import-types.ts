// Shared types, path filtering, message bounding, and deterministic T3 v2 ID derivation
// for native-resumable Claude Code and Codex Desktop migrations.
import { createHash } from "node:crypto";

const DEFAULT_MAX_IMPORTED_MESSAGES = 200;
const DEFAULT_MAX_CHARS_PER_MESSAGE = 128_000;

export type NativeDriver = "claudeAgent" | "codex";

export interface NativeImportedMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

export interface NativeImportThreadSpec {
  readonly driver: NativeDriver;
  readonly providerInstanceId: NativeDriver;
  readonly nativeSessionId: string;
  readonly workspaceRoot: string;
  readonly projectTitle?: string | undefined;
  readonly title: string;
  readonly model: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly pinnedAt: string | null;
  readonly messages: readonly NativeImportedMessage[];
}

export interface NativeImportResult {
  readonly threadId: string;
  readonly nativeSessionId: string;
  readonly projectId: string;
  readonly status: "imported" | "replaced" | "skipped-exists" | "skipped-owned" | "skipped-has-runs" | "skipped-empty";
  readonly messageCount: number;
  readonly omittedCount: number;
}

export interface BoundedMessagesResult {
  readonly messages: readonly NativeImportedMessage[];
  readonly omittedCount: number;
}

export function normalizeWorkspaceRoot(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.length <= 1 ? trimmed : trimmed.replace(/\/+$/u, "");
}

const SCRATCHPAD_SUBSTRINGS = ["/scratch-workspaces/", "/.t3/scratch", "/scratchpad/", "/Documents/Codex/"] as const;

/** Whether a directory path is an ephemeral scratchpad / temp folder that should be skipped. */
export function isScratchpadPath(raw: string | null | undefined): boolean {
  if (!raw) return true;
  const normalized = raw.replaceAll("\\", "/");
  if (normalized.startsWith("/tmp/") || normalized.startsWith("/private/tmp/")) return true;
  return SCRATCHPAD_SUBSTRINGS.some((token) => normalized.includes(token));
}

/** Matches `AgentSessionImporter.ts:230` (`import:<providerInstanceId>:<providerSessionId>`). */
export function nativeImportThreadId(providerInstanceId: NativeDriver, nativeSessionId: string): string {
  return `import:${providerInstanceId}:${nativeSessionId}`;
}

/** Matches `IdAllocator.derive.providerThread` in `vendor/t3code/packages/provider-core`. */
export function deriveNativeProviderThreadId(
  driver: NativeDriver,
  providerInstanceId: NativeDriver,
  nativeSessionId: string,
): string {
  return [
    "provider-thread",
    "provider",
    encodeURIComponent(driver),
    "provider-instance",
    encodeURIComponent(providerInstanceId),
    "native-thread",
    encodeURIComponent(nativeSessionId),
  ].join(":");
}

export function deterministicProjectId(workspaceRoot: string): string {
  const hex = createHash("sha256").update(`t3-project:${workspaceRoot}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function truncateMessageText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n[Truncated during import; full message remains in the native session.]`;
}

export const NATIVE_IMPORT_EVENT_PREFIX = "agent-session-import:v2";

const DEFAULT_MAX_TITLE_CHARS = 120;

/** Normalizes multi-line or overly long native titles (e.g. raw Codex first prompts) into a single sidebar line. */
export function sanitizeThreadTitle(raw: string, fallback = "Untitled thread"): string {
  const firstLine = raw
    .split(/\r?\n/u)
    .map((line) => line.replace(/^#+\s*/u, "").trim())
    .find((line) => line.length > 0);
  if (!firstLine) return fallback;
  const collapsed = firstLine.replace(/\s+/gu, " ");
  if (collapsed.length <= DEFAULT_MAX_TITLE_CHARS) return collapsed;
  return `${collapsed.slice(0, DEFAULT_MAX_TITLE_CHARS - 3).trimEnd()}...`;
}

export function buildAppThreadPayload(
  spec: NativeImportThreadSpec,
  threadId: string,
  projectId: string,
  providerThreadId: string,
): Record<string, unknown> {
  return {
    createdBy: "system",
    creationSource: "server",
    id: threadId,
    projectId,
    title: sanitizeThreadTitle(spec.title),
    providerInstanceId: spec.providerInstanceId,
    modelSelection: { instanceId: spec.providerInstanceId, model: spec.model },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: spec.branch,
    worktreePath: spec.worktreePath,
    linkedPullRequest: null,
    pullRequests: [],
    branchPullRequest: null,
    activeProviderThreadId: providerThreadId,
    historyOrigin: "v1_import",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: spec.createdAt,
    updatedAt: spec.updatedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: spec.pinnedAt,
    pinOrderKey: null,
    activeOrderKey: null,
    lastVisitedAt: spec.updatedAt,
    titleRegeneration: null,
    titleRenamed: true,
    deletedAt: null,
  };
}

export function buildProviderThreadPayload(
  spec: NativeImportThreadSpec,
  threadId: string,
  providerThreadId: string,
): Record<string, unknown> {
  return {
    id: providerThreadId,
    driver: spec.driver,
    providerInstanceId: spec.providerInstanceId,
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver: spec.driver, nativeId: spec.nativeSessionId, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: null,
    nativeMetadata: { title: sanitizeThreadTitle(spec.title) },
    goal: null,
    createdAt: spec.createdAt,
    updatedAt: spec.updatedAt,
  };
}

export function buildTruncatedNoticePayload(
  threadId: string,
  turnItemId: string,
  at: string,
  omittedCount: number,
): string {
  const noun = omittedCount === 1 ? "message was" : "messages were";
  return JSON.stringify({
    id: turnItemId,
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
    type: "system_notice",
    message: `${omittedCount} earlier ${noun} not imported. This thread keeps the first user message and the most recent history. The original session transcript is unchanged.`,
  });
}

export function buildTurnItemPayload(
  threadId: string,
  turnItemId: string,
  ordinal: number,
  msg: NativeImportedMessage,
): { readonly type: string; readonly payloadJson: string } {
  const messageId = `${threadId}:${String(ordinal - 1).padStart(6, "0")}`;
  const common = {
    id: turnItemId,
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: null,
    startedAt: msg.createdAt,
    completedAt: msg.createdAt,
    updatedAt: msg.createdAt,
  };
  if (msg.role === "user") {
    return {
      type: "user_message",
      payloadJson: JSON.stringify({
        ...common,
        createdBy: "user",
        creationSource: "server",
        type: "user_message",
        messageId,
        inputIntent: "turn_start",
        text: msg.text,
        attachments: [],
      }),
    };
  }
  return {
    type: "assistant_message",
    payloadJson: JSON.stringify({ ...common, type: "assistant_message", messageId, text: msg.text, streaming: false }),
  };
}

/** Keeps the first user message plus the most recent messages so giant JSONLs never bloat SQLite. */
export function boundImportedMessages(
  messages: readonly NativeImportedMessage[],
  maxMessages = DEFAULT_MAX_IMPORTED_MESSAGES,
  maxCharsPerMessage = DEFAULT_MAX_CHARS_PER_MESSAGE,
): BoundedMessagesResult {
  const sanitized = messages
    .filter((msg) => msg.text.trim().length > 0)
    .map((msg) => ({ ...msg, text: truncateMessageText(msg.text.trim(), maxCharsPerMessage) }));
  if (sanitized.length <= maxMessages) return { messages: sanitized, omittedCount: 0 };

  const firstUserIdx = sanitized.findIndex((msg) => msg.role === "user");
  const tailStart = Math.max(0, sanitized.length - (firstUserIdx >= 0 ? maxMessages - 1 : maxMessages));
  if (firstUserIdx < 0 || firstUserIdx >= tailStart) {
    return { messages: sanitized.slice(sanitized.length - maxMessages), omittedCount: sanitized.length - maxMessages };
  }
  const firstUser = sanitized[firstUserIdx];
  const kept = firstUser ? [firstUser, ...sanitized.slice(tailStart)] : sanitized.slice(tailStart);
  return { messages: kept, omittedCount: sanitized.length - kept.length };
}
