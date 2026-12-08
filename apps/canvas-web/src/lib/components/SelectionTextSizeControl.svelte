<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Button, Icon } from "@context/ui";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import TopLayerPopover from "#lib/components/TopLayerPopover.svelte";
  import {
    formatTextSizeTrigger,
    getStyleSchema,
    matchingTextSizePreset,
    parseCustomTextSize,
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
  let draftSize = $state("");
  let draftDirty = $state(false);

  const styleSchema = $derived(getStyleSchema());
  const activePreset = $derived(matchingTextSizePreset(p.baseFontSize, styleSchema.textSizePresets));
  const triggerLabel = $derived(copyText(copyStore, "text_size.presets_label").text);
  const customLabel = $derived(copyText(copyStore, "text_size.custom_label").text);
  const smallerTextLabel = $derived(copyText(copyStore, "text_size.smaller").text);
  const largerTextLabel = $derived(copyText(copyStore, "text_size.larger").text);
  const triggerDisplay = $derived(formatTextSizeTrigger(p.baseFontSize));
  const triggerAriaLabel = $derived.by(() => {
    if (p.baseFontSize === null) return `${triggerLabel}: Mixed`;
    const rounded = Math.round(p.baseFontSize);
    if (!activePreset) return `${triggerLabel}: ${String(rounded)} pt`;
    const presetName = copyText(copyStore, activePreset.copyId).text;
    return `${triggerLabel}: ${presetName}, ${String(rounded)} pt`;
  });

  function syncDraftFromProps(): void {
    draftSize = p.baseFontSize === null ? "" : String(Math.round(p.baseFontSize));
    draftDirty = false;
  }

  function restoreEditorFocusIfActive(): void {
    const cm = document.querySelector<HTMLElement>("[data-card-editor] .cm-content");
    cm?.focus();
  }

  function commitDraft(closeAfter: boolean, restoreFocus = false): void {
    const parsed = parseCustomTextSize(draftSize);
    if (parsed !== null) {
      p.onSetTextSize(parsed);
      draftSize = String(parsed);
    }
    draftDirty = false;
    if (closeAfter) {
      open = false;
      if (restoreFocus) restoreEditorFocusIfActive();
    }
  }

  function closePopover(commitIfDirty: boolean, restoreFocus = false): void {
    if (commitIfDirty && draftDirty) {
      commitDraft(false);
    }
    open = false;
    if (restoreFocus) restoreEditorFocusIfActive();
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
    restoreEditorFocusIfActive();
  }

  function handleCustomSubmit(e: SubmitEvent): void {
    e.preventDefault();
    commitDraft(true, true);
  }

  function stepDraft(delta: number): void {
    const schema = getStyleSchema();
    const base = parseCustomTextSize(draftSize, schema) ?? (p.baseFontSize === null ? 16 : Math.round(p.baseFontSize));
    const next = Math.min(schema.textFontSizeMaxPx, Math.max(schema.textFontSizeMinPx, base + delta));
    draftSize = String(next);
    draftDirty = false;
    p.onSetTextSize(next);
  }

  function handleInputKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.stopPropagation();
      closePopover(false, true);
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 2 : 1;
      stepDraft(e.key === "ArrowUp" ? step : -step);
    }
  }
</script>

<div bind:this={containerEl} class="relative inline-flex shrink-0 items-center gap-0.5">
  <CanvasTooltip label={smallerTextLabel} side="top">
    <Button variant="ghost" aria-label={smallerTextLabel} class="px-1.5" onclick={() => p.onAdjustSize(-2)}>
      <Icon name="minus" class="size-3.5" />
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
      <Icon name="chevron-down" class="size-3 opacity-60" aria-hidden="true" />
    </Button>
  </CanvasTooltip>

  <CanvasTooltip label={largerTextLabel} side="top">
    <Button variant="ghost" aria-label={largerTextLabel} class="px-1.5" onclick={() => p.onAdjustSize(2)}>
      <Icon name="plus" class="size-3.5" />
    </Button>
  </CanvasTooltip>

  <TopLayerPopover
    {open}
    anchorEl={containerEl}
    ariaLabel={triggerLabel}
    dataAttr="font-size-presets"
    class="w-52 gap-0.5"
    onDismiss={(reason) => closePopover(reason === "outside", reason === "escape")}
  >
    <div data-font-size-presets class="flex flex-col gap-0.5">
      <div role="menu" aria-label={triggerLabel} class="flex flex-col gap-0.5">
        {#each styleSchema.textSizePresets as preset (preset.id)}
          {@const active = activePreset?.id === preset.id}
          <button
            type="button"
            role="menuitemradio"
            aria-checked={active}
            data-font-size-preset={preset.sizePx}
            data-font-size-preset-id={preset.id}
            class="ui-trim flex h-7 w-full items-center justify-between gap-2 rounded-control px-2 text-xs font-medium transition-colors {active
              ? 'surface-pod-active'
              : 'text-foreground hover:bg-(--btn-ghost-hover)'}"
            onclick={() => choosePreset(preset.sizePx)}
          >
            <span class="inline-flex items-center gap-2">
              <span class="w-5 text-left text-2xs font-semibold {active ? 'opacity-85' : 'text-muted-foreground'}">
                {preset.shortLabel}
              </span>
              <span><Copy id={preset.copyId} /></span>
            </span>
            <span
              class="inline-flex items-center gap-1.5 tabular-nums {active ? 'opacity-85' : 'text-muted-foreground'}"
            >
              <span>{preset.sizePx}</span>
              <span class="inline-flex size-3.5 items-center justify-center">
                {#if active}
                  <Icon name="check" class="size-3.5" />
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
  </TopLayerPopover>
</div>
