/**
 * Pure helpers for model option descriptors (reasoning effort, fast mode, thinking, etc.),
 * runtime access modes, Plan/Default interaction modes, and mid-thread model switching.
 */
import { replaceDescriptorCurrentValue, selectableProviderOptionChoices } from "@t3tools/client-runtime/model-traits";
import type {
  ModelSelection,
  ProviderInstanceId,
  ProviderInteractionMode,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
  RuntimeMode,
  ServerProvider,
  ServerProviderModel,
} from "@t3tools/contracts";
import {
  buildProviderOptionSelectionsFromDescriptors,
  getProviderOptionCurrentLabel,
  getProviderOptionCurrentValue,
  getProviderOptionDescriptors,
} from "@t3tools/shared/model";

import type { PickerItem } from "../keys/picker";
import { copy, plain, type CopyRef } from "./copy";

const MODEL_CHOICE_SEP = "\u0000";

const RUNTIME_MODE_ORDER: readonly RuntimeMode[] = ["full-access", "auto", "auto-accept-edits", "approval-required"];

const RUNTIME_MODE_COPY: Record<RuntimeMode, CopyRef> = {
  "full-access": copy("agents.access.full"),
  auto: copy("agents.access.auto"),
  "auto-accept-edits": copy("agents.access.ask_commands"),
  "approval-required": copy("agents.access.ask_everything"),
};

export const INTERACTION_MODES: readonly PickerItem[] = [
  { value: "default", label: copy("agents.mode.default"), detail: copy("agents.mode.default_detail") },
  { value: "plan", label: copy("agents.mode.plan"), detail: copy("agents.mode.plan_detail") },
];

export function isRuntimeMode(value: string | undefined): value is RuntimeMode {
  return value !== undefined && (RUNTIME_MODE_ORDER as readonly string[]).includes(value);
}

export function isInteractionMode(value: string | undefined): value is ProviderInteractionMode {
  return value === "default" || value === "plan";
}

export function runtimeModeLabel(mode: RuntimeMode): CopyRef {
  return RUNTIME_MODE_COPY[mode];
}

export function interactionModeLabel(mode: ProviderInteractionMode): CopyRef {
  return mode === "plan" ? copy("agents.mode.plan") : copy("agents.mode.default");
}

/** Supported runtime modes for `provider` (all modes when the provider reports none). */
export function runtimeModeItems(provider?: Pick<ServerProvider, "supportedRuntimeModes">): readonly PickerItem[] {
  const supported = provider?.supportedRuntimeModes;
  const modes =
    supported && supported.length > 0
      ? RUNTIME_MODE_ORDER.filter((mode) => supported.includes(mode))
      : RUNTIME_MODE_ORDER;
  return modes.map((mode) => ({ value: mode, label: RUNTIME_MODE_COPY[mode] }));
}

/** Keep `mode` if `provider` supports it, otherwise fall back to the first supported mode. */
export function resolveCompatibleRuntimeMode(
  mode: RuntimeMode,
  provider?: Pick<ServerProvider, "supportedRuntimeModes">,
): RuntimeMode {
  const items = runtimeModeItems(provider);
  if (items.some((item) => item.value === mode)) return mode;
  const fallback = items[0]?.value;
  return isRuntimeMode(fallback) ? fallback : mode;
}

/** Resolve option descriptors (effort, thinking, fastMode, etc.) for a model and current selections. */
export function resolveModelOptionDescriptors(
  model: Pick<ServerProviderModel, "capabilities"> | undefined,
  selections?: readonly ProviderOptionSelection[] | null,
): readonly ProviderOptionDescriptor[] {
  if (!model?.capabilities) return [];
  return getProviderOptionDescriptors({ caps: model.capabilities, selections: selections ?? undefined });
}

/** Reconcile saved/previous option selections when switching to a different model's capabilities. */
export function reconcileModelOptionsForModel(
  model: Pick<ServerProviderModel, "capabilities"> | undefined,
  previous?: readonly ProviderOptionSelection[] | null,
): readonly ProviderOptionSelection[] | undefined {
  const descriptors = resolveModelOptionDescriptors(model, previous);
  if (descriptors.length === 0) return undefined;
  return buildProviderOptionSelectionsFromDescriptors(descriptors);
}

function descriptorLabel(descriptor: ProviderOptionDescriptor, selection?: ModelSelection | null): string | null {
  if (descriptor.type === "boolean") {
    if (descriptor.id === "fastMode") return descriptor.currentValue === true ? "Fast" : null;
    if (descriptor.id === "ultracode") return descriptor.currentValue === true ? descriptor.label : null;
    const state =
      descriptor.currentValue === true
        ? plain(copy("agents.thread.option_on"))
        : plain(copy("agents.thread.option_off"));
    return `${descriptor.label} ${state}`;
  }
  const label = getProviderOptionCurrentLabel(descriptor, selection ?? undefined);
  return label ?? (descriptor.id === "thinking" ? descriptor.label : null);
}

