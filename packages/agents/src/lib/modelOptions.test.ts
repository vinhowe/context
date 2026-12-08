import type {
  ProviderInstanceId,
  ProviderOptionDescriptor,
  ServerProvider,
  ServerProviderModel,
} from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  applyModelOptionChoice,
  buildModelOptionPickerItems,
  buildThreadModelItems,
  currentModelOptionPickerValue,
  encodeThreadModelChoice,
  formatModelOptionsSummary,
  isInteractionMode,
  parseThreadModelChoice,
  reconcileModelOptionsForModel,
  resolveCompatibleRuntimeMode,
  resolveModelOptionDescriptors,
  runtimeModeItems,
} from "./modelOptions";

function makeModel(
  slug: string,
  name: string,
  optionDescriptors: readonly ProviderOptionDescriptor[] = [],
  isDefault = false,
): ServerProviderModel {
  return {
    slug,
    name,
    isCustom: false,
    ...(isDefault ? { isDefault: true } : {}),
    capabilities: optionDescriptors.length > 0 ? { optionDescriptors: [...optionDescriptors] } : null,
  };
}

const EFFORT_DESCRIPTOR: ProviderOptionDescriptor = {
  id: "effort",
  label: "Reasoning effort",
  type: "select",
  role: "reasoning",
  options: [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", isDefault: true },
    { id: "high", label: "High" },
    { id: "ultrathink", label: "Ultrathink" },
  ],
  promptInjectedValues: ["ultrathink"],
};

const FAST_MODE_DESCRIPTOR: ProviderOptionDescriptor = {
  id: "fastMode",
  label: "Fast mode",
  type: "boolean",
  currentValue: false,
};

describe("modelOptions descriptors and summary", () => {
  it("resolves descriptors with current selections and formats comma-separated summaries without centered dots", () => {
    const model = makeModel("claude-sonnet", "Claude Sonnet", [EFFORT_DESCRIPTOR, FAST_MODE_DESCRIPTOR]);
    const descriptors = resolveModelOptionDescriptors(model, [
      { id: "effort", value: "high" },
      { id: "fastMode", value: true },
    ]);
    const summary = formatModelOptionsSummary(descriptors);
    expect(summary).toBe("High, Fast");
    expect(summary).not.toContain("·");
  });

  it("omits prompt-injected choices from picker items and applies select and boolean updates", () => {
    const model = makeModel("claude-sonnet", "Claude Sonnet", [EFFORT_DESCRIPTOR, FAST_MODE_DESCRIPTOR]);
    const descriptors = resolveModelOptionDescriptors(model, [{ id: "effort", value: "medium" }]);
    const items = buildModelOptionPickerItems(descriptors);

    expect(items.map((item) => item.value)).toEqual([
      "effort:low",
      "effort:medium",
      "effort:high",
      "fastMode:true",
      "fastMode:false",
    ]);
    expect(currentModelOptionPickerValue(descriptors)).toBe("effort:medium");

    const updatedEffort = applyModelOptionChoice(descriptors, "effort:high");
    expect(updatedEffort).toEqual([
      { id: "effort", value: "high" },
      { id: "fastMode", value: false },
    ]);

    const updatedFast = applyModelOptionChoice(descriptors, "fastMode:true");
    expect(updatedFast).toEqual([
      { id: "effort", value: "medium" },
      { id: "fastMode", value: true },
    ]);
  });

  it("reconciles previous options against a new model's capabilities", () => {
    const richModel = makeModel("m1", "Model 1", [EFFORT_DESCRIPTOR]);
    const plainModel = makeModel("m2", "Model 2", []);
    expect(reconcileModelOptionsForModel(richModel, [{ id: "effort", value: "high" }])).toEqual([
      { id: "effort", value: "high" },
    ]);
    expect(reconcileModelOptionsForModel(richModel, [{ id: "effort", value: "invalid" }])).toEqual([
      { id: "effort", value: "medium" },
    ]);
    expect(reconcileModelOptionsForModel(plainModel, [{ id: "effort", value: "high" }])).toBeUndefined();
  });
});

describe("thread model picker and runtime/interaction modes", () => {
  it("orders the active provider's models first and round-trips encoded choices", () => {
    const claude = {
      instanceId: "claude-1" as ProviderInstanceId,
      displayName: "Claude",
      models: [makeModel("sonnet", "Sonnet", [], true)],
    } as unknown as ServerProvider;
    const codex = {
      instanceId: "codex-1" as ProviderInstanceId,
      displayName: "Codex",
      models: [makeModel("gpt-5", "GPT-5")],
    } as unknown as ServerProvider;

    const items = buildThreadModelItems([claude, codex], "codex-1");
    expect(items.map((item) => item.label)).toEqual(["GPT-5", "Sonnet"]);
    expect(items[0]?.value).toBe(encodeThreadModelChoice("codex-1", "gpt-5"));
    expect(parseThreadModelChoice(items[0]?.value ?? "")).toEqual({
      instanceId: "codex-1",
      model: "gpt-5",
    });
    expect(parseThreadModelChoice("bad")).toBeNull();
  });

  it("filters runtime modes to provider-supported modes and falls back safely", () => {
    const limited = { supportedRuntimeModes: ["auto-accept-edits", "approval-required"] as const };
    expect(runtimeModeItems(limited).map((item) => item.value)).toEqual(["auto-accept-edits", "approval-required"]);
    expect(resolveCompatibleRuntimeMode("full-access", limited)).toBe("auto-accept-edits");
    expect(resolveCompatibleRuntimeMode("approval-required", limited)).toBe("approval-required");
    expect(runtimeModeItems().map((item) => item.value)).toEqual([
      "full-access",
      "auto",
      "auto-accept-edits",
      "approval-required",
    ]);
  });

  it("validates interaction mode strings", () => {
    expect(isInteractionMode("default")).toBe(true);
    expect(isInteractionMode("plan")).toBe(true);
    expect(isInteractionMode("other")).toBe(false);
    expect(isInteractionMode(undefined)).toBe(false);
  });
});
