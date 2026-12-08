/**
 * Mid-thread configuration commands dispatched to the T3 server (`thread.model-selection.set`,
 * `provider.switch`, `thread.runtime-mode.set`, `thread.interaction-mode.set`).
 */
import type {
  EnvironmentId,
  ModelSelection,
  ProviderInstanceId,
  ProviderInteractionMode,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import { modelSelectionCommandType } from "@t3tools/shared/model";

import { dispatch, newCommandId } from "./t3";

/** Update a thread's model or options, switching provider automatically when `instanceId` changes. */
export function setThreadModelSelection(
  id: EnvironmentId,
  threadId: ThreadId,
  currentInstanceId: ProviderInstanceId,
  modelSelection: ModelSelection,
) {
  const type = modelSelectionCommandType(currentInstanceId, modelSelection);
  return dispatch(id, { type, commandId: newCommandId(), threadId, modelSelection });
}

/** Update a thread's runtime access mode (`full-access`, `auto`, `auto-accept-edits`, `approval-required`). */
export function setThreadRuntimeMode(id: EnvironmentId, threadId: ThreadId, runtimeMode: RuntimeMode) {
  return dispatch(id, { type: "thread.runtime-mode.set", commandId: newCommandId(), threadId, runtimeMode });
}

/** Update a thread's interaction mode (`default` or `plan`). */
export function setThreadInteractionMode(
  id: EnvironmentId,
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode,
) {
  return dispatch(id, { type: "thread.interaction-mode.set", commandId: newCommandId(), threadId, interactionMode });
}
