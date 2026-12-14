/**
 * Everything the UI uses from client-runtime and the protocol, here and in `t3Providers.ts` /
 * `machines.ts`. When an upstream merge renames or reshapes something, the breakage lands here
 * rather than across components.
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
import { createEnvironmentCatalogAtoms, enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { createFilesystemEnvironmentAtoms } from "@t3tools/client-runtime/state/filesystem";
import type { PendingSubagentRequest } from "@t3tools/client-runtime/state/models";
import { createOrchestrationEnvironmentAtoms } from "@t3tools/client-runtime/state/orchestration";
import {
  createPeerLinkEnvironmentAtoms,
  createThreadHandoffEnvironmentAtoms,
} from "@t3tools/client-runtime/state/peerLinks";
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import { createEnvironmentShellAtoms } from "@t3tools/client-runtime/state/shell";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { deriveThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import {
  createEnvironmentThreadStateAtoms,
  createOlderSettledThreadAtoms,
  createThreadFamilyAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  ThreadHistoryController,
  type EnvironmentThreadState,
  type ThreadHistoryLoadEarlierResult,
} from "@t3tools/client-runtime/state/threads";
import { createVcsEnvironmentAtoms } from "@t3tools/client-runtime/state/vcs";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import {
  ChatAttachmentId,
  CommandId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  ThreadId,
  WS_METHODS,
  type AgentFeedbackAnswerInput,
  type AssetResource,
  type AttachmentCreateUploadUrlInput,
  type ChatAttachment,
  type CheckpointId,
  type CheckpointScopeId,
  type EnvironmentId,
  type FilesystemBrowseEntry,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type OrchestrationV2ThreadShell,
  type PeerLinkRequestAnswerInput,
  type PeerLinkSummary,
  type ProjectEntry,
  type ProviderApprovalDecision,
  type ProviderInstanceId,
  type ProviderInteractionMode,
  type RunId,
  type RuntimeMode,
  type RuntimeRequestId,
  type SecretRequestAnswerInput,
  type ServerConfig,
  type ServerProvider,
  type ThreadHandoffOption,
  type TurnItemId,
  type UserInputAttachments,
  type VcsRef,
} from "@t3tools/contracts";
import { modelSelectionCommandType } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { read, registry } from "./atoms.svelte";
import { itemNeedsDetailFetch } from "./itemDetail";
import { createOlderSettledLoader } from "./olderSettledLoader";
import { runtime } from "./runtime";
import { isListedTopLevelThread, threadNavKey } from "./sidebarSections";
import { deriveSubagentPendingRequests, formatQuestionPreview, type AgentQuestionPreview } from "./threadStatus";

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
  VcsRef,
};

// ── Shared RPC / query primitives ──────────────────────────────────────────────

/** Runs a client-runtime command promise and turns failures into plain Error messages. */
export async function settle<A, E>(result: Promise<AsyncResult.AsyncResult<A, E>>): Promise<A> {
  const settled = await result;
  if (AsyncResult.isSuccess(settled)) return settled.value;
  if (!AsyncResult.isFailure(settled)) throw new Error("The request did not finish.");
  const err = squashAtomCommandFailure(settled);
  const text =
    typeof err === "object" && err !== null
      ? ("detail" in err && typeof err.detail === "string" && err.detail) ||
        ("message" in err && typeof err.message === "string" && err.message) ||
        undefined
      : undefined;
  throw new Error(text ?? String(settled.cause));
}

export function runRpc<I, A, E>(
  cmd: AtomCommand<{ readonly environmentId: EnvironmentId; readonly input: I }, A, E>,
  environmentId: EnvironmentId,
  input: I,
): Promise<A> {
  return settle(runAtomCommand(registry, cmd, { environmentId, input }));
}

export function readQuery<A, E, R>(
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
  map: (value: A) => R,
  fallback: { readonly loading: R; readonly failed: (cause: Cause.Cause<E>) => R },
): R {
  const result = read(atom);
  if (AsyncResult.isSuccess(result)) return map(result.value);
  return AsyncResult.isFailure(result) ? fallback.failed(result.cause) : fallback.loading;
}

export const newCommandId = () => CommandId.make(crypto.randomUUID());

// ── Atoms & RPC commands ───────────────────────────────────────────────────────

