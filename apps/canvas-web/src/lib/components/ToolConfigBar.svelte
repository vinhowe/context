<script lang="ts">
  import { Copy } from "@context/dev-review";
  import type { PrefsActions } from "#lib/canvas-actions";
  import { adaptOklchForTheme, hexToOklch } from "#lib/color";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import ColorSwatch from "#lib/components/ColorSwatch.svelte";
  import ToolbarIconButton from "#lib/components/ToolbarIconButton.svelte";
  import { Button, FloatingBar, Icon, type IconName } from "@context/ui";
  import type { ToolMode } from "#lib/input";
  import type { EraserMode, ToolPrefsSnapshot } from "#lib/wasm/bridge";

  interface Props {
    toolMode: ToolMode;
    prefs: ToolPrefsSnapshot;
    isDark?: boolean;
    prefsActions: PrefsActions;
    onRunAction: (actionId: string) => void;
  }

  const DRAW_MODES: readonly {
    id: "pen" | "highlighter";
    actionId: string;
    copyId: string;
    shortcut: string;
    icon: IconName;
  }[] = [
    { id: "pen", actionId: "tool.ink", copyId: "tool.pen_mode", shortcut: "P", icon: "pen" },
    {
      id: "highlighter",
      actionId: "tool.highlighter",
      copyId: "tool.highlighter_mode",
      shortcut: "⇧P",
      icon: "highlighter",
    },
  ];

  const ERASER_MODES: readonly {
    id: EraserMode;
    tooltip: string;
    copyId: string;
    align?: "center" | "end";
  }[] = [
    { id: "vector_split", tooltip: "Erase parts of strokes", copyId: "eraser.mode_pixel" },
    { id: "whole_stroke", tooltip: "Erase whole strokes", copyId: "eraser.mode_stroke", align: "end" },
  ];

  const { toolMode, prefs, isDark = false, prefsActions, onRunAction }: Props = $props();

  let editingPenSlot = $state<number | null>(null);
  let editingEraserSlot = $state<number | null>(null);

  const isHighlighter = $derived(toolMode === "highlighter");
  const drawPresets = $derived(isHighlighter ? (prefs.highlighter_presets ?? [16, 24, 40]) : prefs.pen_presets);
  const activeDrawSlot = $derived(isHighlighter ? (prefs.active_highlighter_preset ?? 1) : prefs.active_pen_preset);

  function handlePenPresetClick(idx: number): void {
    if (activeDrawSlot === idx) {
      editingPenSlot = editingPenSlot === idx ? null : idx;
    } else {
      editingPenSlot = null;
      if (isHighlighter) prefsActions.selectHighlighterPreset(idx);
      else prefsActions.selectPenPreset(idx);
    }
  }

  function handleEraserPresetClick(idx: number): void {
    if (prefs.active_eraser_preset === idx) {
      editingEraserSlot = editingEraserSlot === idx ? null : idx;
    } else {
      editingEraserSlot = null;
      prefsActions.selectEraserPreset(idx);
    }
  }

  function handleColorInput(e: Event): void {
    const input = e.currentTarget as HTMLInputElement;
    const oklch = hexToOklch(input.value);
    prefsActions.addColorOklch(oklch.l, oklch.c, oklch.h);
  }
</script>

{#snippet sizeSlider(
  labelCopyId: string,
  val: number,
  display: string | number,
  min: number,
  max: number,
  step: number,
  onInput: (next: number) => void,
)}
  <div
    class="surface-pod flex w-52 max-w-[calc(100vw-24px)] flex-col gap-2 rounded-pod border p-3 [@media(max-height:520px)]:p-2"
  >
    <div class="flex items-baseline justify-between text-xs">
      <span class="font-medium"><Copy id={labelCopyId} /></span>
      <span class="tabular-nums text-muted-foreground">
        <Copy id="tool.size_px" params={{ value: display }} />
      </span>
    </div>
    <input
      type="range"
      {min}
      {max}
      {step}
      value={val}
      class="w-full accent-foreground"
      oninput={(e) => onInput(Number(e.currentTarget.value))}
    />
  </div>
{/snippet}

