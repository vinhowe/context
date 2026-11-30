<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import {
    ArrowDown,
    ArrowUp,
    Copy as CopyIcon,
    Group,
    Lock,
    LockOpen,
    Minus,
    Plus,
    TextAlignCenter,
    TextAlignEnd,
    TextAlignStart,
    Trash,
    Ungroup,
  } from "@lucide/svelte";
  import type { SelectionStyleActions } from "#lib/canvas-actions";
  import { type OklchColor, oklchToCss } from "#lib/color";
  import SelectionAlignControls from "#lib/components/SelectionAlignControls.svelte";
  import SelectionStyleSwatches from "#lib/components/SelectionStyleSwatches.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import { fontClassForVoice } from "#lib/live-preview-theme";
  import { capCenteredBaselinePx, FONT_VOICE_OPTIONS, formatMixedNumber, sameOklchSwatch } from "#lib/selection-style";
  import type { ConnectorStyleView, InkStyleView, SectionStyleView, TextStyleView } from "#lib/wasm/bridge";
  import type { ContextAction } from "#lib/wasm/types";

  const VOICE_PILL_BASELINE_PX = capCenteredBaselinePx(28, 12);

  interface Props {
    hasSelection: boolean;
    selectedCount: number;
    isEditing: boolean;
    canGroup: boolean;
    canUngroup: boolean;
    activeMediaLock: boolean | null;
    contextActions: ContextAction[];
    textStyle: TextStyleView | null;
    inkStyle: InkStyleView | null;
    sectionStyle: SectionStyleView | null;
    connectorStyle: ConnectorStyleView | null;
    colorPresets: OklchColor[];
    styleActions: SelectionStyleActions;
    onEditConnectorLabel: () => void;
    onRunAction: (actionId: string) => void;
  }

  const p: Props = $props();

  const copyStore = getCopyStore();
  const canToggleLock = $derived(
    p.activeMediaLock !== null || p.contextActions.some((a) => a.id === "arrange.toggle_lock"),
  );
  const hasUnlockedSelection = $derived(p.contextActions.some((a) => a.id === "edit.delete_selection"));
  const isMediaLocked = $derived(p.activeMediaLock === true);
  const lockCopyId = $derived(isMediaLocked ? "action.unlock_selection" : "action.lock_selection");
  const lockLabel = $derived(copyText(copyStore, lockCopyId).text);

  function preventFocusLoss(e: MouseEvent): void {
    e.preventDefault();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  data-selection-bar
  data-text-inspector={p.textStyle ? "" : undefined}
  class="pointer-events-none flex w-full min-w-0 max-w-full justify-center"
  onmousedown={preventFocusLoss}
>
  <FloatingBar class="max-w-full flex-wrap justify-center">
    {#if p.textStyle}
      {#each FONT_VOICE_OPTIONS as f (f.id)}
        <Button
          data-font-choice={f.id}
          variant={p.textStyle.font === f.id ? "default" : "ghost"}
          aria-pressed={p.textStyle.font === f.id}
          class="px-2 text-xs font-sans"
          onclick={() => p.styleActions.setFont(f.id)}
        >
          <span class="inline-flex h-7 items-baseline">
            <span aria-hidden="true" class="w-0 shrink-0" style:height="{VOICE_PILL_BASELINE_PX}px"></span>
            <span class="leading-none {fontClassForVoice(f.id)}">{f.label}</span>
          </span>
        </Button>
      {/each}

      <Separator class="hidden md:block" />

      <Button title="Smaller text" class="px-1.5" onclick={() => p.styleActions.adjustSize(-2)}>
        <Minus class="size-3.5" />
      </Button>
      <span
        data-font-size-value
        data-mixed={p.textStyle.base_font_size === null ? "" : undefined}
        class="ui-trim inline-flex h-7 min-w-8 items-center justify-center px-1 text-xs tabular-nums text-muted-foreground"
      >
        <span>{formatMixedNumber(p.textStyle.base_font_size)}</span>
      </span>
      <Button title="Larger text" class="px-1.5" onclick={() => p.styleActions.adjustSize(2)}>
        <Plus class="size-3.5" />
      </Button>

      <Separator class="hidden md:block" />

      <Button
        variant={p.textStyle.align === "left" ? "default" : "ghost"}
        aria-pressed={p.textStyle.align === "left"}
        title="Align left"
        class="px-1.5"
        onclick={() => p.styleActions.setAlign("left")}
      >
        <TextAlignStart class="size-3.5" />
      </Button>
      <Button
        variant={p.textStyle.align === "center" ? "default" : "ghost"}
        aria-pressed={p.textStyle.align === "center"}
        title="Align center"
        class="px-1.5"
        onclick={() => p.styleActions.setAlign("center")}
      >
        <TextAlignCenter class="size-3.5" />
      </Button>
      <Button
        variant={p.textStyle.align === "right" ? "default" : "ghost"}
        aria-pressed={p.textStyle.align === "right"}
        title="Align right"
        class="px-1.5"
        onclick={() => p.styleActions.setAlign("right")}
      >
        <TextAlignEnd class="size-3.5" />
      </Button>
    {/if}

    {#if p.inkStyle}
      {#if p.textStyle}
        <Separator class="hidden md:block" />
      {/if}
      <div class="flex items-center gap-1 px-1" data-ink-inspector>
        {#each p.colorPresets as swatch, idx (idx)}
          {@const active = sameOklchSwatch(swatch, p.inkStyle.color)}
          <button
            type="button"
            aria-pressed={active}
            title="Recolor selected ink"
            class="size-5 rounded-full border transition-transform hover:scale-110"
            class:ring-2={active}
            class:ring-foreground={active}
            class:ring-offset-1={active}
            style:background-color={oklchToCss(swatch)}
            onclick={() => p.styleActions.setInkColor(swatch.l, swatch.c, swatch.h)}
          ></button>
        {/each}
      </div>
      <Button title="Thinner stroke" class="px-1.5" onclick={() => p.styleActions.adjustInkWidth(-1)}>
        <Minus class="size-3.5" />
      </Button>
      <span
        data-ink-width-value
        data-mixed={p.inkStyle.base_width === null ? "" : undefined}
        class="ui-trim inline-flex h-7 min-w-7 items-center justify-center px-1 text-xs tabular-nums text-muted-foreground"
      >
        <span>{formatMixedNumber(p.inkStyle.base_width)}</span>
      </span>
      <Button title="Thicker stroke" class="px-1.5" onclick={() => p.styleActions.adjustInkWidth(1)}>
        <Plus class="size-3.5" />
      </Button>
    {/if}

    <SelectionStyleSwatches
      sectionStyle={p.sectionStyle}
      connectorStyle={p.connectorStyle}
      colorPresets={p.colorPresets}
      hasPreceding={p.textStyle !== null || p.inkStyle !== null}
      onSetSectionFill={p.styleActions.setSectionFill}
      onSetConnectorColor={p.styleActions.setConnectorColor}
      onAdjustConnectorWidth={p.styleActions.adjustConnectorWidth}
      onSetConnectorCaps={p.styleActions.setConnectorCaps}
      onEditConnectorLabel={p.onEditConnectorLabel}
    />

    {#if !p.isEditing && p.hasSelection}
      {#if p.selectedCount >= 2}
        <SelectionAlignControls
          selectedCount={p.selectedCount}
          disabled={!hasUnlockedSelection}
          onRunAction={p.onRunAction}
        />
      {/if}
      {#if p.textStyle !== null || p.inkStyle !== null || p.sectionStyle !== null || p.connectorStyle !== null || p.selectedCount >= 2}
        <Separator class="hidden md:block" />
      {/if}
      <div class="flex items-center gap-0.5">
        {#if canToggleLock}
          <Button
            data-selection-action="toggle_lock"
            variant={isMediaLocked ? "default" : "ghost"}
            aria-pressed={p.activeMediaLock === null ? "mixed" : isMediaLocked}
            title={lockLabel}
            aria-label={lockLabel}
            class="px-1.5"
            onclick={() => p.onRunAction("arrange.toggle_lock")}
          >
            {#if isMediaLocked}
              <LockOpen class="size-3.5" />
            {:else}
              <Lock class="size-3.5" />
            {/if}
          </Button>
        {/if}
        {#if p.canGroup}
          <Button
            data-selection-action="group"
            title="Group Selection"
            class="px-1.5"
            onclick={() => p.onRunAction("arrange.group")}
          >
            <Group class="size-3.5" />
          </Button>
        {/if}
        {#if p.canUngroup}
          <Button
            data-selection-action="ungroup"
            title="Ungroup Selection"
            class="px-1.5"
            onclick={() => p.onRunAction("arrange.ungroup")}
          >
            <Ungroup class="size-3.5" />
          </Button>
        {/if}
        <Button
          data-selection-action="duplicate"
          title="Duplicate"
          disabled={!hasUnlockedSelection}
          class="px-1.5"
          onclick={() => p.onRunAction("edit.duplicate_selection")}
        >
          <CopyIcon class="size-3.5" />
        </Button>
        <Button
          data-selection-action="bring_forward"
          title="Bring to Front"
          disabled={!hasUnlockedSelection}
          class="px-1.5"
          onclick={() => p.onRunAction("arrange.bring_forward")}
        >
          <ArrowUp class="size-3.5" />
        </Button>
        <Button
          data-selection-action="send_backward"
          title="Send to Back"
          disabled={!hasUnlockedSelection}
          class="px-1.5"
          onclick={() => p.onRunAction("arrange.send_backward")}
        >
          <ArrowDown class="size-3.5" />
        </Button>
        <Button
          data-selection-action="delete"
          title="Delete"
          disabled={!hasUnlockedSelection}
          class="px-1.5 text-red-500 hover:bg-red-500/10 hover:text-red-500"
          onclick={() => p.onRunAction("edit.delete_selection")}
        >
          <Trash class="size-3.5" />
        </Button>
      </div>
    {/if}
  </FloatingBar>
</div>