const catalog = createEnvironmentCatalogAtoms(runtime);
const shell = createEnvironmentShellAtoms(runtime);
const threadFamilies = createThreadFamilyAtoms(runtime, shell.stateAtom);
const olderSettled = createOlderSettledThreadAtoms(runtime, shell.stateAtom);
const olderSettledLoader = createOlderSettledLoader({ registry, olderSettled, threadFamilies });
const threads = createEnvironmentThreadStateAtoms(runtime);
const orchestration = createOrchestrationEnvironmentAtoms(runtime, { shellState: shell.stateValueAtom });
const session = createEnvironmentSessionAtoms(runtime);
const assets = createAssetEnvironmentAtoms(runtime);
const attachmentAtoms = createAttachmentEnvironmentAtoms(runtime);
const filesystem = createFilesystemEnvironmentAtoms(runtime);
const peerLinks = createPeerLinkEnvironmentAtoms(runtime);
const threadHandoff = createThreadHandoffEnvironmentAtoms(runtime);
const vcs = createVcsEnvironmentAtoms(runtime);

const NO_CONFIG = Atom.make<ServerConfig | null>(null);
export const server = createServerEnvironmentAtoms(runtime, {
  initialConfigValueAtom: () => NO_CONFIG,
  usageLimitSources: true,
});
const launchThread = createEnvironmentRpcCommand(runtime, {
  label: "lite:launch-thread",
  tag: ORCHESTRATION_V2_WS_METHODS.launchThread,
});
const mutateProject = createEnvironmentRpcCommand(runtime, {
  label: "lite:mutate-project",
  tag: WS_METHODS.projectsMutate,
});
const ensureScratch = createEnvironmentRpcCommand(runtime, {
  label: "lite:ensure-scratch",
  tag: WS_METHODS.projectsEnsureScratch,
});
const searchEntries = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "lite:projects:search-entries",
  tag: WS_METHODS.projectsSearchEntries,
  staleTimeMs: 15_000,
});
const secretAnswerCommand = createEnvironmentRpcCommand(runtime, {
  label: "lite:secrets:answer-request",
  tag: WS_METHODS.secretsAnswerRequest,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => JSON.stringify([environmentId, input.threadId, input.turnItemId]),
  },
});
const feedbackAnswerCommand = createEnvironmentRpcCommand(runtime, {
  label: "lite:agent-feedback:answer-request",
  tag: WS_METHODS.agentFeedbackAnswerRequest,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => JSON.stringify([environmentId, input.threadId, input.turnItemId]),
  },
});
const loadEarlierCommand = createEnvironmentCommand(runtime, {
  label: "lite:load-earlier-history",
  execute: (input: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }) =>
    Effect.gen(function* () {
      const controller = yield* Effect.serviceOption(ThreadHistoryController.ThreadHistoryController);
      if (Option.isNone(controller)) return { _tag: "noop" } satisfies ThreadHistoryLoadEarlierResult;
      return yield* controller.value.loadEarlier(input.environmentId, input.threadId);
    }),
  concurrency: {
    mode: "serial",
    key: ({ environmentId, input }) => `history:${JSON.stringify([environmentId, input.threadId])}`,
  },
});

type Dispatchable = Parameters<typeof orchestration.v2.dispatchCommand.run>[1]["input"];
export const dispatch = (id: EnvironmentId, input: Dispatchable) => runRpc(orchestration.v2.dispatchCommand, id, input);

// ── Assets, shell, thread state, and provider queries ──────────────────────────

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
  return readQuery(
    orchestration.turnItem({
      environmentId: id,
      input: { threadId, itemId: item.id, revision: turnItemDetailRevision(item) },
    }),
    (value) => value.item ?? item,
    { loading: undefined, failed: () => item },
  );
}

export interface ShellView {
  readonly status: string;
  readonly projects: readonly OrchestrationProjectShell[];
  /** Listed top-level active threads only (subagents, side chats, workflow steps, listed-parent delegated tasks, and departed handoff copies are pre-filtered out). */
  readonly threads: readonly OrchestrationV2ThreadShell[];
  /** Listed top-level archived threads only. */
  readonly archivedThreads: readonly OrchestrationV2ThreadShell[];
  /** Pending approval/input requests rolled up from hidden subagent threads onto their parent thread id. */
  readonly subagentPendingRequests: ReadonlyMap<ThreadId, PendingSubagentRequest>;
}

