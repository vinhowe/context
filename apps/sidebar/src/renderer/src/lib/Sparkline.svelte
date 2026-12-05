<script lang="ts">
  // Compact vector sparkline with optional horizontal dashed warning threshold line.
  import { buildSparkline } from "$shared/stats";

  interface Props {
    values: readonly number[];
    width?: number;
    height?: number;
    min?: number;
    max?: number;
    threshold?: number | null;
    toneClass?: string;
    fillWidth?: boolean;
  }

  const {
    values,
    width = 76,
    height = 14,
    min,
    max,
    threshold = null,
    toneClass = "text-muted-foreground",
    fillWidth = true,
  }: Props = $props();

  const geom = $derived(buildSparkline(values, { width, height, min, max, threshold }));
</script>

<svg
  width={fillWidth ? "100%" : width}
  {height}
  viewBox="0 0 {width} {height}"
  preserveAspectRatio="none"
  aria-hidden="true"
  class="block shrink-0 overflow-visible {toneClass}"
>
  {#if geom.thresholdY !== null}
    <line
      x1="0"
      y1={geom.thresholdY}
      x2={width}
      y2={geom.thresholdY}
      stroke="currentColor"
      stroke-opacity="0.38"
      stroke-width="0.8"
      stroke-dasharray="2 1.5"
      vector-effect="non-scaling-stroke"
    />
  {/if}
  <path d={geom.areaPath} fill="currentColor" fill-opacity="0.12" />
  <path
    d={geom.linePath}
    fill="none"
    stroke="currentColor"
    stroke-width="1.35"
    stroke-linecap="round"
    stroke-linejoin="round"
    vector-effect="non-scaling-stroke"
  />
  <circle cx={geom.lastX} cy={geom.lastY} r="1.4" fill="currentColor" />
</svg>
