<script lang="ts">
  import { copyText, getCopyStore } from "@context/dev-review";
  import { adaptOklchForTheme, type OklchColor } from "#lib/color";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import ColorSwatch from "#lib/components/ColorSwatch.svelte";
  import { Button, Icon, Separator } from "@context/ui";
  import { connectorCapPreset, formatMixedNumber, sameOklchSwatch } from "#lib/selection-style";
  import type { ConnectorCap, ConnectorRouting, ConnectorStyleView, SectionStyleView } from "#lib/wasm/bridge";

  interface Props {
    isDark?: boolean;
    sectionStyle: SectionStyleView | null;
    connectorStyle: ConnectorStyleView | null;
    colorPresets: OklchColor[];
    hasPreceding: boolean;
    onSetSectionFill: (l: number, c: number, h: number) => void;
    onSetSectionHidden: (isHidden: boolean) => void;
    onSetConnectorColor: (l: number, c: number, h: number) => void;
    onAdjustConnectorWidth: (delta: number) => void;
    onSetConnectorCaps: (startCap: ConnectorCap, endCap: ConnectorCap) => void;
    onSetConnectorRouting: (routing: ConnectorRouting) => void;
    onEditConnectorLabel: () => void;
  }

  const p: Props = $props();
  const copyStore = getCopyStore();

  const SWATCH_TOL = { l: 0.04, c: 0.04, h: 8 };
  const capPreset = $derived(p.connectorStyle ? connectorCapPreset(p.connectorStyle) : null);
  const elbowLabel = $derived(copyText(copyStore, "connector.routing_elbow").text);
  const straightLabel = $derived(copyText(copyStore, "connector.routing_straight").text);
  const sectionHidden = $derived(p.sectionStyle?.is_hidden === true);
  const sectionHideLabel = $derived(copyText(copyStore, sectionHidden ? "section.reveal" : "section.hide").text);
  const thinnerConnectorLabel = $derived(copyText(copyStore, "selection.thinner_connector").text);
  const thickerConnectorLabel = $derived(copyText(copyStore, "selection.thicker_connector").text);
  const capsNoneLabel = $derived(copyText(copyStore, "selection.caps_none").text);
  const capsEndLabel = $derived(copyText(copyStore, "selection.caps_end").text);
  const capsBothLabel = $derived(copyText(copyStore, "selection.caps_both").text);
  const editConnectorLabel = $derived(copyText(copyStore, "connector.edit_label_action").text);
</script>

{#if p.sectionStyle}
  {#if p.hasPreceding}
    <Separator />
  {/if}
  <div class="flex shrink-0 items-center gap-0.5" data-section-inspector>
    {#each p.colorPresets as swatch, idx (idx)}
      <ColorSwatch
        color={swatch}
        active={sameOklchSwatch(swatch, p.sectionStyle.fill, SWATCH_TOL)}
        label="Change section tint"
        size="sm"
        onclick={() => p.onSetSectionFill(swatch.l, swatch.c, swatch.h)}
      />
    {/each}
    <Separator />
    <CanvasTooltip label={sectionHideLabel} side="top">
      <Button
        data-section-hidden={sectionHidden ? "true" : "false"}
        variant={sectionHidden ? "default" : "ghost"}
        aria-pressed={sectionHidden}
        aria-label={sectionHideLabel}
        class="px-1.5"
        onclick={() => p.onSetSectionHidden(!sectionHidden)}
      >
        <Icon name={sectionHidden ? "eye" : "eye-off"} class="size-3.5" />
      </Button>
    </CanvasTooltip>
  </div>
{/if}

{#if p.connectorStyle}
  {#if p.hasPreceding || p.sectionStyle}
    <Separator />
  {/if}
  <div class="flex shrink-0 items-center gap-0.5" data-connector-inspector>
    {#each p.colorPresets as swatch, idx (idx)}
      <ColorSwatch
        color={adaptOklchForTheme(swatch, p.isDark ?? false)}
        active={sameOklchSwatch(swatch, p.connectorStyle.color, SWATCH_TOL)}
        label="Recolor connector"
        size="sm"
        onclick={() => p.onSetConnectorColor(swatch.l, swatch.c, swatch.h)}
      />
    {/each}
  </div>
  <CanvasTooltip label={thinnerConnectorLabel} side="top">
    <Button
      variant="ghost"
      aria-label={thinnerConnectorLabel}
      class="px-1.5"
      onclick={() => p.onAdjustConnectorWidth(-1)}
    >
      <Icon name="minus" class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <span
    data-connector-width-value
    data-mixed={p.connectorStyle.width === null ? "" : undefined}
    class="ui-trim inline-flex h-7 min-w-7 shrink-0 items-center justify-center px-1 text-xs tabular-nums text-muted-foreground"
  >
    <span>{formatMixedNumber(p.connectorStyle.width)}</span>
  </span>
  <CanvasTooltip label={thickerConnectorLabel} side="top">
    <Button
      variant="ghost"
      aria-label={thickerConnectorLabel}
      class="px-1.5"
      onclick={() => p.onAdjustConnectorWidth(1)}
    >
      <Icon name="plus" class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <Separator />
  <CanvasTooltip label={capsNoneLabel} side="top">
    <Button
      data-connector-caps="none"
      variant={capPreset === "none" ? "default" : "ghost"}
      aria-pressed={capPreset === "none"}
      aria-label={capsNoneLabel}
      class="px-1.5"
      onclick={() => p.onSetConnectorCaps("none", "none")}
    >
      <Icon name="minus" class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label={capsEndLabel} side="top">
    <Button
      data-connector-caps="end"
      variant={capPreset === "end" ? "default" : "ghost"}
      aria-pressed={capPreset === "end"}
      aria-label={capsEndLabel}
      class="px-1.5"
      onclick={() => p.onSetConnectorCaps("none", "arrow")}
    >
      <Icon name="arrow-right" class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label={capsBothLabel} side="top">
    <Button
      data-connector-caps="both"
      variant={capPreset === "both" ? "default" : "ghost"}
      aria-pressed={capPreset === "both"}
      aria-label={capsBothLabel}
      class="px-1.5"
      onclick={() => p.onSetConnectorCaps("arrow", "arrow")}
    >
      <Icon name="move-h" class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <Separator />
  <CanvasTooltip label={elbowLabel} side="top">
    <Button
      data-connector-routing="elbow"
      variant={p.connectorStyle.routing === "elbow" ? "default" : "ghost"}
      aria-pressed={p.connectorStyle.routing === "elbow"}
      aria-label={elbowLabel}
      class="px-1.5"
      onclick={() => p.onSetConnectorRouting("elbow")}
    >
      <Icon name="connector" class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label={straightLabel} side="top">
    <Button
      data-connector-routing="straight"
      variant={p.connectorStyle.routing === "straight" ? "default" : "ghost"}
      aria-pressed={p.connectorStyle.routing === "straight"}
      aria-label={straightLabel}
      class="px-1.5"
      onclick={() => p.onSetConnectorRouting("straight")}
    >
      <Icon name="line-straight" class="size-3.5" />
    </Button>
  </CanvasTooltip>
  <CanvasTooltip label={editConnectorLabel} side="top">
    <Button
      variant="ghost"
      data-connector-edit-label
      aria-label={editConnectorLabel}
      class="px-1.5"
      onclick={p.onEditConnectorLabel}
    >
      <Icon name="tag" class="size-3.5" />
    </Button>
  </CanvasTooltip>
{/if}