const EMPTY_SUBAGENT_REQUESTS: ReadonlyMap<ThreadId, PendingSubagentRequest> = new Map();

function mergeArchivedThreads(
  active: readonly OrchestrationV2ThreadShell[],
  shellArchived: readonly OrchestrationV2ThreadShell[],
  snapshotArchived: readonly OrchestrationV2ThreadShell[],
): readonly OrchestrationV2ThreadShell[] {
  const activeIds = new Set(active.map((t) => t.id));
  const byId = new Map<ThreadId, OrchestrationV2ThreadShell>();
  for (const thread of [...shellArchived, ...snapshotArchived]) {
    if (!activeIds.has(thread.id)) byId.set(thread.id, thread);
  }
  return [...byId.values()];
}

function readRawShellSnapshot(id: EnvironmentId): {
  readonly status: string;
  readonly projects: readonly OrchestrationProjectShell[];
  readonly active: readonly OrchestrationV2ThreadShell[];
  readonly archived: readonly OrchestrationV2ThreadShell[];
} {
  olderSettledLoader.ensureMounted(id);
  const state = read(shell.stateValueAtom(id));
  const snapshot = read(threadFamilies.snapshotAtom(id)) ?? Option.getOrUndefined(state.snapshot);
  const active = snapshot?.threads ?? [];
  const archivedSnapshot = AsyncResult.getOrElse(
    read(orchestration.archivedShellSnapshot({ environmentId: id, input: {} })),
    () => null,
  );
  return {
    status: state.status,
    projects: snapshot?.projects ?? [],
    active,
    archived: mergeArchivedThreads(active, snapshot?.archivedThreads ?? [], archivedSnapshot?.threads ?? []),
  };
}

function knownActiveThreadKeysAcrossEnvironments(primaryId: EnvironmentId): ReadonlySet<string> {
  const envIds = new Set<EnvironmentId>(enabledEnvironmentIds(read(catalog.catalogValueAtom)));
  envIds.add(primaryId);
  const keys = new Set<string>();
  for (const envId of envIds) {
    const snapshot =
      read(threadFamilies.snapshotAtom(envId)) ?? Option.getOrUndefined(read(shell.stateValueAtom(envId)).snapshot);
    for (const thread of snapshot?.threads ?? []) {
      if (!thread.archivedAt) keys.add(threadNavKey(envId, thread.id));
    }
  }
  return keys;
}

/**
 * Canonical top-level shell view for an environment. Every consumer iterating `shellView(id).threads`
 * automatically excludes unlisted child threads (subagents, side chats, workflow steps, listed-parent
 * delegated tasks, and departed handoff copies); subagent request rollups are pre-derived from the
 * raw active threads before filtering.
 */
export function shellView(id: EnvironmentId): ShellView {
  if (!id) {
    return {
      status: "disconnected",
      projects: [],
      threads: [],
      archivedThreads: [],
      subagentPendingRequests: EMPTY_SUBAGENT_REQUESTS,
    };
  }
  const raw = readRawShellSnapshot(id);
  const knownActiveKeys = knownActiveThreadKeysAcrossEnvironments(id);
  return {
    status: raw.status,
    projects: raw.projects,
    threads: raw.active.filter((thread) => isListedTopLevelThread(thread, knownActiveKeys)),
    archivedThreads: raw.archived.filter((thread) => isListedTopLevelThread(thread, knownActiveKeys)),
    subagentPendingRequests: deriveSubagentPendingRequests(raw.active),
  };
}

/**
 * Explicit raw lookup by id (including unlisted subagents, side chats, workflow steps, and delegated
 * children). Use ONLY when rendering or acting on a specific opened thread id — never to list threads.
 */
export function rawThreadById(id: EnvironmentId, threadId: ThreadId): OrchestrationV2ThreadShell | undefined {
  if (!id || !threadId) return undefined;
  const raw = readRawShellSnapshot(id);
  return raw.active.find((t) => t.id === threadId) ?? raw.archived.find((t) => t.id === threadId);
}

