<script lang="ts">
  import {
    ArrowDown,
    ArrowUp,
    Copy as CopyIcon,
    Minus,
    Plus,
    Square,
    TextAlignCenter,
    TextAlignEnd,
    TextAlignStart,
    Trash,
    Type,
  } from "@lucide/svelte";
  import { type OklchColor, oklchToCss } from "#lib/color";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import { fontClassForVoice } from "#lib/live-preview-theme";
  import type { CardStyle, InkStyleView, TextAlign, TextFont } from "#lib/wasm/bridge";

  interface Props {
    hasSelection: boolean;
    isEditing: boolean;
    textStyle: CardStyle | null;
    inkStyle: InkStyleView | null;
    colorPresets: OklchColor[];
    onSetFont: (font: TextFont) => void;
    onSetAlign: (align: TextAlign) => void;
    onAdjustSize: (deltaPx: number) => void;
    onToggleChrome: () => void;
    onSetInkColor: (l: number, c: number, h: number) => void;
    onAdjustInkWidth: (delta: number) => void;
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
  class="pointer-events-none fixed inset-x-0 bottom-4 z-20 flex justify-center px-4"
  onmousedown={preventFocusLoss}
>
  <FloatingBar>
    {#if p.textStyle}
      {#each FONTS as f (f.id)}
        <Button
          data-font-choice={f.id}
          variant={p.textStyle.font === f.id ? "default" : "ghost"}
          aria-pressed={p.textStyle.font === f.id}
          class="px-2 text-xs {fontClassForVoice(f.id)}"
          onclick={() => p.onSetFont(f.id)}
        >
          {f.label}
        </Button>
      {/each}

      <Separator />

      <Button title="Smaller text" class="px-1.5" onclick={() => p.onAdjustSize(-2)}>
        <Minus class="size-3.5" />
      </Button>
      <span class="inline-flex h-7 min-w-8 items-center justify-center text-xs tabular-nums text-muted-foreground">
        {Math.round(p.textStyle.base_font_size)}
      </span>
      <Button title="Larger text" class="px-1.5" onclick={() => p.onAdjustSize(2)}>
        <Plus class="size-3.5" />
      </Button>

      <Separator />

      <Button
        variant={p.textStyle.align === "left" ? "default" : "ghost"}
        aria-pressed={p.textStyle.align === "left"}
        title="Align left"
        class="px-1.5"
        onclick={() => p.onSetAlign("left")}
      >
        <TextAlignStart class="size-3.5" />
      </Button>
      <Button
        variant={p.textStyle.align === "center" ? "default" : "ghost"}
        aria-pressed={p.textStyle.align === "center"}
        title="Align center"
        class="px-1.5"
        onclick={() => p.onSetAlign("center")}
      >
        <TextAlignCenter class="size-3.5" />
      </Button>
      <Button
        variant={p.textStyle.align === "right" ? "default" : "ghost"}
        aria-pressed={p.textStyle.align === "right"}
        title="Align right"
        class="px-1.5"
        onclick={() => p.onSetAlign("right")}
      >
        <TextAlignEnd class="size-3.5" />
      </Button>

      <Separator />

      <Button
        data-toggle-chrome
        variant="ghost"
        title={p.textStyle.chrome === "loose" ? "Wrap in Card" : "Convert to Loose Text"}
        class="gap-1.5 px-2 text-xs"
        onclick={p.onToggleChrome}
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
        <Separator />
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
            onclick={() => p.onSetInkColor(swatch.l, swatch.c, swatch.h)}
          ></button>
        {/each}
      </div>
      <Button title="Thinner stroke" class="px-1.5" onclick={() => p.onAdjustInkWidth(-1)}>
        <Minus class="size-3.5" />
      </Button>
      <span class="inline-flex h-7 min-w-7 items-center justify-center text-xs tabular-nums text-muted-foreground">
        {Math.round(p.inkStyle.base_width)}
      </span>
      <Button title="Thicker stroke" class="px-1.5" onclick={() => p.onAdjustInkWidth(1)}>
        <Plus class="size-3.5" />
      </Button>
    {/if}

    {#if !p.isEditing && p.hasSelection}
      {#if p.textStyle !== null || p.inkStyle !== null}
        <Separator />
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
        onclick={() => p.onRunAction("edit.bring_forward")}
      >
        <ArrowUp class="size-3.5" />
      </Button>
      <Button
        data-selection-action="send_backward"
        title="Send to Back"
        class="px-1.5"
        onclick={() => p.onRunAction("edit.send_backward")}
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
