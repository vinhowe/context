/**
 * Everything the UI uses from client-runtime and the protocol, here and in machines.ts (the
 * machine list). When an upstream merge renames or reshapes something, the breakage lands in
 * these two files rather than across components.
 */
import {
  assetUrlStateFromResult,
  createAssetEnvironmentAtoms,
  resolveAssetUrl,
  type AssetUrlState,
} from "@t3tools/client-runtime/state/assets";
import {
  createAttachmentEnvironmentAtoms,
  deletePendingAttachmentUpload,
} from "@t3tools/client-runtime/state/attachments";
import { createOrchestrationEnvironmentAtoms } from "@t3tools/client-runtime/state/orchestration";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { itemNeedsDetailFetch } from "./itemDetail";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import { createEnvironmentShellAtoms } from "@t3tools/client-runtime/state/shell";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { deriveThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import {
  createEnvironmentThreadStateAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import {
  ChatAttachmentId,
  CommandId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  type AssetResource,
  type AttachmentCreateUploadUrlInput,
  type ChatAttachment,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProviderApprovalDecision,
  type ProviderInteractionMode,
  type RuntimeRequestId,
  type RunId,
  type RuntimeMode,
  type ServerConfig,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { read, registry } from "./atoms.svelte";
import { settle } from "./commands";
import { runtime } from "./runtime";
import { formatQuestionPreview, type AgentQuestionPreview } from "./threadStatus";

export { addProject, folderListing, scratchProject, unarchiveProject, type FolderListing } from "./t3Projects";
export { repoRefs, type VcsRef } from "./vcs";

export {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
export type {
  AssetResource,
  AssetUrlState,
  ChatAttachment,
  EnvironmentId,
  OrchestrationProjectShell as Project,
  OrchestrationV2ProjectedTurnItem as TranscriptItem,
  OrchestrationV2ThreadLaunchWorkspaceStrategy as WorkspaceStrategy,
  OrchestrationV2ThreadShell as ThreadShell,
  ServerProvider,
  ThreadId,
};

const shell = createEnvironmentShellAtoms(runtime);
const threads = createEnvironmentThreadStateAtoms(runtime);
const orchestration = createOrchestrationEnvironmentAtoms(runtime, { shellState: shell.stateValueAtom });
const session = createEnvironmentSessionAtoms(runtime);
const assets = createAssetEnvironmentAtoms(runtime);
const attachmentAtoms = createAttachmentEnvironmentAtoms(runtime);
const NO_CONFIG = Atom.make<ServerConfig | null>(null);
export const server = createServerEnvironmentAtoms(runtime, {
  initialConfigValueAtom: () => NO_CONFIG,
  usageLimitSources: true,
});
const launchThread = createEnvironmentRpcCommand(runtime, {
  label: "lite:launch-thread",
  tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
});

/** Mints and resolves a signed asset URL on `id`'s T3 server (works locally and over SSH). Reactive. */
export function assetUrlState(id: EnvironmentId, resource: AssetResource): AssetUrlState {
  const result = read(assets.createUrl({ environmentId: id, input: { resource } }));
  const conn = Option.getOrUndefined(read(session.preparedConnectionValueAtom(id)));
  return assetUrlStateFromResult(result, conn?.httpBaseUrl ?? null);
}

/**
 * The full item, for a collapsible block the reader opened whose output the snapshot left out.
 * `undefined` while loading; the item from the snapshot when nothing was left out.
 */
export function turnItemDetail(
  id: EnvironmentId,
  threadId: ThreadId,
  item: OrchestrationV2ProjectedTurnItem["item"],
): OrchestrationV2ProjectedTurnItem["item"] | undefined {
  if (!itemNeedsDetailFetch(item)) return item;
  const result = read(
    orchestration.turnItem({
      environmentId: id,
      input: { threadId, itemId: item.id, revision: turnItemDetailRevision(item) },
    }),
  );
  if (AsyncResult.isSuccess(result)) return result.value.item ?? item;
  return AsyncResult.isFailure(result) ? item : undefined;
}

export interface ShellView {
  readonly status: string;
  readonly projects: readonly OrchestrationProjectShell[];
  readonly threads: readonly OrchestrationV2ThreadShell[];
  readonly archivedThreads: readonly OrchestrationV2ThreadShell[];
}

function mergeArchivedThreads(
  active: readonly OrchestrationV2ThreadShell[],
  shellArchived: readonly OrchestrationV2ThreadShell[],
  snapshotArchived: readonly OrchestrationV2ThreadShell[],
): readonly OrchestrationV2ThreadShell[] {
  const activeIds = new Set(active.map((t) => t.id));
  const byId = new Map<ThreadId, OrchestrationV2ThreadShell>();
  for (const thread of shellArchived) {
    if (!activeIds.has(thread.id)) byId.set(thread.id, thread);
  }
  for (const thread of snapshotArchived) {
    if (!activeIds.has(thread.id)) byId.set(thread.id, thread);
  }
  return [...byId.values()];
}

export function shellView(id: EnvironmentId): ShellView {
  if (!id) return { status: "disconnected", projects: [], threads: [], archivedThreads: [] };
  const state = read(shell.stateValueAtom(id));
  const snapshot = Option.getOrUndefined(state.snapshot);
  const threads = snapshot?.threads ?? [];
  const archivedResult = read(orchestration.archivedShellSnapshot({ environmentId: id, input: {} }));
  const archivedSnapshot = AsyncResult.getOrElse(archivedResult, () => null);
  return {
    status: state.status,
    projects: snapshot?.projects ?? [],
    threads,
    archivedThreads: mergeArchivedThreads(threads, snapshot?.archivedThreads ?? [], archivedSnapshot?.threads ?? []),
  };
}

const MAX_PINNED_THREADS = 12;
const pinnedThreads = new Map<string, () => void>();

function pinThreadAtom(id: EnvironmentId, threadId: ThreadId, atom: Atom.Atom<unknown>): void {
  const key = `${id}\0${threadId}`;
  const existing = pinnedThreads.get(key);
  if (existing) {
    pinnedThreads.delete(key);
    pinnedThreads.set(key, existing);
    return;
  }
  pinnedThreads.set(key, registry.mount(atom));
  if (pinnedThreads.size <= MAX_PINNED_THREADS) return;
  const oldest = pinnedThreads.keys().next().value;
  if (oldest === undefined) return;
  pinnedThreads.get(oldest)?.();
  pinnedThreads.delete(oldest);
}

function unpinThreadAtom(id: EnvironmentId, threadId: ThreadId): void {
  const key = `${id}\0${threadId}`;
  pinnedThreads.get(key)?.();
  pinnedThreads.delete(key);
}

export function threadState(id: EnvironmentId, threadId: ThreadId): EnvironmentThreadState {
  if (!id || !threadId) return EMPTY_ENVIRONMENT_THREAD_STATE;
  const atom = threads.stateAtom(id, threadId);
  pinThreadAtom(id, threadId, atom);
  const result = read(atom);
  if (AsyncResult.isFailure(result)) {
    const err = Cause.squash(result.cause);
    const message = err instanceof Error && err.message ? err.message : String(err);
    return { ...EMPTY_ENVIRONMENT_THREAD_STATE, error: Option.some(message) };
  }
  return AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
}

export function pendingRequests(state: EnvironmentThreadState) {
  return Option.match(state.data, {
    onNone: () => ({ approvals: [], userInputs: [] }),
    onSome: derivePendingThreadRequests,
  });
}

/**
 * Reactively peeks at a thread's pending user-input question text without pinning its full
 * transcript into the LRU cache. Only subscribes while `hasPendingQuestion` is true.
 */
export function threadQuestionPreview(
  id: EnvironmentId,
  threadId: ThreadId,
  hasPendingQuestion: boolean,
): AgentQuestionPreview | null {
  if (!hasPendingQuestion || !id || !threadId) return null;
  const result = read(threads.stateAtom(id, threadId));
  const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
  return Option.match(state.data, {
    onNone: () => null,
    onSome: (projection) => formatQuestionPreview(derivePendingThreadRequests(projection).userInputs),
  });
}

export interface QueuedMessage {
  readonly runId: RunId;
  readonly text: string;
  readonly editable?: boolean;
}

export function activeRunId(state: EnvironmentThreadState): RunId | null {
  const projection = Option.getOrUndefined(state.data);
  return projection ? (deriveThreadQueueWorkflowState(projection).activeRun?.id ?? null) : null;
}

export function queuedMessages(state: EnvironmentThreadState): readonly QueuedMessage[] {
  const projection = Option.getOrUndefined(state.data);
  if (!projection) return [];
  return deriveThreadQueueWorkflowState(projection).queuedRuns.map((entry) => ({
    runId: entry.run.id,
    text: entry.text,
    editable: entry.context?.guest === undefined,
  }));
}

export function providers(id: EnvironmentId): readonly ServerProvider[] {
  if (!id) return [];
  return (read(server.providersValueAtom(id)) ?? []).filter(
    (provider) => provider.enabled && provider.installed && provider.models.length > 0,
  );
}

export function serverConfig(id: EnvironmentId): ServerConfig | null {
  return read(server.configValueAtom(id));
}

export const newCommandId = () => CommandId.make(crypto.randomUUID());

type Dispatchable = Parameters<typeof orchestration.v2.dispatchCommand.run>[1]["input"];

export function dispatch(id: EnvironmentId, input: Dispatchable) {
  return settle(runAtomCommand(registry, orchestration.v2.dispatchCommand, { environmentId: id, input }));
}

export type MessageSendMode = "start" | "steer" | "queue";

export interface AttachmentUploadRequest {
  readonly file: File;
  readonly kind: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly signal?: AbortSignal | undefined;
}

function buildUploadInput(req: AttachmentUploadRequest): {
  readonly resolvedKind: "image" | "file";
  readonly mimeType: string;
  readonly payload: AttachmentCreateUploadUrlInput;
} {
  const supportedImage =
    req.kind === "image"
      ? PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find((m) => m === req.mimeType.toLowerCase())
      : undefined;
  if (supportedImage) {
    return {
      resolvedKind: "image",
      mimeType: supportedImage,
      payload: { type: "image", name: req.name, mimeType: supportedImage, sizeBytes: req.file.size },
    };
  }
  const mimeType = req.mimeType.trim() || "application/octet-stream";
  return {
    resolvedKind: "file",
    mimeType,
    payload: { type: "file", name: req.name, mimeType, sizeBytes: req.file.size },
  };
}

/** Deletes an unsent uploaded attachment on `id`'s T3 server (best-effort). */
export function deleteAttachmentUpload(id: EnvironmentId, attachmentId: string): void {
  deletePendingAttachmentUpload({
    registry,
    remove: attachmentAtoms.remove,
    environmentId: id,
    attachmentId,
  });
}

/** Subscribes briefly to `preparedConnectionValueAtom` so stream-backed connections emit even with no asset readers. */
function waitForPreparedConnection(
  id: EnvironmentId,
  signal?: AbortSignal,
): Promise<{ readonly httpBaseUrl: string } | null> {
  const atom = session.preparedConnectionValueAtom(id);
  let unsubscribe: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: { readonly httpBaseUrl: string } | null) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe?.();
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => finish(null);
    if (signal?.aborted) {
      finish(null);
      return;
    }
    unsubscribe = registry.subscribe(atom, (next) => {
      const conn = Option.getOrUndefined(next);
      if (conn) finish(conn);
    });
    const immediate = Option.getOrUndefined(registry.get(atom));
    if (immediate) {
      finish(immediate);
      return;
    }
    timer = setTimeout(() => finish(null), 5_000);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Mints a signed upload slot on `id`'s T3 server and POSTs the raw file bytes. */
export async function uploadAttachment(id: EnvironmentId, req: AttachmentUploadRequest): Promise<ChatAttachment> {
  const { resolvedKind, mimeType, payload } = buildUploadInput(req);
  const minted = await settle(
    runAtomCommand(registry, attachmentAtoms.createUploadUrl, { environmentId: id, input: payload }),
  );
  const conn = await waitForPreparedConnection(id, req.signal);
  const url = conn ? resolveAssetUrl(conn.httpBaseUrl, minted.relativeUrl) : null;
  if (!url) {
    deleteAttachmentUpload(id, minted.attachmentId);
    throw new Error("Environment is not connected.");
  }
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": mimeType },
      body: req.file,
      ...(req.signal ? { signal: req.signal } : {}),
    });
    if (!response.ok) throw new Error(`Upload rejected (${String(response.status)})`);
  } catch (cause) {
    deleteAttachmentUpload(id, minted.attachmentId);
    throw cause;
  }
  return {
    type: resolvedKind,
    id: ChatAttachmentId.make(minted.attachmentId),
    name: req.name,
    mimeType,
    sizeBytes: req.file.size,
  };
}

/** Starts a run when idle, steers the active run, or queues after it. */
export function sendMessage(
  id: EnvironmentId,
  threadId: ThreadId,
  payload: {
    readonly text: string;
    readonly mode: MessageSendMode;
    readonly attachments?: readonly ChatAttachment[] | undefined;
  },
) {
  return dispatch(id, {
    type: "message.dispatch",
    commandId: newCommandId(),
    threadId,
    messageId: MessageId.make(crypto.randomUUID()),
    text: payload.text,
    attachments: [...(payload.attachments ?? [])],
    createdBy: "user",
    creationSource: "web",
    ...(payload.mode === "steer" ? { deliveryIntent: "steer" as const } : {}),
    dispatchMode: payload.mode === "queue" ? { type: "queue_after_active" } : { type: "start_immediately" },
  });
}

export function promoteQueuedToSteer(id: EnvironmentId, threadId: ThreadId, queuedRunId: RunId, targetRunId: RunId) {
  return dispatch(id, {
    type: "queued-message.promote-to-steer",
    commandId: newCommandId(),
    threadId,
    queuedRunId,
    targetRunId,
  });
}

export function cancelQueuedRun(id: EnvironmentId, threadId: ThreadId, runId: RunId) {
  return dispatch(id, { type: "queued-run.cancel", commandId: newCommandId(), threadId, runId });
}

export function interrupt(id: EnvironmentId, threadId: ThreadId, runId: RunId) {
  return dispatch(id, { type: "run.interrupt", commandId: newCommandId(), threadId, runId });
}

export function answerApproval(
  id: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  decision: ProviderApprovalDecision,
) {
  return dispatch(id, {
    type: "runtime-request.respond",
    commandId: newCommandId(),
    threadId,
    requestId,
    decision,
  });
}

export async function archiveThread(id: EnvironmentId, threadId: ThreadId) {
  await dispatch(id, { type: "thread.archive", commandId: newCommandId(), threadId });
  registry.refresh(orchestration.archivedShellSnapshot({ environmentId: id, input: {} }));
}

export async function archiveAgentThread(environmentId: string, threadId: string): Promise<void> {
  await archiveThread(environmentId as EnvironmentId, threadId as ThreadId);
}

export async function unarchiveThread(id: EnvironmentId, threadId: ThreadId) {
  await dispatch(id, { type: "thread.unarchive", commandId: newCommandId(), threadId });
  registry.refresh(orchestration.archivedShellSnapshot({ environmentId: id, input: {} }));
}

export async function unarchiveAgentThread(environmentId: string, threadId: string): Promise<void> {
  await unarchiveThread(environmentId as EnvironmentId, threadId as ThreadId);
}

export async function renameThread(id: EnvironmentId, threadId: ThreadId, title: string) {
  const trimmed = title.trim();
  if (!trimmed) return;
  await dispatch(id, { type: "thread.metadata.update", commandId: newCommandId(), threadId, title: trimmed });
  registry.refresh(orchestration.archivedShellSnapshot({ environmentId: id, input: {} }));
}

export async function renameAgentThread(environmentId: string, threadId: string, title: string): Promise<void> {
  await renameThread(environmentId as EnvironmentId, threadId as ThreadId, title);
}

export async function deleteThread(id: EnvironmentId, threadId: ThreadId) {
  unpinThreadAtom(id, threadId);
  await dispatch(id, { type: "thread.delete", commandId: newCommandId(), threadId });
  registry.refresh(orchestration.archivedShellSnapshot({ environmentId: id, input: {} }));
}

export async function startThread(
  id: EnvironmentId,
  input: {
    projectId: ProjectId;
    modelSelection: ModelSelection;
    runtimeMode: RuntimeMode;
    interactionMode?: ProviderInteractionMode | undefined;
    text: string;
    attachments?: readonly ChatAttachment[] | undefined;
    workspaceStrategy?: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  },
): Promise<ThreadId> {
  const list = [...(input.attachments ?? [])];
  const firstName = list[0]?.name.slice(0, 60).trim() ?? "";
  const fallbackTitle = firstName.length > 0 ? firstName : "New thread";
  const result = await settle(
    runAtomCommand(registry, launchThread, {
      environmentId: id,
      input: {
        commandId: newCommandId(),
        creationSource: "web",
        projectId: input.projectId,
        title: input.text.slice(0, 60).trim() || fallbackTitle,
        generateTitle: true,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: input.interactionMode ?? "default",
        workspaceStrategy: input.workspaceStrategy ?? { type: "root" },
        initialMessage: { text: input.text, attachments: list },
      },
    }),
  );
  return result.threadId;
}
