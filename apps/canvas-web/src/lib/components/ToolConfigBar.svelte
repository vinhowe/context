<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Plus } from "@lucide/svelte";
  import { hexToOklch, oklchToCss } from "#lib/color";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import type { ToolMode } from "#lib/input";
  import type { EraserMode, ToolPrefsSnapshot } from "#lib/wasm/bridge";

  interface Props {
    toolMode: ToolMode;
    prefs: ToolPrefsSnapshot;
    onSelectPenPreset: (index: number) => void;
    onSetPenPresetWidth: (index: number, width: number) => void;
    onSelectEraserPreset: (index: number) => void;
    onSetEraserPresetRadius: (index: number, radius: number) => void;
    onSetEraserMode: (mode: EraserMode) => void;
    onSelectColor: (index: number) => void;
    onAddColorOklch: (l: number, c: number, h: number) => void;
  }

  const {
    toolMode,
    prefs,
    onSelectPenPreset,
    onSetPenPresetWidth,
    onSelectEraserPreset,
    onSetEraserPresetRadius,
    onSetEraserMode,
    onSelectColor,
    onAddColorOklch,
  }: Props = $props();

  let editingPenSlot = $state<number | null>(null);
  let editingEraserSlot = $state<number | null>(null);

  function handlePenPresetClick(idx: number): void {
    if (prefs.active_pen_preset === idx) {
      editingPenSlot = editingPenSlot === idx ? null : idx;
    } else {
      editingPenSlot = null;
      onSelectPenPreset(idx);
    }
  }

  function handleEraserPresetClick(idx: number): void {
    if (prefs.active_eraser_preset === idx) {
      editingEraserSlot = editingEraserSlot === idx ? null : idx;
    } else {
      editingEraserSlot = null;
      onSelectEraserPreset(idx);
    }
  }

  function handleColorInput(e: Event): void {
    const input = e.currentTarget as HTMLInputElement;
    const oklch = hexToOklch(input.value);
    onAddColorOklch(oklch.l, oklch.c, oklch.h);
  }
</script>

