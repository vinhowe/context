<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import type { SelectionStyleActions } from "#lib/canvas-actions";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import SelectionTextSizeControl from "#lib/components/SelectionTextSizeControl.svelte";
  import ToolbarIconButton from "#lib/components/ToolbarIconButton.svelte";
  import { Button, type IconName, Separator } from "@context/ui";
  import { fontClassForVoice } from "#lib/live-preview-theme";
  import { capCenteredBaselinePx, getStyleSchema, TEXT_SIZING_OPTIONS } from "#lib/selection-style";
  import type { TextAlign, TextSizing, TextStyleView, TextVerticalAlign } from "#lib/wasm/bridge";

  interface Props {
    textStyle: TextStyleView;
    verticalAlign?: TextVerticalAlign | null | undefined;
    showVerticalAlign?: boolean;
    styleActions: SelectionStyleActions;
  }

  const TEXT_ALIGN_OPTIONS: readonly { id: TextAlign; copyId: string; icon: IconName }[] = [
    { id: "left", copyId: "text_align.left", icon: "text-align-left" },
    { id: "center", copyId: "text_align.center", icon: "text-align-center" },
    { id: "right", copyId: "text_align.right", icon: "text-align-right" },
  ];

  const VERTICAL_ALIGN_OPTIONS: readonly { id: TextVerticalAlign; copyId: string; icon: IconName }[] = [
    { id: "top", copyId: "card_style.valign_top", icon: "align-top" },
    { id: "middle", copyId: "card_style.valign_middle", icon: "align-center-v" },
    { id: "bottom", copyId: "card_style.valign_bottom", icon: "align-bottom" },
  ];

  const TEXT_SIZING_ICONS: Record<TextSizing, IconName> = {
    auto_width: "move-h",
    auto_height: "move-v",
    fixed: "scan",
  };

  const p: Props = $props();
  const copyStore = getCopyStore();
  const styleSchema = $derived(getStyleSchema());
  const voicePillBaselinePx = $derived(capCenteredBaselinePx(28, 12, styleSchema));
  const valignGroupLabel = $derived(copyText(copyStore, "card_style.valign_group").text);
  const textSizingGroupLabel = $derived(copyText(copyStore, "text_sizing.group_label").text);
</script>

{#each styleSchema.voices as f (f.id)}
  <CanvasTooltip label="{f.label} font" side="top">
    <Button
      data-font-choice={f.id}
      variant={p.textStyle.font === f.id ? "default" : "ghost"}
      aria-pressed={p.textStyle.font === f.id}
      aria-label="{f.label} font"
      class="px-2 text-xs font-sans"
      onclick={() => p.styleActions.setFont(f.id)}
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
  onSetTextSize={p.styleActions.setTextSize}
  onAdjustSize={p.styleActions.adjustSize}
/>

<Separator />

{#each TEXT_ALIGN_OPTIONS as opt (opt.id)}
  <ToolbarIconButton
    icon={opt.icon}
    copyId={opt.copyId}
    active={p.textStyle.align === opt.id}
    onclick={() => p.styleActions.setAlign(opt.id)}
  />
{/each}

{#if p.showVerticalAlign}
  <Separator />
  <div
    class="inline-flex shrink-0 items-center gap-0.5"
    role="group"
    aria-label={valignGroupLabel}
    data-card-valign-group
  >
    {#each VERTICAL_ALIGN_OPTIONS as opt (opt.id)}
      <ToolbarIconButton
        icon={opt.icon}
        copyId={opt.copyId}
        active={p.verticalAlign === opt.id}
        data-card-valign={opt.id}
        onclick={() => p.styleActions.setVerticalAlign(opt.id)}
      />
    {/each}
  </div>
{/if}

<Separator />

<div
  class="inline-flex shrink-0 items-center gap-0.5"
  role="group"
  aria-label={textSizingGroupLabel}
  data-text-sizing-group
  data-mixed={p.textStyle.sizing === null ? "" : undefined}
>
  {#each TEXT_SIZING_OPTIONS as opt (opt.id)}
    <ToolbarIconButton
      icon={TEXT_SIZING_ICONS[opt.id]}
      copyId={opt.copyId}
      active={p.textStyle.sizing === opt.id}
      data-text-sizing={opt.id}
      onclick={() => p.styleActions.setTextSizing(opt.id)}
    />
  {/each}
</div>
