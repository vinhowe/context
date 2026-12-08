/**
 * Thread-scoped orchestration commands kept outside `lib/t3.ts` so `t3.ts` stays concise.
 */
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  ORCHESTRATION_V2_WS_METHODS,
  type CheckpointId,
  type CheckpointScopeId,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";

import { registry } from "./atoms.svelte";
import { settle } from "./commands";
import { runtime } from "./runtime";

const dispatchCommand = createEnvironmentRpcCommand(runtime, {
  label: "lite:thread-dispatch-command",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
});

const newCommandId = () => CommandId.make(crypto.randomUUID());

export interface RevertCheckpointInput {
  readonly threadId: ThreadId;
  readonly scopeId: CheckpointScopeId;
  readonly checkpointId: CheckpointId;
  readonly restoreFiles: boolean;
}

/** Rolls a thread back to a checkpoint, optionally restoring worktree files on disk. */
export function revertCheckpoint(id: EnvironmentId, input: RevertCheckpointInput) {
  return settle(
    runAtomCommand(registry, dispatchCommand, {
      environmentId: id,
      input: {
        type: "checkpoint.rollback",
        commandId: newCommandId(),
        threadId: input.threadId,
        scopeId: input.scopeId,
        checkpointId: input.checkpointId,
        restoreFiles: input.restoreFiles,
      },
    }),
  );
}