{#if toolMode === "ink"}
  <div data-tool-config-bar class="pointer-events-auto flex max-w-full flex-col items-center gap-2">
    {#if editingPenSlot !== null}
      {@const slot = editingPenSlot}
      {@const val = prefs.pen_presets[slot] ?? 4}
      <div
        class="flex w-52 max-w-[calc(100vw-24px)] flex-col gap-2 rounded-[var(--radius-panel)] border border-border bg-surface/95 p-3 shadow-sm backdrop-blur-md [@media(max-height:520px)]:p-2"
      >
        <div class="flex items-baseline justify-between text-xs">
          <span class="font-medium"><Copy id="tool.pen_size" /></span>
          <span class="tabular-nums text-muted-foreground">{val.toFixed(1)} px</span>
        </div>
        <input
          type="range"
          min="1"
          max="24"
          step="0.5"
          value={val}
          class="w-full accent-foreground"
          oninput={(e) => onSetPenPresetWidth(slot, Number(e.currentTarget.value))}
        />
      </div>
    {/if}

    <FloatingBar class="no-scrollbar max-w-full overflow-x-auto touch-pan-x md:overflow-visible">
      {#each prefs.pen_presets as width, idx (idx)}
        {@const active = prefs.active_pen_preset === idx}
        {@const diameter = Math.max(4, Math.min(16, width * 1.15 + 2.5))}
        <CanvasTooltip label="Pen {width.toFixed(1)} px" side="top">
          <Button
            variant={active ? "default" : "ghost"}
            aria-pressed={active}
            aria-label="Pen preset {idx + 1}: {width.toFixed(1)} px"
            class="w-7 px-0"
            onclick={() => handlePenPresetClick(idx)}
          >
            <span class="block rounded-full bg-current" style:width="{diameter}px" style:height="{diameter}px"></span>
          </Button>
        </CanvasTooltip>
      {/each}

      <Separator />

      {#each prefs.color_presets as color, idx (idx)}
        {@const active = prefs.active_color_index === idx}
        <CanvasTooltip label="Ink color {idx + 1}" side="top">
          <button
            type="button"
            aria-label="Ink color {idx + 1}"
            aria-pressed={active}
            class="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-muted"
            onclick={() => onSelectColor(idx)}
          >
            <span
              class="block size-4 rounded-full border border-foreground/20 {active
                ? 'ring-2 ring-foreground ring-offset-1 ring-offset-surface'
                : ''}"
              style:background={oklchToCss(color)}
            ></span>
          </button>
        </CanvasTooltip>
      {/each}

      <CanvasTooltip copyId="tool.add_color" side="top" align="end">
        <label
          class="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground transition-colors hover:bg-muted"
        >
          <Plus class="size-3.5" />
          <span class="sr-only"><Copy id="tool.add_color" /></span>
          <input type="color" value="#6355e8" class="sr-only" onchange={handleColorInput} />
        </label>
      </CanvasTooltip>
    </FloatingBar>
  </div>
{:else if toolMode === "eraser"}
  <div data-tool-config-bar class="pointer-events-auto flex max-w-full flex-col items-center gap-2">
    {#if editingEraserSlot !== null}
      {@const slot = editingEraserSlot}
      {@const val = prefs.eraser_presets[slot] ?? 16}
      <div
        class="flex w-52 max-w-[calc(100vw-24px)] flex-col gap-2 rounded-[var(--radius-panel)] border border-border bg-surface/95 p-3 shadow-sm backdrop-blur-md [@media(max-height:520px)]:p-2"
      >
        <div class="flex items-baseline justify-between text-xs">
          <span class="font-medium"><Copy id="tool.eraser_radius" /></span>
          <span class="tabular-nums text-muted-foreground">{Math.round(val)} px</span>
        </div>
        <input
          type="range"
          min="4"
          max="64"
          step="1"
          value={val}
          class="w-full accent-foreground"
          oninput={(e) => onSetEraserPresetRadius(slot, Number(e.currentTarget.value))}
        />
      </div>
    {/if}

    <FloatingBar class="no-scrollbar max-w-full overflow-x-auto touch-pan-x md:overflow-visible">
      {#each prefs.eraser_presets as radius, idx (idx)}
        {@const active = prefs.active_eraser_preset === idx}
        {@const diameter = Math.max(7, Math.min(18, radius * 0.28 + 5))}
        <CanvasTooltip label="Eraser {Math.round(radius)} px" side="top">
          <Button
            variant={active ? "default" : "ghost"}
            aria-pressed={active}
            aria-label="Eraser preset {idx + 1}: {Math.round(radius)} px"
            class="w-7 px-0"
            onclick={() => handleEraserPresetClick(idx)}
          >
            <span
              class="block rounded-full border-[1.5px] border-current"
              style:width="{diameter}px"
              style:height="{diameter}px"
            ></span>
          </Button>
        </CanvasTooltip>
      {/each}

      <Separator />

      <CanvasTooltip label="Erase parts of strokes" side="top">
        <Button
          variant={prefs.eraser_mode === "vector_split" ? "default" : "ghost"}
          aria-pressed={prefs.eraser_mode === "vector_split"}
          onclick={() => onSetEraserMode("vector_split")}
        >
          <Copy id="eraser.mode_pixel" />
        </Button>
      </CanvasTooltip>

      <CanvasTooltip label="Erase whole strokes" side="top" align="end">
        <Button
          variant={prefs.eraser_mode === "whole_stroke" ? "default" : "ghost"}
          aria-pressed={prefs.eraser_mode === "whole_stroke"}
          onclick={() => onSetEraserMode("whole_stroke")}
        >
          <Copy id="eraser.mode_stroke" />
        </Button>
      </CanvasTooltip>
    </FloatingBar>
  </div>
{/if}
