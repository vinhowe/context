/**
 * Checkpoint summary, rewind-eligibility logic, and reactive rewind confirmation controller.
 */
import { repositoryCheckpointScopeIds, rewindFileRestore } from "@t3tools/client-runtime/state/thread-repositories";
import type {
  CheckpointId,
  CheckpointScopeId,
  EnvironmentId,
  OrchestrationV2Checkpoint,
  OrchestrationV2CheckpointFileSummary,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  RunId,
  ServerProvider,
  ThreadId,
} from "@t3tools/contracts";

import { nav } from "../keys/nav.svelte";
import { copy } from "./copy";
import { revertCheckpoint } from "./t3";

export type CheckpointTurnItem = Extract<OrchestrationV2ProjectedTurnItem["item"], { readonly type: "checkpoint" }>;

export type CheckpointRewindBlockReason =
  "inherited" | "repository_scope" | "unsupported_provider" | "running" | "stale" | "missing";

export interface CheckpointSummary {
  readonly checkpointId: CheckpointId;
  readonly scopeId: CheckpointScopeId;
  readonly files: readonly OrchestrationV2CheckpointFileSummary[];
  readonly fileCount: number;
  readonly additions: number;
  readonly deletions: number;
  readonly status: OrchestrationV2Checkpoint["status"] | "unknown";
  readonly isRepositoryScope: boolean;
}

export interface CheckpointRewindState {
  readonly canRewind: boolean;
  readonly blockReason: CheckpointRewindBlockReason | null;
  readonly canRestoreFiles: boolean;
}

export interface EvaluateCheckpointRewindInput {
  readonly item: CheckpointTurnItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
  readonly projection: Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes"> | undefined;
  readonly worktreePath: string | null;
  readonly runId: RunId | null;
  readonly supportsConversationRollback: boolean;
}

export interface CheckpointRewindContext {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes"> | undefined;
  readonly worktreePath: string | null;
  readonly runId: RunId | null;
  readonly supportsConversationRollback: boolean;
  readonly confirmingId: CheckpointId | null;
  readonly rewindingId: CheckpointId | null;
  readonly errorCheckpointId: CheckpointId | null;
  readonly errorMessage: string | null;
  readonly onRequest: (item: CheckpointTurnItem) => void;
  readonly onCancel: () => void;
  readonly onConfirm: (item: CheckpointTurnItem, restoreFiles: boolean) => void;
}

function findCheckpointRecord(
  item: Pick<CheckpointTurnItem, "checkpointId" | "scopeId">,
  projection: Pick<OrchestrationV2ThreadProjection, "checkpoints"> | undefined,
): OrchestrationV2Checkpoint | undefined {
  return projection?.checkpoints.find(
    (candidate) => candidate.id === item.checkpointId && candidate.scopeId === item.scopeId,
  );
}

function sumDiffTotals(
  files: readonly OrchestrationV2CheckpointFileSummary[],
  totals: CheckpointTurnItem["filesTotal"],
): { readonly fileCount: number; readonly additions: number; readonly deletions: number } {
  if (totals) return { fileCount: totals.count, additions: totals.additions, deletions: totals.deletions };
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { fileCount: files.length, additions, deletions };
}

export function summarizeCheckpointItem(
  item: CheckpointTurnItem,
  projection: Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes"> | undefined,
): CheckpointSummary {
  const record = findCheckpointRecord(item, projection);
  const files = item.filesOmitted === true && record ? record.files : item.files;
  const repoScopes = repositoryCheckpointScopeIds(projection?.checkpointScopes ?? []);
  return {
    checkpointId: item.checkpointId,
    scopeId: item.scopeId,
    files,
    ...sumDiffTotals(files, item.filesTotal),
    status: record?.status ?? "unknown",
    isRepositoryScope: repoScopes.has(item.scopeId),
  };
}

function findBlockReason(
  input: EvaluateCheckpointRewindInput,
  record: OrchestrationV2Checkpoint | undefined,
): CheckpointRewindBlockReason | null {
  if (input.visibility !== "local") return "inherited";
  if (repositoryCheckpointScopeIds(input.projection?.checkpointScopes ?? []).has(input.item.scopeId)) {
    return "repository_scope";
  }
  if (!record) return "missing";
  if (record.status === "stale") return "stale";
  if (!input.supportsConversationRollback) return "unsupported_provider";
  if (input.runId !== null) return "running";
  return null;
}

