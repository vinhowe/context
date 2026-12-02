<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Check, Minus, Plus } from "@lucide/svelte";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import { Button } from "@context/ui";
  import { formatMixedNumber, matchingTextSizePreset, TEXT_SIZE_PRESETS } from "#lib/selection-style";
  import type { MixedValue } from "#lib/wasm/types";

  interface Props {
    baseFontSize: MixedValue<number>;
    onSetTextSize: (sizePx: number) => void;
    onAdjustSize: (deltaPx: number) => void;
  }

  const p: Props = $props();
  const copyStore = getCopyStore();

  let open = $state(false);
  let containerEl = $state<HTMLDivElement | null>(null);
  let menuPos = $state<{ left: number; bottom: number } | null>(null);

  const activePreset = $derived(matchingTextSizePreset(p.baseFontSize));
  const triggerLabel = $derived(copyText(copyStore, "text_size.presets_label").text);
  const formattedSize = $derived(formatMixedNumber(p.baseFontSize));

  function updateMenuPos(): void {
    const rect = containerEl?.getBoundingClientRect();
    if (!rect) return;
    menuPos = {
      left: Math.min(Math.max(rect.left + rect.width / 2, 88), window.innerWidth - 88),
      bottom: Math.max(8, window.innerHeight - rect.top + 8),
    };
  }

  $effect(() => {
    if (!open) {
      menuPos = null;
      return;
    }
    updateMenuPos();
    const onPointerDown = (e: PointerEvent): void => {
      if (containerEl && e.target instanceof Node && !containerEl.contains(e.target)) {
        open = false;
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        open = false;
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", updateMenuPos);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", updateMenuPos);
    };
  });

  function choosePreset(sizePx: number): void {
    p.onSetTextSize(sizePx);
    open = false;
  }
</script>

<div bind:this={containerEl} class="relative inline-flex shrink-0 items-center gap-0.5">
  <CanvasTooltip label="Smaller text" side="top">
    <Button variant="ghost" aria-label="Smaller text" class="px-1.5" onclick={() => p.onAdjustSize(-2)}>
      <Minus class="size-3.5" />
    </Button>
  </CanvasTooltip>

  <CanvasTooltip copyId="text_size.presets_label" side="top" disabled={open}>
    <Button
      data-font-size-trigger
      data-font-size-value
      data-mixed={p.baseFontSize === null ? "" : undefined}
      variant={open ? "default" : "ghost"}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label="{triggerLabel}: {formattedSize}"
      class="min-w-8 px-1.5 text-xs tabular-nums"
      onclick={() => {
        open = !open;
      }}
    >
      <span>{formattedSize}</span>
    </Button>
  </CanvasTooltip>

  <CanvasTooltip label="Larger text" side="top">
    <Button variant="ghost" aria-label="Larger text" class="px-1.5" onclick={() => p.onAdjustSize(2)}>
      <Plus class="size-3.5" />
    </Button>
  </CanvasTooltip>

  {#if open && menuPos}
    <!-- Concentric popover: p-1 (4px) + rounded-control (6px) rows -> rounded-panel (10px) -->
    <div
      role="menu"
      aria-label={triggerLabel}
      data-font-size-presets
      style:left="{menuPos.left}px"
      style:bottom="{menuPos.bottom}px"
      class="pointer-events-auto fixed z-50 flex w-40 -translate-x-1/2 flex-col gap-0.5 rounded-panel border border-border bg-surface/95 p-1 shadow-md backdrop-blur"
    >
      {#each TEXT_SIZE_PRESETS as preset (preset.id)}
        {@const active = activePreset?.id === preset.id}
        <button
          type="button"
          role="menuitemradio"
          aria-checked={active}
          data-font-size-preset={preset.sizePx}
          class="ui-trim flex h-7 w-full items-center justify-between gap-2 rounded-control px-2 text-xs font-medium transition-colors {active
            ? 'bg-primary text-primary-foreground'
            : 'text-foreground hover:bg-muted'}"
          onclick={() => choosePreset(preset.sizePx)}
        >
          <span><Copy id={preset.copyId} /></span>
          <span
            class="inline-flex items-center gap-1.5 tabular-nums {active
              ? 'text-primary-foreground/90'
              : 'text-muted-foreground'}"
          >
            <span>{preset.sizePx}</span>
            <span class="inline-flex size-3.5 items-center justify-center">
              {#if active}
                <Check class="size-3.5" />
              {/if}
            </span>
          </span>
        </button>
      {/each}
    </div>
  {/if}
</div>
