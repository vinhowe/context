<script lang="ts">
  import { ArrowLeftRight, ArrowRight, Minus, Plus, Tag } from "@lucide/svelte";
  import { type OklchColor, oklchToCss } from "#lib/color";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import { connectorCapPreset, formatMixedNumber, sameOklchSwatch } from "#lib/selection-style";
  import type { ConnectorCap, ConnectorStyleView, SectionStyleView } from "#lib/wasm/bridge";

  interface Props {
    sectionStyle: SectionStyleView | null;
    connectorStyle: ConnectorStyleView | null;
    colorPresets: OklchColor[];
    hasPreceding: boolean;
    onSetSectionFill: (l: number, c: number, h: number) => void;
    onSetConnectorColor: (l: number, c: number, h: number) => void;
    onAdjustConnectorWidth: (delta: number) => void;
    onSetConnectorCaps: (startCap: ConnectorCap, endCap: ConnectorCap) => void;
    onEditConnectorLabel: () => void;
  }

  const p: Props = $props();

  const SWATCH_TOL = { l: 0.04, c: 0.04, h: 8 };
  const capPreset = $derived(p.connectorStyle ? connectorCapPreset(p.connectorStyle) : null);
</script>

{#if p.sectionStyle}
  {#if p.hasPreceding}
    <Separator />
  {/if}
  <div class="flex shrink-0 items-center gap-1 px-1" data-section-inspector>
    {#each p.colorPresets as swatch, idx (idx)}
      {@const active = sameOklchSwatch(swatch, p.sectionStyle.fill, SWATCH_TOL)}
      <CanvasTooltip label="Change section tint" side="top">
        <button
          type="button"
          aria-pressed={active}
          aria-label="Change section tint"
          class="size-5 shrink-0 rounded-full border transition-transform hover:scale-110"
          class:ring-2={active}
          class:ring-foreground={active}
          class:ring-offset-1={active}
          style:background-color={oklchToCss(swatch)}
          onclick={() => p.onSetSectionFill(swatch.l, swatch.c, swatch.h)}
        ></button>
      </CanvasTooltip>
    {/each}
  </div>
{/if}

{#if p.connectorStyle}
  {#if p.hasPreceding || p.sectionStyle}
    <Separator />
  {/if}
  <div class="flex shrink-0 items-center gap-1 px-1" data-connector-inspector>
    {#each p.colorPresets as swatch, idx (idx)}
      {@const active = sameOklchSwatch(swatch, p.connectorStyle.color, SWATCH_TOL)}
      <CanvasTooltip label="Recolor connector" side="top">
        <button
          type="button"
          aria-pressed={active}
          aria-label="Recolor connector"
          class="size-5 shrink-0 rounded-full border transition-transform hover:scale-110"
          class:ring-2={active}
          class:ring-foreground={active}
          class:ring-offset-1={active}
          style:background-color={oklchToCss(swatch)}
          onclick={() => p.onSetConnectorColor(swatch.l, swatch.c, swatch.h)}
        ></button>
      </CanvasTooltip>
    {/each}
  </div>
  <CanvasTooltip label="Thinner connector" side="top">
    <Button aria-label="Thinner connector" class="px-1.5" onclick={() => p.onAdjustConnectorWidth(-1)}>
      <Minus class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <span
    data-connector-width-value
    data-mixed={p.connectorStyle.width === null ? "" : undefined}
    class="ui-trim inline-flex h-7 min-w-7 shrink-0 items-center justify-center px-1 text-xs tabular-nums text-muted-foreground"
  >
    <span>{formatMixedNumber(p.connectorStyle.width)}</span>
  </span>
  <CanvasTooltip label="Thicker connector" side="top">
    <Button aria-label="Thicker connector" class="px-1.5" onclick={() => p.onAdjustConnectorWidth(1)}>
      <Plus class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <Separator />
  <CanvasTooltip label="No arrows" side="top">
    <Button
      data-connector-caps="none"
      variant={capPreset === "none" ? "default" : "ghost"}
      aria-pressed={capPreset === "none"}
      aria-label="No arrows"
      class="px-1.5"
      onclick={() => p.onSetConnectorCaps("none", "none")}
    >
      <Minus class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label="End arrow" side="top">
    <Button
      data-connector-caps="end"
      variant={capPreset === "end" ? "default" : "ghost"}
      aria-pressed={capPreset === "end"}
      aria-label="End arrow"
      class="px-1.5"
      onclick={() => p.onSetConnectorCaps("none", "arrow")}
    >
      <ArrowRight class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label="Both arrows" side="top">
    <Button
      data-connector-caps="both"
      variant={capPreset === "both" ? "default" : "ghost"}
      aria-pressed={capPreset === "both"}
      aria-label="Both arrows"
      class="px-1.5"
      onclick={() => p.onSetConnectorCaps("arrow", "arrow")}
    >
      <ArrowLeftRight class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label="Edit connector label" side="top">
    <Button data-connector-edit-label aria-label="Edit connector label" class="px-1.5" onclick={p.onEditConnectorLabel}>
      <Tag class="size-3.5" />
    </Button>
  </CanvasTooltip>
{/if}
