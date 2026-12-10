/**
 * Thread-scoped orchestration commands kept outside `lib/t3.ts` so `t3.ts` stays concise.
 */
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { ThreadHistoryController, type ThreadHistoryLoadEarlierResult } from "@t3tools/client-runtime/state/threads";
import {
  CommandId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  type CheckpointId,
  type CheckpointScopeId,
  type EnvironmentId,
  type ProviderInteractionMode,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { registry } from "./atoms.svelte";
import { settle } from "./commands";
import { buildPlanActionPrompt, type ProposedPlanActionKind } from "./proposedPlan";
import { runtime } from "./runtime";

const dispatchCommand = createEnvironmentRpcCommand(runtime, {
  label: "lite:thread-dispatch-command",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
});

const loadEarlierCommand = createEnvironmentCommand(runtime, {
  label: "lite:load-earlier-history",
  execute: (input: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }) =>
    Effect.gen(function* () {
      const controller = yield* Effect.serviceOption(ThreadHistoryController.ThreadHistoryController);
      if (Option.isNone(controller)) {
        return { _tag: "noop" } satisfies ThreadHistoryLoadEarlierResult;
      }
      return yield* controller.value.loadEarlier(input.environmentId, input.threadId);
    }),
  concurrency: {
    mode: "serial",
    key: ({ environmentId, input }) => `history:${JSON.stringify([environmentId, input.threadId])}`,
  },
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

/** Fetches the next older history page for a bounded thread snapshot. */
export function loadEarlierHistory(id: EnvironmentId, threadId: ThreadId): Promise<ThreadHistoryLoadEarlierResult> {
  return settle(
    runAtomCommand(registry, loadEarlierCommand, { environmentId: id, input: { environmentId: id, threadId } }),
  );
}

export interface ExecuteProposedPlanInput {
  readonly threadId: ThreadId;
  readonly markdown: string;
  readonly kind: ProposedPlanActionKind;
  readonly interactionMode: ProviderInteractionMode;
}

/** Switches out of plan mode if needed and dispatches the implementation/proceed turn. */
export async function executeProposedPlan(id: EnvironmentId, input: ExecuteProposedPlanInput) {
  if (input.interactionMode === "plan") {
    await settle(
      runAtomCommand(registry, dispatchCommand, {
        environmentId: id,
        input: {
          type: "thread.interaction-mode.set",
          commandId: newCommandId(),
          threadId: input.threadId,
          interactionMode: "default",
        },
      }),
    );
  }
  return settle(
    runAtomCommand(registry, dispatchCommand, {
      environmentId: id,
      input: {
        type: "message.dispatch",
        commandId: newCommandId(),
        threadId: input.threadId,
        messageId: MessageId.make(crypto.randomUUID()),
        text: buildPlanActionPrompt(input.markdown, input.kind),
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      },
    }),
  );
}
