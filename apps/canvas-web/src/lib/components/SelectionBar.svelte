<script lang="ts">
  import {
    ArrowDown,
    ArrowUp,
    Copy as CopyIcon,
    Group,
    Minus,
    Plus,
    Square,
    TextAlignCenter,
    TextAlignEnd,
    TextAlignStart,
    Trash,
    Type,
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
  import type { CardStyle, ConnectorStyleView, InkStyleView, SectionStyleView, TextFont } from "#lib/wasm/bridge";

  interface Props {
    hasSelection: boolean;
    selectedCount: number;
    isEditing: boolean;
    canGroup: boolean;
    canUngroup: boolean;
    textStyle: CardStyle | null;
    inkStyle: InkStyleView | null;
    sectionStyle: SectionStyleView | null;
    connectorStyle: ConnectorStyleView | null;
    colorPresets: OklchColor[];
    styleActions: SelectionStyleActions;
    onEditConnectorLabel: () => void;
    onRunAction: (actionId: string) => void;
  }

  const p: Props = $props();

  const FONTS: { id: TextFont; label: string }[] = [
    { id: "serif", label: "Serif" },
    { id: "sans", label: "Sans" },
    { id: "rounded", label: "Allo" },
    { id: "sketch", label: "Comic" },
    { id: "mono", label: "Mono" },
  ];

  function sameColor(a: OklchColor, b: OklchColor): boolean {
    return Math.abs(a.l - b.l) < 0.03 && Math.abs(a.c - b.c) < 0.03 && Math.abs(a.h - b.h) < 5;
  }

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
      <div class="flex items-center gap-0.5">
        {#each FONTS as f (f.id)}
          <Button
            data-font-choice={f.id}
            variant={p.textStyle.font === f.id ? "default" : "ghost"}
            aria-pressed={p.textStyle.font === f.id}
            class="px-2 text-xs {fontClassForVoice(f.id)}"
            onclick={() => p.styleActions.setFont(f.id)}
          >
            {f.label}
          </Button>
        {/each}
      </div>

      <Separator class="hidden md:block" />

      <div class="flex items-center gap-0.5">
        <Button title="Smaller text" class="px-1.5" onclick={() => p.styleActions.adjustSize(-2)}>
          <Minus class="size-3.5" />
        </Button>
        <span class="inline-flex h-7 min-w-8 items-center justify-center text-xs tabular-nums text-muted-foreground">
          {Math.round(p.textStyle.base_font_size)}
        </span>
        <Button title="Larger text" class="px-1.5" onclick={() => p.styleActions.adjustSize(2)}>
          <Plus class="size-3.5" />
        </Button>
      </div>

      <Separator class="hidden md:block" />

      <div class="flex items-center gap-0.5">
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
      </div>

      <Separator class="hidden md:block" />

      <Button
        data-toggle-chrome
        variant="ghost"
        title={p.textStyle.chrome === "loose" ? "Wrap in Card" : "Convert to Loose Text"}
        class="gap-1.5 px-2 text-xs"
        onclick={p.styleActions.toggleChrome}
      >
        {#if p.textStyle.chrome === "loose"}
          <Square class="size-3.5" />
          <span>Card</span>
        {:else}
          <Type class="size-3.5" />
          <span>Loose</span>
        {/if}
      </Button>
    {/if}

    {#if p.inkStyle}
      {#if p.textStyle}
        <Separator class="hidden md:block" />
      {/if}
      <div class="flex items-center gap-1 px-1" data-ink-inspector>
        {#each p.colorPresets as swatch, idx (idx)}
          <button
            type="button"
            title="Recolor selected ink"
            class="size-5 rounded-full border transition-transform hover:scale-110"
            class:ring-2={sameColor(swatch, p.inkStyle.color)}
            class:ring-foreground={sameColor(swatch, p.inkStyle.color)}
            class:ring-offset-1={sameColor(swatch, p.inkStyle.color)}
            style:background-color={oklchToCss(swatch)}
            onclick={() => p.styleActions.setInkColor(swatch.l, swatch.c, swatch.h)}
          ></button>
        {/each}
      </div>
      <div class="flex items-center gap-0.5">
        <Button title="Thinner stroke" class="px-1.5" onclick={() => p.styleActions.adjustInkWidth(-1)}>
          <Minus class="size-3.5" />
        </Button>
        <span class="inline-flex h-7 min-w-7 items-center justify-center text-xs tabular-nums text-muted-foreground">
          {Math.round(p.inkStyle.base_width)}
        </span>
        <Button title="Thicker stroke" class="px-1.5" onclick={() => p.styleActions.adjustInkWidth(1)}>
          <Plus class="size-3.5" />
        </Button>
      </div>
    {/if}

    <SelectionStyleSwatches
      sectionStyle={p.sectionStyle}
      connectorStyle={p.connectorStyle}
      colorPresets={p.colorPresets}
      hasPreceding={p.textStyle !== null || p.inkStyle !== null}
      onSetSectionFill={p.styleActions.setSectionFill}
      onSetConnectorColor={p.styleActions.setConnectorColor}
      onAdjustConnectorWidth={p.styleActions.adjustConnectorWidth}
      onCycleConnectorCaps={p.styleActions.cycleConnectorCaps}
      onEditConnectorLabel={p.onEditConnectorLabel}
    />

    {#if !p.isEditing && p.hasSelection}
      {#if p.selectedCount >= 2}
        <SelectionAlignControls selectedCount={p.selectedCount} onRunAction={p.onRunAction} />
      {/if}
      {#if p.textStyle !== null || p.inkStyle !== null || p.sectionStyle !== null || p.connectorStyle !== null || p.selectedCount >= 2}
        <Separator class="hidden md:block" />
      {/if}
      <div class="flex items-center gap-0.5">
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
          class="px-1.5"
          onclick={() => p.onRunAction("edit.duplicate_selection")}
        >
          <CopyIcon class="size-3.5" />
        </Button>
        <Button
          data-selection-action="bring_forward"
          title="Bring to Front"
          class="px-1.5"
          onclick={() => p.onRunAction("arrange.bring_forward")}
        >
          <ArrowUp class="size-3.5" />
        </Button>
        <Button
          data-selection-action="send_backward"
          title="Send to Back"
          class="px-1.5"
          onclick={() => p.onRunAction("arrange.send_backward")}
        >
          <ArrowDown class="size-3.5" />
        </Button>
        <Button
          data-selection-action="delete"
          title="Delete"
          class="px-1.5 text-red-500 hover:bg-red-500/10 hover:text-red-500"
          onclick={() => p.onRunAction("edit.delete_selection")}
        >
          <Trash class="size-3.5" />
        </Button>
      </div>
    {/if}
  </FloatingBar>
</div>
