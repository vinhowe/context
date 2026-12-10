/**
 * RPC commands and queries for interactive request cards (`secret_request`, `link_request`,
 * `handoff_request`, `feedback_request`) and `user_input_request` answers with attachments.
 */
import {
  createPeerLinkEnvironmentAtoms,
  createThreadHandoffEnvironmentAtoms,
} from "@t3tools/client-runtime/state/peerLinks";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
  type AgentFeedbackAnswerInput,
  type EnvironmentId,
  type PeerLinkRequestAnswerInput,
  type PeerLinkSummary,
  type ProjectId,
  type RuntimeRequestId,
  type SecretRequestAnswerInput,
  type ThreadHandoffOption,
  type ThreadId,
  type TurnItemId,
  type UserInputAttachments,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { read, registry } from "./atoms.svelte";
import { settle } from "./commands";
import { runtime } from "./runtime";

const dispatchCommand = createEnvironmentRpcCommand(runtime, {
  label: "lite:request-dispatch-command",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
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

const peerLinks = createPeerLinkEnvironmentAtoms(runtime);
const threadHandoff = createThreadHandoffEnvironmentAtoms(runtime);

const newCommandId = () => CommandId.make(crypto.randomUUID());

export interface AnswerUserInputPayload {
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly answers: Record<string, unknown>;
  readonly attachmentsByQuestionId?: UserInputAttachments | undefined;
}

/** Answers a `user_input_request`, including optional uploaded attachments per question. */
export function answerUserInput(id: EnvironmentId, payload: AnswerUserInputPayload) {
  return settle(
    runAtomCommand(registry, dispatchCommand, {
      environmentId: id,
      input: {
        type: "runtime-request.respond",
        commandId: newCommandId(),
        threadId: payload.threadId,
        requestId: payload.requestId,
        answers: payload.answers,
        ...(payload.attachmentsByQuestionId ? { attachmentsByQuestionId: payload.attachmentsByQuestionId } : {}),
      },
    }),
  );
}

/** Saves or declines a pending `secret_request` card. */
export function answerSecretRequest(id: EnvironmentId, input: SecretRequestAnswerInput) {
  return settle(runAtomCommand(registry, secretAnswerCommand, { environmentId: id, input }));
}

/** Sends or declines a pending `feedback_request` card. */
export function answerFeedbackRequest(id: EnvironmentId, input: AgentFeedbackAnswerInput) {
  return settle(runAtomCommand(registry, feedbackAnswerCommand, { environmentId: id, input }));
}

/** Links, reuses an existing link, or declines a pending `link_request` card. */
export function answerLinkRequest(id: EnvironmentId, input: PeerLinkRequestAnswerInput) {
  return settle(runAtomCommand(registry, peerLinks.answerRequest, { environmentId: id, input }));
}

/** Reactive list of peer links already configured on `id`. */
export function environmentPeerLinks(id: EnvironmentId): readonly PeerLinkSummary[] {
  const result = read(peerLinks.list({ environmentId: id, input: {} }));
  return AsyncResult.isSuccess(result) ? result.value.links : [];
}

export interface HandoffOptionsState {
  readonly status: "loading" | "ready" | "failed";
  readonly options: readonly ThreadHandoffOption[];
  readonly error: string | null;
}

/** Reactive query for machines that can receive a thread handoff. */
export function threadHandoffOptions(id: EnvironmentId, threadId: ThreadId): HandoffOptionsState {
  const result = read(threadHandoff.options({ environmentId: id, input: { threadId } }));
  if (AsyncResult.isSuccess(result)) {
    return { status: "ready", options: result.value.options, error: null };
  }
  if (AsyncResult.isFailure(result)) {
    return { status: "failed", options: [], error: String(result.cause) };
  }
  return { status: "loading", options: [], error: null };
}

/** Accepts a pending `handoff_request` card and starts moving the thread. */
export function startThreadHandoff(
  id: EnvironmentId,
  input: {
    readonly threadId: ThreadId;
    readonly targetEnvironmentId: EnvironmentId;
    readonly turnItemId: TurnItemId;
    readonly projectId?: ProjectId | undefined;
  },
) {
  return settle(
    runAtomCommand(registry, threadHandoff.start, {
      environmentId: id,
      input: {
        threadId: input.threadId,
        environmentId: input.targetEnvironmentId,
        turnItemId: input.turnItemId,
        ...(input.projectId ? { projectId: input.projectId } : {}),
      },
    }),
  );
}

/** Declines a pending `handoff_request` card. */
export function cancelThreadHandoff(id: EnvironmentId, threadId: ThreadId, turnItemId: TurnItemId) {
  return settle(
    runAtomCommand(registry, threadHandoff.cancel, {
      environmentId: id,
      input: { threadId, turnItemId },
    }),
  );
}
