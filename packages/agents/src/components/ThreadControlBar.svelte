<script lang="ts">
  import type { RuntimeMode } from "@t3tools/contracts";
  import { Button, Icon, Kbd, Tooltip, type IconName } from "@context/ui";

  import { copy, plain } from "../lib/copy";
  import {
    formatModelOptionsSummary,
    interactionModeLabel,
    resolveModelOptionDescriptors,
    runtimeModeLabel,
  } from "../lib/modelOptions";
  import {
    findThreadModel,
    openThreadAccessPicker,
    openThreadModelPicker,
    openThreadTraitsPicker,
    toggleThreadInteractionMode,
    type ThreadControlTarget,
  } from "../lib/threadControls";
  import Text from "./Text.svelte";

  const {
    target,
    disabled = false,
  }: {
    target: ThreadControlTarget;
    disabled?: boolean | undefined;
  } = $props();

  const ACCESS_ICON: Record<RuntimeMode, IconName> = {
    "full-access": "shield-off",
    auto: "check-circle",
    "auto-accept-edits": "pen-line",
    "approval-required": "lock",
  };

  const resolved = $derived(findThreadModel(target.providers, target.modelSelection));
  const modelLabel = $derived(resolved.model?.shortName ?? resolved.model?.name ?? target.modelSelection.model);
  const descriptors = $derived(resolveModelOptionDescriptors(resolved.model, target.modelSelection.options));
  const traitsSummary = $derived(formatModelOptionsSummary(descriptors, target.modelSelection));
</script>

<div
  class="shrink-0 border-t bg-muted/20"
  role="toolbar"
  aria-label={plain(copy("agents.thread.controls_label"))}
  data-thread-controls
>
  <div class="mx-auto flex w-full min-w-0 max-w-3xl flex-wrap items-center gap-1 px-4 py-1 sm:px-6">
    <Tooltip label={plain(copy("agents.thread.pick_model"))} side="top" align="start">
      <Button
        variant="ghost"
        size="xs"
        tabindex={-1}
        {disabled}
        data-action="thread-model"
        aria-label={plain(copy("agents.thread.pick_model"))}
        onclick={() => openThreadModelPicker(target)}
      >
        <Icon name="bot" class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="max-w-44 truncate">{modelLabel}</span>
        <Kbd class="hidden @[36rem]:inline-flex">m</Kbd>
      </Button>
    </Tooltip>

    {#if descriptors.length > 0}
      <Tooltip label={plain(copy("agents.thread.pick_traits"))} side="top" align="start">
        <Button
          variant="ghost"
          size="xs"
          tabindex={-1}
          {disabled}
          data-action="thread-traits"
          aria-label={plain(copy("agents.thread.pick_traits"))}
          onclick={() => openThreadTraitsPicker(target)}
        >
          <Icon name="gauge" class="size-3.5 shrink-0 text-muted-foreground" />
          <span class="max-w-36 truncate">{traitsSummary || plain(copy("agents.form.traits"))}</span>
          <Kbd class="hidden @[36rem]:inline-flex">t</Kbd>
        </Button>
      </Tooltip>
    {/if}

    <Tooltip label={plain(copy("agents.thread.pick_access"))} side="top" align="start">
      <Button
        variant="ghost"
        size="xs"
        tabindex={-1}
        {disabled}
        data-action="thread-access"
        aria-label={plain(copy("agents.thread.pick_access"))}
        onclick={() => openThreadAccessPicker(target)}
      >
        <Icon name={ACCESS_ICON[target.runtimeMode]} class="size-3.5 shrink-0 text-muted-foreground" />
        <Text text={runtimeModeLabel(target.runtimeMode)} />
        <Kbd class="hidden @[36rem]:inline-flex">a</Kbd>
      </Button>
    </Tooltip>

    <Tooltip label={plain(copy("agents.thread.pick_mode"))} side="top" align="start">
      <Button
        variant={target.interactionMode === "plan" ? "secondary" : "ghost"}
        size="xs"
        tabindex={-1}
        {disabled}
        data-action="thread-mode"
        aria-pressed={target.interactionMode === "plan"}
        aria-label={plain(copy("agents.thread.pick_mode"))}
        onclick={() => toggleThreadInteractionMode(target)}
      >
        <Icon name="list-checks" class="size-3.5 shrink-0 text-muted-foreground" />
        <Text text={interactionModeLabel(target.interactionMode)} />
        <Kbd class="hidden @[36rem]:inline-flex">P</Kbd>
      </Button>
    </Tooltip>
  </div>
</div>
