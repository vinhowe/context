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
  import SelectionStyleSwatches from "#lib/components/SelectionStyleSwatches.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import { fontClassForVoice } from "#lib/live-preview-theme";
  import { formatMixedNumber, sameOklchSwatch } from "#lib/selection-style";
  import type { ConnectorStyleView, InkStyleView, SectionStyleView, TextFont, TextStyleView } from "#lib/wasm/bridge";

  interface Props {
    hasSelection: boolean;
    isEditing: boolean;
    canGroup: boolean;
    canUngroup: boolean;
    textStyle: TextStyleView | null;
    inkStyle: InkStyleView | null;
    sectionStyle: SectionStyleView | null;
    connectorStyle: ConnectorStyleView | null;
    colorPresets: OklchColor[];
    styleActions: SelectionStyleActions;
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

  function preventFocusLoss(e: MouseEvent): void {
    e.preventDefault();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  data-selection-bar
  data-text-inspector={p.textStyle ? "" : undefined}
  class="pointer-events-none flex max-w-full justify-center"
  onmousedown={preventFocusLoss}
>
  <FloatingBar class="no-scrollbar max-w-full overflow-x-auto touch-pan-x">
    {#if p.textStyle}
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

      <Separator />

      <Button title="Smaller text" class="px-1.5" onclick={() => p.styleActions.adjustSize(-2)}>
        <Minus class="size-3.5" />
      </Button>
      <span
        data-font-size-value
        data-mixed={p.textStyle.base_font_size === null ? "" : undefined}
        class="inline-flex h-7 min-w-8 items-center justify-center px-1 text-xs tabular-nums text-muted-foreground"
      >
        {formatMixedNumber(p.textStyle.base_font_size)}
      </span>
      <Button title="Larger text" class="px-1.5" onclick={() => p.styleActions.adjustSize(2)}>
        <Plus class="size-3.5" />
      </Button>

      <Separator />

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

      <Separator />

      <Button
        data-chrome-choice="card"
        variant={p.textStyle.chrome === "card" ? "default" : "ghost"}
        aria-pressed={p.textStyle.chrome === "card"}
        title="Card frame"
        class="gap-1.5 px-2 text-xs"
        onclick={() => p.styleActions.setChrome("card")}
      >
        <Square class="size-3.5" />
        <span>Card</span>
      </Button>
      <Button
        data-chrome-choice="loose"
        variant={p.textStyle.chrome === "loose" ? "default" : "ghost"}
        aria-pressed={p.textStyle.chrome === "loose"}
        title="Loose text"
        class="gap-1.5 px-2 text-xs"
        onclick={() => p.styleActions.setChrome("loose")}
      >
        <Type class="size-3.5" />
        <span>Loose</span>
      </Button>
    {/if}

    {#if p.inkStyle}
      {#if p.textStyle}
        <Separator />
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
        class="inline-flex h-7 min-w-7 items-center justify-center px-1 text-xs tabular-nums text-muted-foreground"
      >
        {formatMixedNumber(p.inkStyle.base_width)}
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
    />

    {#if !p.isEditing && p.hasSelection}
      {#if p.textStyle !== null || p.inkStyle !== null || p.sectionStyle !== null || p.connectorStyle !== null}
        <Separator />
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
    {/if}
  </FloatingBar>
</div>