/** Keys (`envId/threadId`) of threads on `id` excluded from `shellView(id)` because they are unlisted children or moved copies. */
export function unlistedThreadKeys(id: EnvironmentId): ReadonlySet<string> {
  if (!id) return new Set();
  const raw = readRawShellSnapshot(id);
  const knownActiveKeys = knownActiveThreadKeysAcrossEnvironments(id);
  const out = new Set<string>();
  for (const thread of raw.active) {
    if (!isListedTopLevelThread(thread, knownActiveKeys)) out.add(threadNavKey(id, thread.id));
  }
  for (const thread of raw.archived) {
    if (!isListedTopLevelThread(thread, knownActiveKeys)) out.add(threadNavKey(id, thread.id));
  }
  return out;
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
  return readQuery(atom, (value) => value, {
    loading: EMPTY_ENVIRONMENT_THREAD_STATE,
    failed: (cause) => {
      const err = Cause.squash(cause);
      const message = err instanceof Error && err.message ? err.message : String(err);
      return { ...EMPTY_ENVIRONMENT_THREAD_STATE, error: Option.some(message) };
    },
  });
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

// ── Projects, filesystem, and VCS ──────────────────────────────────────────────

export interface FolderListing {
  readonly directory: string | null;
  readonly entries: readonly FilesystemBrowseEntry[];
  readonly status: "loading" | "ready" | "failed";
}

const EMPTY_LISTING: FolderListing = { directory: null, entries: [], status: "loading" };

export function folderListing(id: EnvironmentId, directoryPath: string): FolderListing {
  return readQuery(
    filesystem.browse({ environmentId: id, input: { partialPath: directoryPath } }),
    (value) => ({ directory: value.parentPath, entries: value.entries, status: "ready" }),
    { loading: EMPTY_LISTING, failed: () => ({ ...EMPTY_LISTING, status: "failed" }) },
  );
}

export async function addProject(
  id: EnvironmentId,
  input: { workspaceRoot: string; title: string },
): Promise<ProjectId> {
  const projectId = ProjectId.make(crypto.randomUUID());
  await runRpc(mutateProject, id, {
    type: "project.create",
    commandId: newCommandId(),
    projectId,
    title: input.title,
    workspaceRoot: input.workspaceRoot,
    createWorkspaceRootIfMissing: true,
    defaultModelSelection: null,
  });
  return projectId;
}

export function unarchiveProject(id: EnvironmentId, projectId: ProjectId) {
  return runRpc(mutateProject, id, { type: "project.update", commandId: newCommandId(), projectId, archived: false });
}

export async function scratchProject(id: EnvironmentId): Promise<ProjectId> {
  return (await runRpc(ensureScratch, id, {})).projectId;
}

export interface WorkspaceEntrySearchResult {
  readonly status: "loading" | "ready" | "failed";
  readonly entries: readonly ProjectEntry[];
  readonly truncated: boolean;
}

const EMPTY_SEARCH: WorkspaceEntrySearchResult = { status: "loading", entries: [], truncated: false };

export function searchWorkspaceEntries(
  id: EnvironmentId,
  cwd: string,
  query: string,
  limit = 20,
): WorkspaceEntrySearchResult {
  return readQuery(
    searchEntries({ environmentId: id, input: { cwd, query: query.trim(), limit } }),
    (value) => ({ status: "ready", entries: value.entries, truncated: value.truncated }),
    { loading: EMPTY_SEARCH, failed: () => ({ ...EMPTY_SEARCH, status: "failed" }) },
  );
}

export interface RepoRefs {
  readonly status: "loading" | "ready" | "failed";
  readonly isRepo: boolean;
  readonly hasPrimaryRemote: boolean;
  readonly refs: readonly VcsRef[];
}

const EMPTY_REFS: RepoRefs = { status: "loading", isRepo: false, hasPrimaryRemote: false, refs: [] };

export function repoRefs(id: EnvironmentId, cwd: string): RepoRefs {
  return readQuery(
    vcs.listRefs({ environmentId: id, input: { cwd, limit: 100 } }),
    (value) => ({ status: "ready", isRepo: value.isRepo, hasPrimaryRemote: value.hasPrimaryRemote, refs: value.refs }),
    { loading: EMPTY_REFS, failed: () => ({ ...EMPTY_REFS, status: "failed" }) },
  );
}

// ── Attachments ────────────────────────────────────────────────────────────────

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
  deletePendingAttachmentUpload({ registry, remove: attachmentAtoms.remove, environmentId: id, attachmentId });
}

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

