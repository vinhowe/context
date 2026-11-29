<script lang="ts">
  import { ArrowLeftRight, ArrowRight, Minus, Plus, Tag } from "@lucide/svelte";
  import { type OklchColor, oklchToCss } from "#lib/color";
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
    <Separator class="hidden md:block" />
  {/if}
  <div class="flex items-center gap-1 px-1" data-section-inspector>
    {#each p.colorPresets as swatch, idx (idx)}
      {@const active = sameOklchSwatch(swatch, p.sectionStyle.fill, SWATCH_TOL)}
      <button
        type="button"
        aria-pressed={active}
        title="Change section tint"
        class="size-5 rounded-full border transition-transform hover:scale-110"
        class:ring-2={active}
        class:ring-foreground={active}
        class:ring-offset-1={active}
        style:background-color={oklchToCss(swatch)}
        onclick={() => p.onSetSectionFill(swatch.l, swatch.c, swatch.h)}
      ></button>
    {/each}
  </div>
{/if}

{#if p.connectorStyle}
  {#if p.hasPreceding || p.sectionStyle}
    <Separator class="hidden md:block" />
  {/if}
  <div class="flex items-center gap-1 px-1" data-connector-inspector>
    {#each p.colorPresets as swatch, idx (idx)}
      {@const active = sameOklchSwatch(swatch, p.connectorStyle.color, SWATCH_TOL)}
      <button
        type="button"
        aria-pressed={active}
        title="Recolor connector"
        class="size-5 rounded-full border transition-transform hover:scale-110"
        class:ring-2={active}
        class:ring-foreground={active}
        class:ring-offset-1={active}
        style:background-color={oklchToCss(swatch)}
        onclick={() => p.onSetConnectorColor(swatch.l, swatch.c, swatch.h)}
      ></button>
    {/each}
  </div>
  <Button title="Thinner connector" class="px-1.5" onclick={() => p.onAdjustConnectorWidth(-1)}>
    <Minus class="size-3.5" />
  </Button>
  <span
    data-connector-width-value
    data-mixed={p.connectorStyle.width === null ? "" : undefined}
    class="ui-trim inline-flex h-7 min-w-7 items-center justify-center px-1 text-xs tabular-nums text-muted-foreground"
  >
    <span>{formatMixedNumber(p.connectorStyle.width)}</span>
  </span>
  <Button title="Thicker connector" class="px-1.5" onclick={() => p.onAdjustConnectorWidth(1)}>
    <Plus class="size-3.5" />
  </Button>
  <Separator />
  <Button
    data-connector-caps="none"
    variant={capPreset === "none" ? "default" : "ghost"}
    aria-pressed={capPreset === "none"}
    title="No arrows"
    class="px-1.5"
    onclick={() => p.onSetConnectorCaps("none", "none")}
  >
    <Minus class="size-3.5" />
  </Button>
  <Button
    data-connector-caps="end"
    variant={capPreset === "end" ? "default" : "ghost"}
    aria-pressed={capPreset === "end"}
    title="End arrow"
    class="px-1.5"
    onclick={() => p.onSetConnectorCaps("none", "arrow")}
  >
    <ArrowRight class="size-3.5" />
  </Button>
  <Button
    data-connector-caps="both"
    variant={capPreset === "both" ? "default" : "ghost"}
    aria-pressed={capPreset === "both"}
    title="Both arrows"
    class="px-1.5"
    onclick={() => p.onSetConnectorCaps("arrow", "arrow")}
  >
    <ArrowLeftRight class="size-3.5" />
  </Button>
  <Button data-connector-edit-label title="Edit connector label" class="px-1.5" onclick={p.onEditConnectorLabel}>
    <Tag class="size-3.5" />
  </Button>
{/if}
