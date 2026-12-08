/**
 * Reactive controller for checkpoint rewind confirmation, in-flight loading, and error feedback.
 */
import type {
  CheckpointId,
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  RunId,
  ThreadId,
} from "@t3tools/contracts";

import { nav } from "../keys/nav.svelte";
import {
  checkpointBlockReasonKey,
  evaluateCheckpointRewind,
  type CheckpointRewindContext,
  type CheckpointTurnItem,
  type EvaluateCheckpointRewindInput,
} from "./checkpointRewind";
import { copy } from "./copy";
import { revertCheckpoint } from "./t3ThreadActions";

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
