/**
 * Everything the UI uses from client-runtime and the protocol, here and in machines.ts (the
 * machine list). When an upstream merge renames or reshapes something, the breakage lands in
 * these two files rather than across components.
 */
import {
  assetUrlStateFromResult,
  createAssetEnvironmentAtoms,
  type AssetUrlState,
} from "@t3tools/client-runtime/state/assets";
import { createOrchestrationEnvironmentAtoms } from "@t3tools/client-runtime/state/orchestration";
import { turnItemDetailRevision, turnItemNeedsDetailFetch } from "@t3tools/client-runtime/work-log/item-detail";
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
  CommandId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  type AssetResource,
  type ChatAttachment,
  type EnvironmentId,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProviderApprovalDecision,
  type RuntimeRequestId,
  type RunId,
  type RuntimeMode,
  type ServerConfig,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { read, registry } from "./atoms.svelte";
import { settle } from "./commands";
import { runtime } from "./runtime";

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
const NO_CONFIG = Atom.make<ServerConfig | null>(null);
const server = createServerEnvironmentAtoms(runtime, { initialConfigValueAtom: () => NO_CONFIG });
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
  if (!turnItemNeedsDetailFetch(item)) return item;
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

export function threadState(id: EnvironmentId, threadId: ThreadId): EnvironmentThreadState {
  const result = read(threads.stateAtom(id, threadId));
  return AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
}

export function pendingRequests(state: EnvironmentThreadState) {
  return Option.match(state.data, {
    onNone: () => ({ approvals: [], userInputs: [] }),
    onSome: derivePendingThreadRequests,
  });
}

export interface QueuedMessage {
  readonly runId: RunId;
  readonly text: string;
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
  }));
}

export function providers(id: EnvironmentId): readonly ServerProvider[] {
  return (read(server.providersValueAtom(id)) ?? []).filter(
    (provider) => provider.enabled && provider.installed && provider.models.length > 0,
  );
}

export function serverConfig(id: EnvironmentId): ServerConfig | null {
  return read(server.configValueAtom(id));
}

const newCommandId = () => CommandId.make(crypto.randomUUID());

type Dispatchable = Parameters<typeof orchestration.v2.dispatchCommand.run>[1]["input"];

function dispatch(id: EnvironmentId, input: Dispatchable) {
  return settle(runAtomCommand(registry, orchestration.v2.dispatchCommand, { environmentId: id, input }));
}

export type MessageSendMode = "start" | "steer" | "queue";

/** Starts a run when idle, steers the active run, or queues after it. */
export function sendMessage(id: EnvironmentId, threadId: ThreadId, text: string, mode: MessageSendMode) {
  return dispatch(id, {
    type: "message.dispatch",
    commandId: newCommandId(),
    threadId,
    messageId: MessageId.make(crypto.randomUUID()),
    text,
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    ...(mode === "steer" ? { deliveryIntent: "steer" as const } : {}),
    dispatchMode: mode === "queue" ? { type: "queue_after_active" } : { type: "start_immediately" },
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

export function answerQuestions(
  id: EnvironmentId,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  answers: Record<string, unknown>,
) {
  return dispatch(id, {
    type: "runtime-request.respond",
    commandId: newCommandId(),
    threadId,
    requestId,
    answers,
  });
}

export async function archiveThread(id: EnvironmentId, threadId: ThreadId) {
  await dispatch(id, { type: "thread.archive", commandId: newCommandId(), threadId });
  registry.refresh(orchestration.archivedShellSnapshot({ environmentId: id, input: {} }));
}

export async function unarchiveThread(id: EnvironmentId, threadId: ThreadId) {
  await dispatch(id, { type: "thread.unarchive", commandId: newCommandId(), threadId });
  registry.refresh(orchestration.archivedShellSnapshot({ environmentId: id, input: {} }));
}

export async function renameThread(id: EnvironmentId, threadId: ThreadId, title: string) {
  const trimmed = title.trim();
  if (!trimmed) return;
  await dispatch(id, { type: "thread.metadata.update", commandId: newCommandId(), threadId, title: trimmed });
  registry.refresh(orchestration.archivedShellSnapshot({ environmentId: id, input: {} }));
}

export async function deleteThread(id: EnvironmentId, threadId: ThreadId) {
  await dispatch(id, { type: "thread.delete", commandId: newCommandId(), threadId });
  registry.refresh(orchestration.archivedShellSnapshot({ environmentId: id, input: {} }));
}

export async function startThread(
  id: EnvironmentId,
  input: {
    projectId: ProjectId;
    modelSelection: ModelSelection;
    runtimeMode: RuntimeMode;
    text: string;
    workspaceStrategy?: OrchestrationV2ThreadLaunchWorkspaceStrategy;
  },
): Promise<ThreadId> {
  const result = await settle(
    runAtomCommand(registry, launchThread, {
      environmentId: id,
      input: {
        commandId: newCommandId(),
        creationSource: "web",
        projectId: input.projectId,
        title: input.text.slice(0, 60).trim() || "New thread",
        generateTitle: true,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        interactionMode: "default",
        workspaceStrategy: input.workspaceStrategy ?? { type: "root" },
        initialMessage: { text: input.text, attachments: [] },
      },
    }),
  );
  return result.threadId;
}