export async function uploadAttachment(id: EnvironmentId, req: AttachmentUploadRequest): Promise<ChatAttachment> {
  const { resolvedKind, mimeType, payload } = buildUploadInput(req);
  const minted = await runRpc(attachmentAtoms.createUploadUrl, id, payload);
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

// ── Thread messaging, lifecycle, controls, checkpoints, and history ────────────

export type MessageSendMode = "start" | "steer" | "queue";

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

export function editQueuedRun(id: EnvironmentId, threadId: ThreadId, runId: RunId, text: string) {
  return dispatch(id, { type: "queued-run.edit", commandId: newCommandId(), threadId, runId, text });
}

export function reorderQueuedRun(id: EnvironmentId, threadId: ThreadId, runId: RunId, beforeRunId: RunId | null) {
  return dispatch(id, { type: "queued-run.reorder", commandId: newCommandId(), threadId, runId, beforeRunId });
}

export function interrupt(id: EnvironmentId, threadId: ThreadId, runId: RunId) {
  return dispatch(id, { type: "run.interrupt", commandId: newCommandId(), threadId, runId });
}

export function setThreadModelSelection(
  id: EnvironmentId,
  threadId: ThreadId,
  currentInstanceId: ProviderInstanceId,
  modelSelection: ModelSelection,
) {
  const type = modelSelectionCommandType(currentInstanceId, modelSelection);
  return dispatch(id, { type, commandId: newCommandId(), threadId, modelSelection });
}

export function setThreadRuntimeMode(id: EnvironmentId, threadId: ThreadId, runtimeMode: RuntimeMode) {
  return dispatch(id, { type: "thread.runtime-mode.set", commandId: newCommandId(), threadId, runtimeMode });
}

export function setThreadInteractionMode(
  id: EnvironmentId,
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode,
) {
  return dispatch(id, { type: "thread.interaction-mode.set", commandId: newCommandId(), threadId, interactionMode });
}

const refreshArchived = (id: EnvironmentId) =>
  registry.refresh(orchestration.archivedShellSnapshot({ environmentId: id, input: {} }));

export async function archiveThread(id: EnvironmentId, threadId: ThreadId) {
  await dispatch(id, { type: "thread.archive", commandId: newCommandId(), threadId });
  refreshArchived(id);
}

export async function archiveAgentThread(environmentId: string, threadId: string): Promise<void> {
  await archiveThread(environmentId as EnvironmentId, threadId as ThreadId);
}

export async function unarchiveThread(id: EnvironmentId, threadId: ThreadId) {
  await dispatch(id, { type: "thread.unarchive", commandId: newCommandId(), threadId });
  refreshArchived(id);
}

export async function unarchiveAgentThread(environmentId: string, threadId: string): Promise<void> {
  await unarchiveThread(environmentId as EnvironmentId, threadId as ThreadId);
}

export async function renameThread(id: EnvironmentId, threadId: ThreadId, title: string) {
  const trimmed = title.trim();
  if (!trimmed) return;
  await dispatch(id, { type: "thread.metadata.update", commandId: newCommandId(), threadId, title: trimmed });
  refreshArchived(id);
}

export async function renameAgentThread(environmentId: string, threadId: string, title: string): Promise<void> {
  await renameThread(environmentId as EnvironmentId, threadId as ThreadId, title);
}

export async function deleteThread(id: EnvironmentId, threadId: ThreadId) {
  unpinThreadAtom(id, threadId);
  await dispatch(id, { type: "thread.delete", commandId: newCommandId(), threadId });
  refreshArchived(id);
}

export function revertCheckpoint(
  id: EnvironmentId,
  input: {
    readonly threadId: ThreadId;
    readonly scopeId: CheckpointScopeId;
    readonly checkpointId: CheckpointId;
    readonly restoreFiles: boolean;
  },
) {
  return dispatch(id, { type: "checkpoint.rollback", commandId: newCommandId(), ...input });
}

export function loadEarlierHistory(id: EnvironmentId, threadId: ThreadId): Promise<ThreadHistoryLoadEarlierResult> {
  return runRpc(loadEarlierCommand, id, { environmentId: id, threadId });
}

/** Switches out of plan mode if needed and dispatches a proposed-plan prompt turn. */
export async function executeProposedPlan(
  id: EnvironmentId,
  input: { readonly threadId: ThreadId; readonly text: string; readonly interactionMode: ProviderInteractionMode },
) {
  if (input.interactionMode === "plan") {
    await setThreadInteractionMode(id, input.threadId, "default");
  }
  return sendMessage(id, input.threadId, { text: input.text, mode: "start" });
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
  // Upstream T3 claims pending uploaded attachments into the thread's folder before launch,
  // which requires a client-supplied `threadId` on `launchThread` (matching T3 web's `newThreadId()`).
  const result = await runRpc(launchThread, id, {
    commandId: newCommandId(),
    threadId: ThreadId.make(crypto.randomUUID()),
    creationSource: "web",
    projectId: input.projectId,
    title: input.text.slice(0, 60).trim() || (firstName.length > 0 ? firstName : "New thread"),
    generateTitle: true,
    modelSelection: input.modelSelection,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode ?? "default",
    workspaceStrategy: input.workspaceStrategy ?? { type: "root" },
    initialMessage: { messageId: MessageId.make(crypto.randomUUID()), text: input.text, attachments: list },
  });
  return result.threadId;
}

// ── Interactive request cards ──────────────────────────────────────────────────

export function answerApproval(
  id: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  decision: ProviderApprovalDecision,
) {
  return dispatch(id, { type: "runtime-request.respond", commandId: newCommandId(), threadId, requestId, decision });
}

export function answerUserInput(
  id: EnvironmentId,
  payload: {
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId;
    readonly answers: Record<string, unknown>;
    readonly attachmentsByQuestionId?: UserInputAttachments | undefined;
  },
) {
  return dispatch(id, {
    type: "runtime-request.respond",
    commandId: newCommandId(),
    threadId: payload.threadId,
    requestId: payload.requestId,
    answers: payload.answers,
    ...(payload.attachmentsByQuestionId ? { attachmentsByQuestionId: payload.attachmentsByQuestionId } : {}),
  });
}

export function answerSecretRequest(id: EnvironmentId, input: SecretRequestAnswerInput) {
  return runRpc(secretAnswerCommand, id, input);
}

export function answerFeedbackRequest(id: EnvironmentId, input: AgentFeedbackAnswerInput) {
  return runRpc(feedbackAnswerCommand, id, input);
}

export function answerLinkRequest(id: EnvironmentId, input: PeerLinkRequestAnswerInput) {
  return runRpc(peerLinks.answerRequest, id, input);
}

export function environmentPeerLinks(id: EnvironmentId): readonly PeerLinkSummary[] {
  return readQuery(peerLinks.list({ environmentId: id, input: {} }), (value) => value.links, {
    loading: [],
    failed: () => [],
  });
}

export interface HandoffOptionsState {
  readonly status: "loading" | "ready" | "failed";
  readonly options: readonly ThreadHandoffOption[];
  readonly error: string | null;
}

const LOADING_HANDOFF: HandoffOptionsState = { status: "loading", options: [], error: null };

export function threadHandoffOptions(id: EnvironmentId, threadId: ThreadId): HandoffOptionsState {
  return readQuery(
    threadHandoff.options({ environmentId: id, input: { threadId } }),
    (value) => ({ status: "ready", options: value.options, error: null }),
    { loading: LOADING_HANDOFF, failed: (cause) => ({ status: "failed", options: [], error: String(cause) }) },
  );
}

export function startThreadHandoff(
  id: EnvironmentId,
  input: {
    readonly threadId: ThreadId;
    readonly targetEnvironmentId: EnvironmentId;
    readonly turnItemId: TurnItemId;
    readonly projectId?: ProjectId | undefined;
  },
) {
  return runRpc(threadHandoff.start, id, {
    threadId: input.threadId,
    environmentId: input.targetEnvironmentId,
    turnItemId: input.turnItemId,
    ...(input.projectId ? { projectId: input.projectId } : {}),
  });
}

export function cancelThreadHandoff(id: EnvironmentId, threadId: ThreadId, turnItemId: TurnItemId) {
  return runRpc(threadHandoff.cancel, id, { threadId, turnItemId });
}
