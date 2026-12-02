<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Button } from "@context/ui";
  import { Check, ChevronDown, Minus, Plus } from "@lucide/svelte";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import {
    formatTextSizeTrigger,
    matchingTextSizePreset,
    parseCustomTextSize,
    TEXT_FONT_SIZE_MAX_PX,
    TEXT_FONT_SIZE_MIN_PX,
    TEXT_SIZE_PRESETS,
  } from "#lib/selection-style";
  import type { MixedValue } from "#lib/wasm/types";

  interface Props {
    baseFontSize: MixedValue<number>;
    onSetTextSize: (sizePx: number) => void;
    onAdjustSize: (deltaPx: number) => void;
  }

  const p: Props = $props();
  const copyStore = getCopyStore();
  const customInputId = $props.id();

  let open = $state(false);
  let containerEl = $state<HTMLDivElement | null>(null);
  let popoverEl = $state<HTMLDivElement | null>(null);
  let menuPos = $state<{ left: number; bottom: number } | null>(null);
  let draftSize = $state("");
  let draftDirty = $state(false);

  const activePreset = $derived(matchingTextSizePreset(p.baseFontSize));
  const triggerLabel = $derived(copyText(copyStore, "text_size.presets_label").text);
  const customLabel = $derived(copyText(copyStore, "text_size.custom_label").text);
  const triggerDisplay = $derived(formatTextSizeTrigger(p.baseFontSize));
  const triggerAriaLabel = $derived.by(() => {
    if (p.baseFontSize === null) return `${triggerLabel}: Mixed`;
    const rounded = Math.round(p.baseFontSize);
    if (!activePreset) return `${triggerLabel}: ${String(rounded)} pt`;
    const presetName = copyText(copyStore, activePreset.copyId).text;
    return `${triggerLabel}: ${presetName}, ${String(rounded)} pt`;
  });

  function updateMenuPos(): void {
    const rect = containerEl?.getBoundingClientRect();
    if (!rect) return;
    const halfWidth = 104;
    menuPos = {
      left: Math.min(Math.max(rect.left + rect.width / 2, halfWidth + 8), window.innerWidth - halfWidth - 8),
      bottom: Math.max(8, window.innerHeight - rect.top + 8),
    };
  }

  function syncDraftFromProps(): void {
    draftSize = p.baseFontSize === null ? "" : String(Math.round(p.baseFontSize));
    draftDirty = false;
  }

  function commitDraft(closeAfter: boolean): void {
    const parsed = parseCustomTextSize(draftSize);
    if (parsed !== null) {
      p.onSetTextSize(parsed);
      draftSize = String(parsed);
    }
    draftDirty = false;
    if (closeAfter) open = false;
  }

  function closePopover(commitIfDirty: boolean): void {
    if (commitIfDirty && draftDirty) {
      commitDraft(false);
    }
    open = false;
  }

  function toggleOpen(): void {
    if (open) {
      closePopover(true);
    } else {
      syncDraftFromProps();
      open = true;
    }
  }

  function choosePreset(sizePx: number): void {
    draftDirty = false;
    p.onSetTextSize(sizePx);
    open = false;
  }

  function handleCustomSubmit(e: SubmitEvent): void {
    e.preventDefault();
    commitDraft(true);
  }

  function stepDraft(delta: number): void {
    const base = parseCustomTextSize(draftSize) ?? (p.baseFontSize === null ? 16 : Math.round(p.baseFontSize));
    const next = Math.min(TEXT_FONT_SIZE_MAX_PX, Math.max(TEXT_FONT_SIZE_MIN_PX, base + delta));
    draftSize = String(next);
    draftDirty = false;
    p.onSetTextSize(next);
  }

  function handleInputKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.stopPropagation();
      closePopover(false);
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 2 : 1;
      stepDraft(e.key === "ArrowUp" ? step : -step);
    }
  }

  // invariant-ignore: no-unreasoned-effect -- syncs top-layer DOM Popover API open/close state with `open`
  $effect(() => {
    const el = popoverEl;
    if (!open || !el) return;
    if (el.isConnected && typeof el.showPopover === "function" && !el.matches(":popover-open")) {
      el.showPopover();
    }
    return () => {
      if (typeof el.hidePopover === "function" && el.matches(":popover-open")) {
        el.hidePopover();
      }
    };
  });

  // invariant-ignore: no-unreasoned-effect -- attaches window outside-click, Escape, and resize listeners while popover is open
  $effect(() => {
    if (!open) {
      menuPos = null;
      return;
    }
    updateMenuPos();
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (containerEl?.contains(target) || popoverEl?.contains(target)) return;
      closePopover(true);
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closePopover(false);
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
      data-preset={activePreset?.id ?? undefined}
      data-mixed={p.baseFontSize === null ? "" : undefined}
      variant={open ? "default" : "ghost"}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-label={triggerAriaLabel}
      class="min-w-10 gap-0.5 px-1.5 text-xs tabular-nums"
      onclick={toggleOpen}
    >
      <span>{triggerDisplay}</span>
      <ChevronDown class="size-3 opacity-60" aria-hidden="true" />
    </Button>
  </CanvasTooltip>

  <CanvasTooltip label="Larger text" side="top">
    <Button variant="ghost" aria-label="Larger text" class="px-1.5" onclick={() => p.onAdjustSize(2)}>
      <Plus class="size-3.5" />
    </Button>
  </CanvasTooltip>

  {#if open}
    <!-- Concentric top-layer popover: p-1 (4px) + rounded-control (6px) rows -> rounded-panel (10px) -->
    <div
      bind:this={popoverEl}
      popover="manual"
      role="group"
      aria-label={triggerLabel}
      data-font-size-presets
      style:left={menuPos ? `${menuPos.left}px` : undefined}
      style:bottom={menuPos ? `${menuPos.bottom}px` : undefined}
      style:visibility={menuPos ? "visible" : "hidden"}
      class="text-size-popover pointer-events-auto w-52 -translate-x-1/2 flex-col gap-0.5 rounded-panel border border-border bg-surface/95 p-1 shadow-md backdrop-blur"
    >
      <div role="menu" aria-label={triggerLabel} class="flex flex-col gap-0.5">
        {#each TEXT_SIZE_PRESETS as preset (preset.id)}
          {@const active = activePreset?.id === preset.id}
          <button
            type="button"
            role="menuitemradio"
            aria-checked={active}
            data-font-size-preset={preset.sizePx}
            data-font-size-preset-id={preset.id}
            class="ui-trim flex h-7 w-full items-center justify-between gap-2 rounded-control px-2 text-xs font-medium transition-colors {active
              ? 'bg-primary text-primary-foreground'
              : 'text-foreground hover:bg-muted'}"
            onclick={() => choosePreset(preset.sizePx)}
          >
            <span class="inline-flex items-center gap-2">
              <span
                class="w-5 text-left text-2xs font-semibold {active
                  ? 'text-primary-foreground/90'
                  : 'text-muted-foreground'}"
              >
                {preset.shortLabel}
              </span>
              <span><Copy id={preset.copyId} /></span>
            </span>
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

      <div role="separator" class="my-0.5 h-px bg-border"></div>

      <form onsubmit={handleCustomSubmit} class="flex items-center justify-between gap-2 px-2 py-1">
        <label for={customInputId} class="ui-trim text-xs font-medium text-muted-foreground">
          <Copy id="text_size.custom_label" />
        </label>
        <div class="inline-flex items-center gap-1">
          <input
            id={customInputId}
            data-font-size-input
            type="text"
            inputmode="numeric"
            autocomplete="off"
            spellcheck="false"
            aria-label="{customLabel} {triggerLabel} (pt)"
            placeholder={p.baseFontSize === null ? "Mixed" : "16"}
            bind:value={draftSize}
            oninput={() => {
              draftDirty = true;
            }}
            onkeydown={handleInputKeyDown}
            class="h-6 w-14 rounded-control border border-border bg-background px-1.5 text-right text-xs tabular-nums text-foreground outline-none focus:border-foreground"
          />
          <span class="ui-trim text-xs text-muted-foreground select-none"><Copy id="text_size.unit_pt" /></span>
        </div>
      </form>
    </div>
  {/if}
</div>

<style>
  .text-size-popover {
    position: fixed;
    inset: auto;
    margin: 0;
  }

  .text-size-popover:popover-open {
    display: flex;
  }
</style>