{#if toolMode === "ink" || toolMode === "highlighter"}
  <div data-tool-config-bar class="pointer-events-auto flex max-w-full flex-col items-center gap-2">
    {#if editingPenSlot !== null}
      {@const slot = editingPenSlot}
      {@const val = drawPresets[slot] ?? (isHighlighter ? 24 : 4)}
      {@render sizeSlider(
        isHighlighter ? "tool.highlighter_size" : "tool.pen_size",
        val,
        val.toFixed(1),
        isHighlighter ? 8 : 1,
        isHighlighter ? 64 : 24,
        isHighlighter ? 2 : 0.5,
        (w) =>
          isHighlighter ? prefsActions.setHighlighterPresetWidth(slot, w) : prefsActions.setPenPresetWidth(slot, w),
      )}
    {/if}

    <div data-pod-plane class="flex max-w-full items-center gap-1.5 sm:gap-2">
      <FloatingBar class="shrink-0 gap-0.5">
        {#each DRAW_MODES as mode (mode.id)}
          <ToolbarIconButton
            icon={mode.icon}
            copyId={mode.copyId}
            shortcut={mode.shortcut}
            active={mode.id === "highlighter" ? isHighlighter : !isHighlighter}
            data-draw-mode={mode.id}
            class="w-7 px-0"
            onclick={() => {
              editingPenSlot = null;
              onRunAction(mode.actionId);
            }}
          />
        {/each}
      </FloatingBar>

      <FloatingBar class="shrink-0 gap-0.5">
        {#each drawPresets as width, idx (idx)}
          {@const active = activeDrawSlot === idx}
          {@const diameter = isHighlighter
            ? Math.max(6, Math.min(18, width * 0.35 + 4))
            : Math.max(4, Math.min(16, width * 1.15 + 2.5))}
          <CanvasTooltip label="{isHighlighter ? 'Highlighter' : 'Pen'} {width.toFixed(1)} px" side="top">
            <Button
              variant={active ? "default" : "ghost"}
              aria-pressed={active}
              aria-label="{isHighlighter ? 'Highlighter' : 'Pen'} preset {idx + 1}: {width.toFixed(1)} px"
              class="w-7 px-0"
              onclick={() => handlePenPresetClick(idx)}
            >
              <span
                class="block rounded-full bg-current"
                class:opacity-55={isHighlighter}
                style:width="{diameter}px"
                style:height="{diameter}px"
              ></span>
            </Button>
          </CanvasTooltip>
        {/each}
      </FloatingBar>

      <FloatingBar class="no-scrollbar max-w-full gap-0.5 touch-pan-x max-md:overflow-x-auto">
        {#each prefs.color_presets as color, idx (idx)}
          <ColorSwatch
            color={adaptOklchForTheme(color, isDark)}
            active={prefs.active_color_index === idx}
            label="Ink color {idx + 1}"
            onclick={() => prefsActions.selectColor(idx)}
          />
        {/each}

        <CanvasTooltip copyId="tool.add_color" side="top" align="end">
          <label
            class="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-control text-foreground transition-colors hover:bg-(--btn-ghost-hover)"
          >
            <Icon name="plus" class="size-3.5" />
            <span class="sr-only"><Copy id="tool.add_color" /></span>
            <input type="color" value="#6355e8" class="sr-only" onchange={handleColorInput} />
          </label>
        </CanvasTooltip>
      </FloatingBar>
    </div>
  </div>
{:else if toolMode === "eraser"}
  <div data-tool-config-bar class="pointer-events-auto flex max-w-full flex-col items-center gap-2">
    {#if editingEraserSlot !== null}
      {@const slot = editingEraserSlot}
      {@const val = prefs.eraser_presets[slot] ?? 16}
      {@render sizeSlider("tool.eraser_radius", val, Math.round(val), 4, 64, 1, (r) =>
        prefsActions.setEraserPresetRadius(slot, r),
      )}
    {/if}

    <div data-pod-plane class="flex max-w-full items-center gap-1.5 sm:gap-2">
      <FloatingBar class="shrink-0 gap-0.5">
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
      </FloatingBar>

      <FloatingBar class="shrink-0 gap-0.5">
        {#each ERASER_MODES as mode (mode.id)}
          <CanvasTooltip label={mode.tooltip} side="top" align={mode.align ?? "center"}>
            <Button
              variant={prefs.eraser_mode === mode.id ? "default" : "ghost"}
              aria-pressed={prefs.eraser_mode === mode.id}
              onclick={() => prefsActions.setEraserMode(mode.id)}
            >
              <Copy id={mode.copyId} />
            </Button>
          </CanvasTooltip>
        {/each}
      </FloatingBar>
    </div>
  </div>
{/if}
