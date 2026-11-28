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
import { createFilesystemEnvironmentAtoms } from "@t3tools/client-runtime/state/filesystem";
import { createOrchestrationEnvironmentAtoms } from "@t3tools/client-runtime/state/orchestration";
import { turnItemDetailRevision, turnItemNeedsDetailFetch } from "@t3tools/client-runtime/work-log/item-detail";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import { createEnvironmentShellAtoms } from "@t3tools/client-runtime/state/shell";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import {
  createEnvironmentThreadStateAtoms,
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import {
  CommandId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  WS_METHODS,
  type AssetResource,
  type ChatAttachment,
  type EnvironmentId,
  type FilesystemBrowseEntry,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadShell,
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
const filesystem = createFilesystemEnvironmentAtoms(runtime);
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

export function activeRunId(state: EnvironmentThreadState): RunId | null {
  const projection = Option.getOrUndefined(state.data);
  const run = projection?.runs.findLast((candidate) =>
    ["preparing", "queued", "starting", "running", "waiting"].includes(candidate.status),
  );
  return run?.id ?? null;
}

export function providers(id: EnvironmentId): readonly ServerProvider[] {
  return (read(server.providersValueAtom(id)) ?? []).filter(
    (provider) => provider.enabled && provider.installed && provider.models.length > 0,
  );
}

export function serverConfig(id: EnvironmentId): ServerConfig | null {
  return read(server.configValueAtom(id));
}

export interface FolderListing {
  /** The folder listed, as an absolute path on the server; null until it answers. */
  readonly directory: string | null;
  readonly entries: readonly FilesystemBrowseEntry[];
  readonly status: "loading" | "ready" | "failed";
}

/** The subfolders of `directoryPath` (`~/`, `/srv/`), listed by the server. Reactive. */
export function folderListing(id: EnvironmentId, directoryPath: string): FolderListing {
  const result = read(filesystem.browse({ environmentId: id, input: { partialPath: directoryPath } }));
  if (AsyncResult.isSuccess(result)) {
    return { directory: result.value.parentPath, entries: result.value.entries, status: "ready" };
  }
  return {
    directory: null,
    entries: [],
    status: AsyncResult.isFailure(result) ? "failed" : "loading",
  };
}

const newCommandId = () => CommandId.make(crypto.randomUUID());

type Dispatchable = Parameters<typeof orchestration.v2.dispatchCommand.run>[1]["input"];

function dispatch(id: EnvironmentId, input: Dispatchable) {
  return settle(runAtomCommand(registry, orchestration.v2.dispatchCommand, { environmentId: id, input }));
}

/** While a run is active the message waits for it; otherwise it starts a run now. */
export function sendMessage(id: EnvironmentId, threadId: ThreadId, text: string, activeRun: RunId | null) {
  return dispatch(id, {
    type: "message.dispatch",
    commandId: newCommandId(),
    threadId,
    messageId: MessageId.make(crypto.randomUUID()),
    text,
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    dispatchMode: activeRun === null ? { type: "start_immediately" } : { type: "queue_after_active" },
  });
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

export async function startThread(
  id: EnvironmentId,
  input: {
    projectId: ProjectId;
    modelSelection: ModelSelection;
    runtimeMode: RuntimeMode;
    text: string;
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
        workspaceStrategy: { type: "root" },
        initialMessage: { text: input.text, attachments: [] },
      },
    }),
  );
  return result.threadId;
}

/** Adds a folder as a project, creating the folder if it is missing, as the full app does. */
export async function addProject(
  id: EnvironmentId,
  input: { workspaceRoot: string; title: string },
): Promise<ProjectId> {
  const projectId = ProjectId.make(crypto.randomUUID());
  await settle(
    runAtomCommand(registry, mutateProject, {
      environmentId: id,
      input: {
        type: "project.create",
        commandId: newCommandId(),
        projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    }),
  );
  return projectId;
}

export function unarchiveProject(id: EnvironmentId, projectId: ProjectId) {
  return settle(
    runAtomCommand(registry, mutateProject, {
      environmentId: id,
      input: { type: "project.update", commandId: newCommandId(), projectId, archived: false },
    }),
  );
}

/** The server's Scratch project, for a thread with no project; created on first use. */
export async function scratchProject(id: EnvironmentId): Promise<ProjectId> {
  const result = await settle(runAtomCommand(registry, ensureScratch, { environmentId: id, input: {} }));
  return result.projectId;
}