export function evaluateCheckpointRewind(input: EvaluateCheckpointRewindInput): CheckpointRewindState {
  const record = findCheckpointRecord(input.item, input.projection);
  const blockReason = findBlockReason(input, record);
  if (blockReason !== null) return { canRewind: false, blockReason, canRestoreFiles: false };
  const canRestoreFiles =
    input.worktreePath !== null &&
    input.projection !== undefined &&
    rewindFileRestore({ projection: input.projection, checkpoint: record, taskFolder: null }) !== null;
  return { canRewind: true, blockReason: null, canRestoreFiles };
}

export function providerSupportsRollback(
  providersList: readonly ServerProvider[],
  providerInstanceId: string | undefined,
): boolean {
  if (!providerInstanceId) return true;
  const match = providersList.find((provider) => provider.instanceId === providerInstanceId);
  return match?.supportsConversationRollback !== false;
}

export function checkpointBlockReasonKey(reason: CheckpointRewindBlockReason | null): string | null {
  switch (reason) {
    case "running":
      return "agents.checkpoint.blocked_running";
    case "unsupported_provider":
      return "agents.checkpoint.blocked_unsupported";
    case "stale":
      return "agents.checkpoint.blocked_stale";
    case "inherited":
      return "agents.checkpoint.blocked_inherited";
    case "missing":
    case "repository_scope":
    case null:
      return null;
  }
}

export interface CheckpointRewindEnv {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projection: EvaluateCheckpointRewindInput["projection"];
  readonly worktreePath: string | null;
  readonly runId: RunId | null;
  readonly supportsConversationRollback: boolean;
}

export class CheckpointRewindController {
  confirmingId = $state<CheckpointId | null>(null);
  rewindingId = $state<CheckpointId | null>(null);
  errorCheckpointId = $state<CheckpointId | null>(null);
  errorMessage = $state<string | null>(null);

  reset(): void {
    this.confirmingId = null;
    this.errorCheckpointId = null;
    this.errorMessage = null;
  }

  request(item: CheckpointTurnItem): void {
    if (this.rewindingId !== null) return;
    this.errorCheckpointId = null;
    this.errorMessage = null;
    this.confirmingId = item.checkpointId;
  }

  cancel(): void {
    this.confirmingId = null;
  }

  /** Keyboard entrypoint (`u`): opens confirmation when rewindable, else reports why not. */
  triggerFromKeyboard(
    entry: Pick<OrchestrationV2ProjectedTurnItem, "item" | "visibility"> | undefined,
    env: CheckpointRewindEnv,
  ): void {
    if (entry?.item.type !== "checkpoint") return;
    const state = evaluateCheckpointRewind({
      item: entry.item,
      visibility: entry.visibility,
      projection: env.projection,
      worktreePath: env.worktreePath,
      runId: env.runId,
      supportsConversationRollback: env.supportsConversationRollback,
    });
    if (state.canRewind) {
      this.request(entry.item);
      return;
    }
    const key = checkpointBlockReasonKey(state.blockReason);
    if (key) nav.message = copy(key);
  }

  async confirm(item: CheckpointTurnItem, restoreFiles: boolean, env: CheckpointRewindEnv): Promise<void> {
    if (this.rewindingId !== null) return;
    this.confirmingId = null;
    this.errorCheckpointId = null;
    this.errorMessage = null;
    this.rewindingId = item.checkpointId;
    try {
      await revertCheckpoint(env.environmentId, {
        threadId: env.threadId,
        scopeId: item.scopeId,
        checkpointId: item.checkpointId,
        restoreFiles,
      });
      nav.message = copy(restoreFiles ? "agents.checkpoint.rewound_files" : "agents.checkpoint.rewound");
    } catch (cause: unknown) {
      const error = cause instanceof Error ? cause.message : String(cause);
      this.errorCheckpointId = item.checkpointId;
      this.errorMessage = error;
      nav.message = copy("agents.checkpoint.rewind_failed", { error });
    } finally {
      this.rewindingId = null;
    }
  }

  context(env: CheckpointRewindEnv): CheckpointRewindContext {
    return {
      projection: env.projection,
      worktreePath: env.worktreePath,
      runId: env.runId,
      supportsConversationRollback: env.supportsConversationRollback,
      confirmingId: this.confirmingId,
      rewindingId: this.rewindingId,
      errorCheckpointId: this.errorCheckpointId,
      errorMessage: this.errorMessage,
      onRequest: (item) => this.request(item),
      onCancel: () => this.cancel(),
      onConfirm: (item, restoreFiles) => void this.confirm(item, restoreFiles, env),
    };
  }
}
