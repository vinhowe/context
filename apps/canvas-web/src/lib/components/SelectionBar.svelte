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
    Proportions,
    Trash,
    Ungroup,
  } from "@lucide/svelte";
  import type { SelectionStyleActions } from "#lib/canvas-actions";
  import { type OklchColor, oklchToCss } from "#lib/color";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import SelectionAlignControls from "#lib/components/SelectionAlignControls.svelte";
  import SelectionStyleSwatches from "#lib/components/SelectionStyleSwatches.svelte";
  import SelectionTextControls from "#lib/components/SelectionTextControls.svelte";
  import { Button, FloatingBar, Separator } from "@context/ui";
  import { formatMixedNumber, sameOklchSwatch } from "#lib/selection-style";
  import type { ConnectorStyleView, InkStyleView, SectionStyleView, TextStyleView } from "#lib/wasm/bridge";
  import type { ContextAction } from "#lib/wasm/types";

  interface Props {
    isApple?: boolean;
    hasSelection: boolean;
    selectedCount: number;
    isEditing: boolean;
    canGroup: boolean;
    canUngroup: boolean;
    activeMediaLock: boolean | null;
    activeAspectLock?: boolean | null;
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
  const canToggleAspectLock = $derived(
    p.activeAspectLock !== null && p.activeAspectLock !== undefined
      ? true
      : p.contextActions.some((a) => a.id === "arrange.toggle_aspect_lock"),
  );
  const hasUnlockedSelection = $derived(p.contextActions.some((a) => a.id === "edit.delete_selection"));
  const isMediaLocked = $derived(p.activeMediaLock === true);
  const lockCopyId = $derived(isMediaLocked ? "action.unlock_selection" : "action.lock_selection");
  const lockLabel = $derived(copyText(copyStore, lockCopyId).text);
  const isAspectLocked = $derived(p.activeAspectLock === true);
  const aspectLockCopyId = $derived(isAspectLocked ? "action.unlock_aspect_ratio" : "action.lock_aspect_ratio");
  const aspectLockLabel = $derived(copyText(copyStore, aspectLockCopyId).text);
  const apple = $derived(Boolean(p.isApple));

  function preventFocusLoss(e: MouseEvent): void {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    e.preventDefault();
  }

  const onThinStroke = (): void => p.styleActions.adjustInkWidth(-1);
  const onThickStroke = (): void => p.styleActions.adjustInkWidth(1);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (prevent mousedown on the floating toolbar from blurring the active canvas text editor) -->
<div
  data-selection-bar
  data-text-inspector={p.textStyle ? "" : undefined}
  class="pointer-events-none flex w-full min-w-0 max-w-full justify-center"
  onmousedown={preventFocusLoss}
>
  <FloatingBar class="no-scrollbar max-w-full flex-nowrap overflow-x-auto touch-pan-x">
    {#if p.textStyle}
      <SelectionTextControls
        textStyle={p.textStyle}
        onSetFont={p.styleActions.setFont}
        onSetAlign={p.styleActions.setAlign}
        onSetTextSizing={p.styleActions.setTextSizing}
        onSetTextSize={p.styleActions.setTextSize}
        onAdjustSize={p.styleActions.adjustSize}
      />
    {/if}

    {#if p.inkStyle}
      {#if p.textStyle}
        <Separator />
      {/if}
      <div class="flex shrink-0 items-center gap-1 px-1" data-ink-inspector>
        {#each p.colorPresets as swatch, idx (idx)}
          {@const active = sameOklchSwatch(swatch, p.inkStyle.color)}
          <CanvasTooltip label="Recolor selected ink" side="top">
            <button
              type="button"
              aria-pressed={active}
              aria-label="Recolor selected ink"
              class="size-5 shrink-0 rounded-full border transition-transform hover:scale-110"
              class:ring-2={active}
              class:ring-foreground={active}
              class:ring-offset-1={active}
              style:background-color={oklchToCss(swatch)}
              onclick={() => p.styleActions.setInkColor(swatch.l, swatch.c, swatch.h)}
            ></button>
          </CanvasTooltip>
        {/each}
      </div>
      <CanvasTooltip label="Thinner stroke" side="top">
        <Button variant="ghost" aria-label="Thinner stroke" class="px-1.5" onclick={onThinStroke}>
          <Minus class="size-3.5" />
        </Button>
      </CanvasTooltip>
      <span
        data-ink-width-value
        data-mixed={p.inkStyle.base_width === null ? "" : undefined}
        class="ui-trim inline-flex h-7 min-w-7 shrink-0 items-center justify-center px-1 text-xs tabular-nums text-muted-foreground"
      >
        <span>{formatMixedNumber(p.inkStyle.base_width)}</span>
      </span>
      <CanvasTooltip label="Thicker stroke" side="top">
        <Button variant="ghost" aria-label="Thicker stroke" class="px-1.5" onclick={onThickStroke}>
          <Plus class="size-3.5" />
        </Button>
      </CanvasTooltip>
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
        <Separator />
      {/if}
      <div class="flex shrink-0 items-center gap-0.5">
        {#if canToggleLock}
          <CanvasTooltip label={lockLabel} shortcut={apple ? "⇧⌘L" : "Ctrl+Shift+L"} side="top">
            <Button
              data-selection-action="toggle_lock"
              variant={isMediaLocked ? "default" : "ghost"}
              aria-pressed={p.activeMediaLock === null ? "mixed" : isMediaLocked}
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
          </CanvasTooltip>
        {/if}
        {#if canToggleAspectLock}
          <CanvasTooltip label={aspectLockLabel} side="top">
            <Button
              data-selection-action="toggle_aspect_lock"
              variant={isAspectLocked ? "default" : "ghost"}
              aria-pressed={p.activeAspectLock === null || p.activeAspectLock === undefined ? "mixed" : isAspectLocked}
              aria-label={aspectLockLabel}
              class="px-1.5"
              onclick={() => p.onRunAction("arrange.toggle_aspect_lock")}
            >
              <Proportions class="size-3.5" />
            </Button>
          </CanvasTooltip>
        {/if}
        {#if p.canGroup}
          <CanvasTooltip label="Group Selection" shortcut={apple ? "⌘G" : "Ctrl+G"} side="top">
            <Button
              variant="ghost"
              data-selection-action="group"
              aria-label="Group Selection"
              class="px-1.5"
              onclick={() => p.onRunAction("arrange.group")}
            >
              <Group class="size-3.5" />
            </Button>
          </CanvasTooltip>
        {/if}
        {#if p.canUngroup}
          <CanvasTooltip label="Ungroup Selection" shortcut={apple ? "⇧⌘G" : "Ctrl+Shift+G"} side="top">
            <Button
              variant="ghost"
              data-selection-action="ungroup"
              aria-label="Ungroup Selection"
              class="px-1.5"
              onclick={() => p.onRunAction("arrange.ungroup")}
            >
              <Ungroup class="size-3.5" />
            </Button>
          </CanvasTooltip>
        {/if}
        <CanvasTooltip label="Duplicate" shortcut={apple ? "⌘D" : "Ctrl+D"} side="top" disabled={!hasUnlockedSelection}>
          <Button
            variant="ghost"
            data-selection-action="duplicate"
            aria-label="Duplicate"
            disabled={!hasUnlockedSelection}
            class="px-1.5"
            onclick={() => p.onRunAction("edit.duplicate_selection")}
          >
            <CopyIcon class="size-3.5" />
          </Button>
        </CanvasTooltip>
        <CanvasTooltip
          label="Bring to Front"
          shortcut={apple ? "⌘]" : "Ctrl+]"}
          side="top"
          disabled={!hasUnlockedSelection}
        >
          <Button
            variant="ghost"
            data-selection-action="bring_forward"
            aria-label="Bring to Front"
            disabled={!hasUnlockedSelection}
            class="px-1.5"
            onclick={() => p.onRunAction("arrange.bring_forward")}
          >
            <ArrowUp class="size-3.5" />
          </Button>
        </CanvasTooltip>
        <CanvasTooltip
          label="Send to Back"
          shortcut={apple ? "⌘[" : "Ctrl+["}
          side="top"
          disabled={!hasUnlockedSelection}
        >
          <Button
            variant="ghost"
            data-selection-action="send_backward"
            aria-label="Send to Back"
            disabled={!hasUnlockedSelection}
            class="px-1.5"
            onclick={() => p.onRunAction("arrange.send_backward")}
          >
            <ArrowDown class="size-3.5" />
          </Button>
        </CanvasTooltip>
        <CanvasTooltip
          label="Delete"
          shortcut={apple ? "⌫" : "Del"}
          side="top"
          align="end"
          disabled={!hasUnlockedSelection}
        >
          <Button
            variant="ghost"
            data-selection-action="delete"
            aria-label="Delete"
            disabled={!hasUnlockedSelection}
            class="px-1.5 text-red-500 hover:bg-red-500/10 hover:text-red-500"
            onclick={() => p.onRunAction("edit.delete_selection")}
          >
            <Trash class="size-3.5" />
          </Button>
        </CanvasTooltip>
      </div>
    {/if}
  </FloatingBar>
</div>
