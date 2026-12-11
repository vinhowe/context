<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import type { SelectionStyleActions } from "#lib/canvas-actions";
  import type { OklchColor } from "#lib/color";
  import ColorSwatch from "#lib/components/ColorSwatch.svelte";
  import ToolbarIconButton from "#lib/components/ToolbarIconButton.svelte";
  import { type IconName, Separator } from "@context/ui";
  import { getStyleSchema, sameOklchSwatch } from "#lib/selection-style";
  import type { CardShape, CardStyleView } from "#lib/wasm/bridge";

  interface Props {
    isDark?: boolean;
    cardStyle: CardStyleView;
    colorPresets: OklchColor[];
    hasPreceding: boolean;
    styleActions: SelectionStyleActions;
  }

  const SWATCH_TOL = { l: 0.05, c: 0.04, h: 10 };
  const SHAPES: readonly { id: CardShape; copyId: string; icon: IconName }[] = [
    { id: "rect", copyId: "card_style.shape_rect", icon: "square" },
    { id: "ellipse", copyId: "card_style.shape_ellipse", icon: "circle" },
    { id: "diamond", copyId: "card_style.shape_diamond", icon: "diamond" },
  ];

  const p: Props = $props();
  const copyStore = getCopyStore();

  const presets = $derived(getStyleSchema().cardFillPresets);
  const outlineColorLabel = $derived(copyText(copyStore, "card_style.outline_color").text);

  const hasOutline = $derived(
    p.cardStyle.stroke_width !== null && p.cardStyle.stroke_width > 0.01 && p.cardStyle.stroke_color !== null,
  );
  const isTransparent = $derived(p.cardStyle.fill !== null && p.cardStyle.fill.a <= 0.01);
  const isDefaultNeutral = $derived(
    p.cardStyle.fill !== null && p.cardStyle.fill.a > 0.01 && p.cardStyle.fill.c < 0.01,
  );

  function isPresetActive(id: string, light: OklchColor): boolean {
    if (id === "none") return isTransparent;
    if (id === "default") return isDefaultNeutral;
    if (isTransparent || isDefaultNeutral) return false;
    return sameOklchSwatch(light, p.cardStyle.fill, SWATCH_TOL);
  }

  function toggleOutline(): void {
    if (hasOutline) {
      p.styleActions.setCardStroke(null, 0);
      return;
    }
    const accent = p.colorPresets[0] ?? { l: 0.62, c: 0.19, h: 255, a: 1 };
    p.styleActions.setCardStroke({ ...accent, a: 1 }, 2.5);
  }
</script>

{#if p.hasPreceding}
  <Separator />
{/if}

<div class="flex shrink-0 items-center gap-0.5" data-card-inspector>
  {#each presets as preset (preset.id)}
    {#if preset.id === "none"}
      <ToolbarIconButton
        icon="ban"
        copyId="card_style.no_fill"
        active={isTransparent}
        data-card-fill="none"
        onclick={() => p.styleActions.setCardFill(preset.light)}
      />
    {:else}
      <ColorSwatch
        color={p.isDark ? preset.dark : preset.light}
        active={isPresetActive(preset.id, preset.light)}
        label={preset.label}
        size="sm"
        onclick={() => p.styleActions.setCardFill(preset.light)}
      />
    {/if}
  {/each}
</div>

<Separator />

<div class="flex shrink-0 items-center gap-0.5" data-card-shape-inspector>
  {#each SHAPES as s (s.id)}
    <ToolbarIconButton
      icon={s.icon}
      copyId={s.copyId}
      active={p.cardStyle.shape === s.id}
      data-card-shape={s.id}
      onclick={() => p.styleActions.setCardShape(s.id)}
    />
  {/each}
</div>

<Separator />

<div class="flex shrink-0 items-center gap-0.5" data-card-outline-inspector>
  <ToolbarIconButton
    icon="scan"
    copyId={hasOutline ? "card_style.remove_outline" : "card_style.add_outline"}
    active={hasOutline}
    data-card-outline-toggle
    onclick={toggleOutline}
  />
  {#if hasOutline}
    {#each p.colorPresets as swatch, idx (idx)}
      <ColorSwatch
        color={swatch}
        active={sameOklchSwatch(swatch, p.cardStyle.stroke_color, SWATCH_TOL)}
        label={outlineColorLabel}
        size="sm"
        onclick={() => p.styleActions.setCardStroke({ ...swatch, a: 1 }, p.cardStyle.stroke_width ?? 2.5)}
      />
    {/each}
  {/if}
</div>
