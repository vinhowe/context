/**
 * Interactive picker and mutation actions for mid-thread model, reasoning effort/options,
 * runtime access mode, and Plan/Default interaction mode controls.
 */
import type {
  EnvironmentId,
  ModelSelection,
  ProviderInteractionMode,
  RuntimeMode,
  ServerProvider,
  ServerProviderModel,
  ThreadId,
} from "@t3tools/contracts";

import { nav } from "../keys/nav.svelte";
import { copy, variant } from "./copy";
import {
  applyModelOptionChoice,
  buildModelOptionPickerItems,
  buildThreadModelItems,
  currentModelOptionPickerValue,
  encodeThreadModelChoice,
  INTERACTION_MODES,
  isInteractionMode,
  isRuntimeMode,
  parseThreadModelChoice,
  reconcileModelOptionsForModel,
  resolveModelOptionDescriptors,
  runtimeModeItems,
} from "./modelOptions";
import { setThreadInteractionMode, setThreadModelSelection, setThreadRuntimeMode } from "./t3ThreadCommands";

export interface ThreadControlTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly providers: readonly ServerProvider[];
}

function reportError(cause: unknown): void {
  const error = cause instanceof Error ? cause.message : String(cause);
  nav.message = copy("agents.thread.config_failed", { error });
}

export function findThreadModel(
  providers: readonly ServerProvider[],
  selection: ModelSelection,
): { readonly provider: ServerProvider | undefined; readonly model: ServerProviderModel | undefined } {
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  const model = provider?.models.find((entry) => entry.slug === selection.model);
  return { provider, model };
}

export function openThreadModelPicker(target: ThreadControlTarget): void {
  const items = buildThreadModelItems(target.providers, target.modelSelection.instanceId);
  if (items.length === 0) {
    nav.message = variant("agents.form.no_options", "model");
    return;
  }
  nav.openPicker({
    title: copy("agents.form.model"),
    items,
    current: encodeThreadModelChoice(target.modelSelection.instanceId, target.modelSelection.model),
    onPick: (encoded) => {
      const parsed = parseThreadModelChoice(encoded);
      if (!parsed) return;
      if (parsed.instanceId === target.modelSelection.instanceId && parsed.model === target.modelSelection.model)
        return;
      const nextProvider = target.providers.find((entry) => entry.instanceId === parsed.instanceId);
      const nextModel = nextProvider?.models.find((entry) => entry.slug === parsed.model);
      const options = reconcileModelOptionsForModel(nextModel, target.modelSelection.options);
      const nextSelection: ModelSelection = options ? { ...parsed, options } : parsed;
      setThreadModelSelection(
        target.environmentId,
        target.threadId,
        target.modelSelection.instanceId,
        nextSelection,
      ).catch(reportError);
    },
  });
}

export function openThreadTraitsPicker(target: ThreadControlTarget): void {
  const { model } = findThreadModel(target.providers, target.modelSelection);
  const descriptors = resolveModelOptionDescriptors(model, target.modelSelection.options);
  const items = buildModelOptionPickerItems(descriptors);
  if (items.length === 0) {
    nav.message = variant("agents.form.no_options", "traits");
    return;
  }
  nav.openPicker({
    title: copy("agents.form.traits"),
    items,
    current: currentModelOptionPickerValue(descriptors),
    onPick: (encoded) => {
      const nextOptions = applyModelOptionChoice(descriptors, encoded);
      if (!nextOptions) return;
      const nextSelection: ModelSelection = {
        instanceId: target.modelSelection.instanceId,
        model: target.modelSelection.model,
        options: nextOptions,
      };
      setThreadModelSelection(
        target.environmentId,
        target.threadId,
        target.modelSelection.instanceId,
        nextSelection,
      ).catch(reportError);
    },
  });
}

export function openThreadAccessPicker(target: ThreadControlTarget): void {
  const { provider } = findThreadModel(target.providers, target.modelSelection);
  const items = runtimeModeItems(provider);
  if (items.length === 0) {
    nav.message = variant("agents.form.no_options", "access");
    return;
  }
  nav.openPicker({
    title: copy("agents.form.access"),
    items,
    current: target.runtimeMode,
    onPick: (value) => {
      if (!isRuntimeMode(value) || value === target.runtimeMode) return;
      setThreadRuntimeMode(target.environmentId, target.threadId, value).catch(reportError);
    },
  });
}

export function openThreadModePicker(target: ThreadControlTarget): void {
  nav.openPicker({
    title: copy("agents.form.mode"),
    items: INTERACTION_MODES,
    current: target.interactionMode,
    onPick: (value) => {
      if (!isInteractionMode(value) || value === target.interactionMode) return;
      setThreadInteractionMode(target.environmentId, target.threadId, value).catch(reportError);
    },
  });
}

export function toggleThreadInteractionMode(target: ThreadControlTarget): void {
  const next: ProviderInteractionMode = target.interactionMode === "plan" ? "default" : "plan";
  setThreadInteractionMode(target.environmentId, target.threadId, next).catch(reportError);
}
