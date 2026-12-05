<script lang="ts">
  // Single orthogonal micro-sparkline tile inside the bottom stats pod: shared by local disk,
  // remote SSH disks, and the repo SLOC metric. Supports ultra-compact value-only mode (name on
  // tooltip hover) and expanded labeled mode.
  import { Tooltip } from "@context/ui";
  import Sparkline from "./Sparkline.svelte";

  interface Props {
    label: string;
    value: string;
    tooltipTitle: string;
    tooltipDetail: string;
    values: readonly number[];
    min?: number;
    max?: number;
    threshold?: number | null;
    tone?: "neutral" | "warn" | "critical";
    compact?: boolean;
    active?: boolean;
    interactive?: boolean;
    onclick?: () => void;
  }

  const {
    label,
    value,
    tooltipTitle,
    tooltipDetail,
    values,
    min,
    max,
    threshold = null,
    tone = "neutral",
    compact = false,
    active = false,
    interactive = true,
    onclick,
  }: Props = $props();

  const ariaLabel = $derived(`${tooltipTitle}, ${tooltipDetail}`);

  const surfaceClass = $derived(
    active
      ? "bg-accent ring-1 ring-border"
      : tone === "critical"
        ? "stat-critical-flash bg-destructive/12 hover:bg-destructive/20"
        : tone === "warn"
          ? "bg-warning/10 hover:bg-warning/15"
          : "bg-(--color-pod-hover) hover:bg-accent/70",
  );

  const toneTextClass = $derived(
    tone === "critical" ? "text-destructive" : tone === "warn" ? "text-warning" : "text-foreground/85",
  );

  const sparkToneClass = $derived(
    tone === "critical" ? "text-destructive" : tone === "warn" ? "text-warning" : "text-muted-foreground",
  );
</script>

<Tooltip
  side="top"
  align="center"
  class="block min-w-0"
  tooltipClass="flex-col items-start gap-0.5 py-1.5 px-2.5 max-w-56 whitespace-normal leading-snug"
>
  {#snippet content()}
    <span class="font-medium">{tooltipTitle}</span>
    <span class="text-2xs font-normal opacity-80 tabular-nums">{tooltipDetail}</span>
  {/snippet}
  <button
    type="button"
    aria-label={ariaLabel}
    disabled={!interactive}
    class="flex w-full min-w-0 flex-col items-stretch gap-1 rounded-lg py-1.5 transition-colors {compact
      ? 'px-1.5 text-center'
      : 'px-2 text-left'} {interactive ? 'cursor-pointer' : 'cursor-default'} {surfaceClass}"
    {onclick}
  >
    {#if compact}
      <div class="w-full truncate text-center text-3xs font-semibold leading-none tabular-nums {toneTextClass}">
        {value}
      </div>
      <Sparkline {values} width={48} height={11} {min} {max} {threshold} toneClass={sparkToneClass} />
    {:else}
      <div class="flex w-full items-baseline justify-between gap-1 leading-none">
        <span
          class="min-w-0 truncate text-3xs font-medium {tone === 'neutral' ? 'text-muted-foreground' : toneTextClass}"
        >
          {label}
        </span>
        <span class="shrink-0 text-3xs font-semibold tabular-nums {toneTextClass}">
          {value}
        </span>
      </div>
      <Sparkline {values} width={76} height={13} {min} {max} {threshold} toneClass={sparkToneClass} />
    {/if}
  </button>
</Tooltip>
