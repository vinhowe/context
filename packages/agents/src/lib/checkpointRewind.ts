/**
 * Pure checkpoint summary and rewind-eligibility logic for `CheckpointItem.svelte` and `Thread.svelte`.
 */
import { repositoryCheckpointScopeIds, rewindFileRestore } from "@t3tools/client-runtime/state/thread-repositories";
import type {
  CheckpointId,
  CheckpointScopeId,
  OrchestrationV2Checkpoint,
  OrchestrationV2CheckpointFileSummary,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  RunId,
  ServerProvider,
} from "@t3tools/contracts";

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

function resolveCheckpointFiles(
  item: CheckpointTurnItem,
  record: OrchestrationV2Checkpoint | undefined,
): readonly OrchestrationV2CheckpointFileSummary[] {
  return item.filesOmitted === true && record ? record.files : item.files;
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

/** Resolves changed files, diff totals, and status for a checkpoint turn item. */
export function summarizeCheckpointItem(
  item: CheckpointTurnItem,
  projection: Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes"> | undefined,
): CheckpointSummary {
  const record = findCheckpointRecord(item, projection);
  const files = resolveCheckpointFiles(item, record);
  const totals = sumDiffTotals(files, item.filesTotal);
  const repoScopes = repositoryCheckpointScopeIds(projection?.checkpointScopes ?? []);
  return {
    checkpointId: item.checkpointId,
    scopeId: item.scopeId,
    files,
    ...totals,
    status: record?.status ?? "unknown",
    isRepositoryScope: repoScopes.has(item.scopeId),
  };
}

function blockedState(reason: CheckpointRewindBlockReason): CheckpointRewindState {
  return { canRewind: false, blockReason: reason, canRestoreFiles: false };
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

/** Determines whether a checkpoint can be rewound and whether disk file restoration is offered. */
export function evaluateCheckpointRewind(input: EvaluateCheckpointRewindInput): CheckpointRewindState {
  const record = findCheckpointRecord(input.item, input.projection);
  const blockReason = findBlockReason(input, record);
  if (blockReason !== null) return blockedState(blockReason);
  const canRestoreFiles =
    input.worktreePath !== null &&
    input.projection !== undefined &&
    rewindFileRestore({ projection: input.projection, checkpoint: record, taskFolder: null }) !== null;
  return { canRewind: true, blockReason: null, canRestoreFiles };
}

/** Whether the thread's provider supports conversation rollback (defaults to true when omitted). */
export function providerSupportsRollback(
  providersList: readonly ServerProvider[],
  providerInstanceId: string | undefined,
): boolean {
  if (!providerInstanceId) return true;
  const match = providersList.find((provider) => provider.instanceId === providerInstanceId);
  return match?.supportsConversationRollback !== false;
}

/** Maps a block reason to its catalog copy key, or null when no inline tooltip is needed. */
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
