<script lang="ts">
  import { ArrowLeftRight, ArrowRight, Minus, Plus, Tag } from "@lucide/svelte";
  import { type OklchColor, oklchToCss } from "#lib/color";
  import Button from "#lib/components/ui/button/Button.svelte";
  import Separator from "#lib/components/ui/separator/Separator.svelte";
  import type { ConnectorStyleView, SectionStyleView } from "#lib/wasm/bridge";

  interface Props {
    sectionStyle: SectionStyleView | null;
    connectorStyle: ConnectorStyleView | null;
    colorPresets: OklchColor[];
    hasPreceding: boolean;
    onSetSectionFill: (l: number, c: number, h: number) => void;
    onSetConnectorColor: (l: number, c: number, h: number) => void;
    onAdjustConnectorWidth: (delta: number) => void;
    onCycleConnectorCaps: () => void;
    onEditConnectorLabel: () => void;
  }

  const p: Props = $props();

  function sameColor(a: OklchColor, b: OklchColor): boolean {
    return Math.abs(a.l - b.l) < 0.04 && Math.abs(a.c - b.c) < 0.04 && Math.abs(a.h - b.h) < 8;
  }
</script>

{#if p.sectionStyle}
  {#if p.hasPreceding}
    <Separator class="hidden md:block" />
  {/if}
  <div class="flex items-center gap-1 px-1" data-section-inspector>
    {#each p.colorPresets as swatch, idx (idx)}
      {@const active = sameColor(swatch, p.sectionStyle.fill)}
      <button
        type="button"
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
      {@const active = sameColor(swatch, p.connectorStyle.color)}
      <button
        type="button"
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
  <div class="flex items-center gap-0.5">
    <Button title="Thinner connector" class="px-1.5" onclick={() => p.onAdjustConnectorWidth(-1)}>
      <Minus class="size-3.5" />
    </Button>
    <span class="inline-flex h-7 min-w-7 items-center justify-center text-xs tabular-nums text-muted-foreground">
      {Math.round(p.connectorStyle.width)}
    </span>
    <Button title="Thicker connector" class="px-1.5" onclick={() => p.onAdjustConnectorWidth(1)}>
      <Plus class="size-3.5" />
    </Button>
    <Button data-connector-caps title="Toggle connector arrows" class="px-1.5" onclick={p.onCycleConnectorCaps}>
      {#if p.connectorStyle.start_cap === "arrow" && p.connectorStyle.end_cap === "arrow"}
        <ArrowLeftRight class="size-3.5" />
      {:else if p.connectorStyle.end_cap === "arrow"}
        <ArrowRight class="size-3.5" />
      {:else}
        <Minus class="size-3.5" />
      {/if}
    </Button>
    <Button data-connector-edit-label title="Edit connector label" class="px-1.5" onclick={p.onEditConnectorLabel}>
      <Tag class="size-3.5" />
    </Button>
  </div>
{/if}