/** Compact comma-separated summary of active model options (never uses centered dots). */
export function formatModelOptionsSummary(
  descriptors: readonly ProviderOptionDescriptor[],
  selection?: ModelSelection | null,
): string {
  const parts: string[] = [];
  for (const descriptor of descriptors) {
    const label = descriptorLabel(descriptor, selection);
    if (label) parts.push(label);
  }
  return parts.join(", ");
}

function selectDescriptorItems(
  descriptor: Extract<ProviderOptionDescriptor, { type: "select" }>,
  prefixLabel: boolean,
): PickerItem[] {
  const current = getProviderOptionCurrentValue(descriptor);
  return selectableProviderOptionChoices(descriptor).map((option) => {
    const label = prefixLabel ? `${descriptor.label}: ${option.label}` : option.label;
    const details: string[] = [];
    if (option.id === current) details.push(plain(copy("agents.thread.option_current")));
    if (option.isDefault) details.push(plain(copy("agents.form.default_model")));
    if (option.description) details.push(option.description);
    return {
      value: `${descriptor.id}:${option.id}`,
      label,
      ...(details.length > 0 ? { detail: details.join(", ") } : {}),
    };
  });
}

function booleanDescriptorItems(descriptor: Extract<ProviderOptionDescriptor, { type: "boolean" }>): PickerItem[] {
  const on = plain(copy("agents.thread.option_on"));
  const off = plain(copy("agents.thread.option_off"));
  const current = plain(copy("agents.thread.option_current"));
  return [
    {
      value: `${descriptor.id}:true`,
      label: `${descriptor.label}: ${on}`,
      ...(descriptor.currentValue === true ? { detail: current } : {}),
    },
    {
      value: `${descriptor.id}:false`,
      label: `${descriptor.label}: ${off}`,
      ...(descriptor.currentValue !== true ? { detail: current } : {}),
    },
  ];
}

/** Picker rows for every configurable option on the current model. */
export function buildModelOptionPickerItems(descriptors: readonly ProviderOptionDescriptor[]): readonly PickerItem[] {
  const prefixLabel = descriptors.length > 1;
  const items: PickerItem[] = [];
  for (const descriptor of descriptors) {
    if (descriptor.type === "select") items.push(...selectDescriptorItems(descriptor, prefixLabel));
    else items.push(...booleanDescriptorItems(descriptor));
  }
  return items;
}

/** Initial highlighted picker value for the primary descriptor. */
export function currentModelOptionPickerValue(descriptors: readonly ProviderOptionDescriptor[]): string {
  const first = descriptors[0];
  if (!first) return "";
  if (first.type === "boolean") return `${first.id}:${first.currentValue === true ? "true" : "false"}`;
  const current = getProviderOptionCurrentValue(first);
  return typeof current === "string" ? `${first.id}:${current}` : "";
}

/** Apply an encoded `descriptorId:value` choice from the options picker and return the next selections. */
export function applyModelOptionChoice(
  descriptors: readonly ProviderOptionDescriptor[],
  encoded: string,
): readonly ProviderOptionSelection[] | undefined {
  const colon = encoded.indexOf(":");
  if (colon <= 0) return undefined;
  const descriptorId = encoded.slice(0, colon);
  const rawValue = encoded.slice(colon + 1);
  const descriptor = descriptors.find((entry) => entry.id === descriptorId);
  if (!descriptor) return undefined;
  const nextValue = descriptor.type === "boolean" ? rawValue === "true" : rawValue;
  return buildProviderOptionSelectionsFromDescriptors(
    replaceDescriptorCurrentValue(descriptors, descriptorId, nextValue),
  );
}

/** Encode a provider instance + model slug pair for the mid-thread model picker. */
export function encodeThreadModelChoice(instanceId: string, slug: string): string {
  return `${instanceId}${MODEL_CHOICE_SEP}${slug}`;
}

/** Decode a mid-thread model picker value back into `{ instanceId, model }`. */
export function parseThreadModelChoice(
  encoded: string,
): { readonly instanceId: ProviderInstanceId; readonly model: string } | null {
  const sep = encoded.indexOf(MODEL_CHOICE_SEP);
  if (sep <= 0 || sep >= encoded.length - 1) return null;
  return {
    instanceId: encoded.slice(0, sep) as ProviderInstanceId,
    model: encoded.slice(sep + 1),
  };
}

/** Picker rows for mid-thread model switching, ordering the active provider's models first. */
export function buildThreadModelItems(
  allProviders: readonly ServerProvider[],
  activeInstanceId: string | null,
): readonly PickerItem[] {
  const ordered = [
    ...allProviders.filter((provider) => provider.instanceId === activeInstanceId),
    ...allProviders.filter((provider) => provider.instanceId !== activeInstanceId),
  ];
  const multiProvider = ordered.length > 1;
  const items: PickerItem[] = [];
  for (const provider of ordered) {
    const providerLabel = provider.displayName ?? provider.instanceId;
    for (const model of provider.models) {
      const details: string[] = [];
      if (multiProvider) details.push(providerLabel);
      if (model.isDefault) details.push(plain(copy("agents.form.default_model")));
      items.push({
        value: encodeThreadModelChoice(provider.instanceId, model.slug),
        label: model.name,
        ...(details.length > 0 ? { detail: details.join(", ") } : {}),
      });
    }
  }
  return items;
}
