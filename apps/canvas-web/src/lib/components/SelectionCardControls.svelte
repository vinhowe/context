<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import type { OklchColor } from "#lib/color";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import ColorSwatch from "#lib/components/ColorSwatch.svelte";
  import { Button, Icon, type IconName, Separator } from "@context/ui";
  import { getStyleSchema, sameOklchSwatch } from "#lib/selection-style";
  import type { CardShape, CardStyleView } from "#lib/wasm/bridge";

  interface Props {
    cardStyle: CardStyleView;
    colorPresets: OklchColor[];
    hasPreceding: boolean;
    onSetCardFill: (color: OklchColor) => void;
    onSetCardShape: (shape: CardShape) => void;
    onSetCardStroke: (color: OklchColor | null, width: number) => void;
  }

  const p: Props = $props();
  const copyStore = getCopyStore();

  let isDark = $state(false);
  // invariant-ignore: no-unreasoned-effect -- subscribes to external window.matchMedia prefers-color-scheme listener
  $effect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    isDark = mq.matches;
    const onChange = (e: MediaQueryListEvent): void => {
      isDark = e.matches;
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  });

  const SWATCH_TOL = { l: 0.05, c: 0.04, h: 10 };
  const presets = $derived(getStyleSchema().cardFillPresets);
  const noFillLabel = $derived(copyText(copyStore, "card_style.no_fill").text);
  const addOutlineLabel = $derived(copyText(copyStore, "card_style.add_outline").text);
  const removeOutlineLabel = $derived(copyText(copyStore, "card_style.remove_outline").text);
  const outlineColorLabel = $derived(copyText(copyStore, "card_style.outline_color").text);

  const shapes: { id: CardShape; copyId: string; icon: IconName }[] = [
    { id: "rect", copyId: "card_style.shape_rect", icon: "square" },
    { id: "ellipse", copyId: "card_style.shape_ellipse", icon: "circle" },
    { id: "diamond", copyId: "card_style.shape_diamond", icon: "diamond" },
  ];

  const hasOutline = $derived(
    p.cardStyle.stroke_width !== null && p.cardStyle.stroke_width > 0.01 && p.cardStyle.stroke_color !== null,
  );
  const outlineLabel = $derived(hasOutline ? removeOutlineLabel : addOutlineLabel);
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
      p.onSetCardStroke(null, 0);
      return;
    }
    const accent = p.colorPresets[0] ?? { l: 0.62, c: 0.19, h: 255, a: 1 };
    p.onSetCardStroke({ ...accent, a: 1 }, 2.5);
  }
</script>

{#if p.hasPreceding}
  <Separator />
{/if}

<div class="flex shrink-0 items-center gap-0.5" data-card-inspector>
  {#each presets as preset (preset.id)}
    {#if preset.id === "none"}
      <CanvasTooltip label={noFillLabel} side="top">
        <Button
          data-card-fill="none"
          variant={isTransparent ? "default" : "ghost"}
          aria-pressed={isTransparent}
          aria-label={noFillLabel}
          class="px-1.5"
          onclick={() => p.onSetCardFill(preset.light)}
        >
          <Icon name="ban" class="size-3.5" />
        </Button>
      </CanvasTooltip>
    {:else}
      <ColorSwatch
        color={isDark ? preset.dark : preset.light}
        active={isPresetActive(preset.id, preset.light)}
        label={preset.label}
        size="sm"
        onclick={() => p.onSetCardFill(preset.light)}
      />
    {/if}
  {/each}
</div>

<Separator />

<div class="flex shrink-0 items-center gap-0.5" data-card-shape-inspector>
  {#each shapes as s (s.id)}
    {@const label = copyText(copyStore, s.copyId).text}
    <CanvasTooltip {label} side="top">
      <Button
        data-card-shape={s.id}
        variant={p.cardStyle.shape === s.id ? "default" : "ghost"}
        aria-pressed={p.cardStyle.shape === s.id}
        aria-label={label}
        class="px-1.5"
        onclick={() => p.onSetCardShape(s.id)}
      >
        <Icon name={s.icon} class="size-3.5" />
      </Button>
    </CanvasTooltip>
  {/each}
</div>

<Separator />

<div class="flex shrink-0 items-center gap-0.5" data-card-outline-inspector>
  <CanvasTooltip label={outlineLabel} side="top">
    <Button
      data-card-outline-toggle
      variant={hasOutline ? "default" : "ghost"}
      aria-pressed={hasOutline}
      aria-label={outlineLabel}
      class="px-1.5"
      onclick={toggleOutline}
    >
      <Icon name="scan" class="size-3.5" />
    </Button>
  </CanvasTooltip>
  {#if hasOutline}
    {#each p.colorPresets as swatch, idx (idx)}
      <ColorSwatch
        color={swatch}
        active={sameOklchSwatch(swatch, p.cardStyle.stroke_color, SWATCH_TOL)}
        label={outlineColorLabel}
        size="sm"
        onclick={() => p.onSetCardStroke({ ...swatch, a: 1 }, p.cardStyle.stroke_width ?? 2.5)}
      />
    {/each}
  {/if}
</div>
