<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import SelectionTextSizeControl from "#lib/components/SelectionTextSizeControl.svelte";
  import { Button, Icon, Separator } from "@context/ui";
  import { fontClassForVoice } from "#lib/live-preview-theme";
  import { capCenteredBaselinePx, getStyleSchema, TEXT_SIZING_OPTIONS } from "#lib/selection-style";
  import type { TextAlign, TextFont, TextSizing, TextStyleView } from "#lib/wasm/bridge";

  interface Props {
    textStyle: TextStyleView;
    onSetFont: (font: TextFont) => void;
    onSetAlign: (align: TextAlign) => void;
    onSetTextSizing: (sizing: TextSizing) => void;
    onSetTextSize: (sizePx: number) => void;
    onAdjustSize: (deltaPx: number) => void;
  }

  const p: Props = $props();
  const copyStore = getCopyStore();
  const styleSchema = $derived(getStyleSchema());
  const voicePillBaselinePx = $derived(capCenteredBaselinePx(28, 12, styleSchema));
</script>

{#each styleSchema.voices as f (f.id)}
  <CanvasTooltip label="{f.label} font" side="top">
    <Button
      data-font-choice={f.id}
      variant={p.textStyle.font === f.id ? "default" : "ghost"}
      aria-pressed={p.textStyle.font === f.id}
      aria-label="{f.label} font"
      class="px-2 text-xs font-sans"
      onclick={() => p.onSetFont(f.id)}
    >
      <span class="inline-flex h-7 items-baseline">
        <span aria-hidden="true" class="w-0 shrink-0" style:height="{voicePillBaselinePx}px"></span>
        <span class="leading-none {fontClassForVoice(f.id)}">{f.label}</span>
      </span>
    </Button>
  </CanvasTooltip>
{/each}

<Separator />

<SelectionTextSizeControl
  baseFontSize={p.textStyle.base_font_size}
  onSetTextSize={p.onSetTextSize}
  onAdjustSize={p.onAdjustSize}
/>

<Separator />

<CanvasTooltip label="Align left" side="top">
  <Button
    variant={p.textStyle.align === "left" ? "default" : "ghost"}
    aria-pressed={p.textStyle.align === "left"}
    aria-label="Align left"
    class="px-1.5"
    onclick={() => p.onSetAlign("left")}
  >
    <Icon name="text-align-left" class="size-3.5" />
  </Button>
</CanvasTooltip>
<CanvasTooltip label="Align center" side="top">
  <Button
    variant={p.textStyle.align === "center" ? "default" : "ghost"}
    aria-pressed={p.textStyle.align === "center"}
    aria-label="Align center"
    class="px-1.5"
    onclick={() => p.onSetAlign("center")}
  >
    <Icon name="text-align-center" class="size-3.5" />
  </Button>
</CanvasTooltip>
<CanvasTooltip label="Align right" side="top">
  <Button
    variant={p.textStyle.align === "right" ? "default" : "ghost"}
    aria-pressed={p.textStyle.align === "right"}
    aria-label="Align right"
    class="px-1.5"
    onclick={() => p.onSetAlign("right")}
  >
    <Icon name="text-align-right" class="size-3.5" />
  </Button>
</CanvasTooltip>

<Separator />

<div
  class="inline-flex shrink-0 items-center gap-0.5"
  role="group"
  aria-label="Text sizing"
  data-text-sizing-group
  data-mixed={p.textStyle.sizing === null ? "" : undefined}
>
  {#each TEXT_SIZING_OPTIONS as opt (opt.id)}
    {@const active = p.textStyle.sizing === opt.id}
    {@const label = copyText(copyStore, opt.copyId).text}
    <CanvasTooltip copyId={opt.copyId} side="top">
      <Button
        data-text-sizing={opt.id}
        variant={active ? "default" : "ghost"}
        aria-pressed={active}
        aria-label={label}
        class="px-1.5"
        onclick={() => p.onSetTextSizing(opt.id)}
      >
        {#if opt.id === "auto_width"}
          <Icon name="move-h" class="size-3.5" />
        {:else if opt.id === "auto_height"}
          <Icon name="move-v" class="size-3.5" />
        {:else}
          <Icon name="scan" class="size-3.5" />
        {/if}
      </Button>
    </CanvasTooltip>
  {/each}
</div>
