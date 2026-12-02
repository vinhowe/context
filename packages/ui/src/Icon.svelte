<script lang="ts">
  import type { SVGAttributes } from "svelte/elements";
  import { ICONS, type IconName } from "./icons/registry.ts";
  import type { IconDef, IconTier } from "./icons/types.ts";

  interface Props extends SVGAttributes<SVGSVGElement> {
    name: IconName;
    /** Canonical optical stroke weight on a 24px grid (default 1.88 -> 20px in 256 viewBox). */
    strokeWidth?: number;
    size?: number | string;
    class?: string;
  }

  const TIER_STOPS: Readonly<Record<IconTier, readonly [number, number]>> = {
    1: [1, 0.66],
    2: [0.62, 0.38],
    3: [0.44, 0.28],
  };

  const { name, strokeWidth = 2, size, class: className, ...restProps }: Props = $props();

  const uid = $props.id();
  const def: IconDef = $derived(ICONS[name]);
  const scaledStroke = $derived(Math.round(strokeWidth * (256 / 24) * 10) / 10);
  const ariaHidden = $derived(restProps["aria-label"] ? undefined : (restProps["aria-hidden"] ?? true));

  const ALL_TIERS: readonly IconTier[] = [1, 2, 3];
  const usedTiers = $derived(
    ALL_TIERS.filter(
      (tier) =>
        (def.strokes?.some((stroke) => stroke[1] === tier) ?? false) ||
        (def.dots?.some((dot) => dot[3] === tier) ?? false),
    ),
  );
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  viewBox="0 0 256 256"
  width={size}
  height={size}
  fill="none"
  stroke-width={scaledStroke}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden={ariaHidden}
  data-slot="icon"
  data-icon={name}
  class={className}
  {...restProps}
>
  <defs>
    {#if def.ribbons}
      {#each def.ribbons as span, i (i)}
        {#if Math.abs(span[5] - span[6]) >= 0.02}
          <linearGradient
            id="{uid}-r{i}"
            gradientUnits="userSpaceOnUse"
            x1={span[1]}
            y1={span[2]}
            x2={span[3]}
            y2={span[4]}
          >
            <stop offset="0" stop-color="currentColor" stop-opacity={span[5]} />
            <stop offset="1" stop-color="currentColor" stop-opacity={span[6]} />
          </linearGradient>
        {/if}
      {/each}
    {:else}
      {#each usedTiers as tier (tier)}
        <linearGradient id="{uid}-t{tier}" gradientUnits="userSpaceOnUse" x1="36" y1="28" x2="220" y2="228">
          <stop offset="0" stop-color="currentColor" stop-opacity={TIER_STOPS[tier][0]} />
          <stop offset="1" stop-color="currentColor" stop-opacity={TIER_STOPS[tier][1]} />
        </linearGradient>
      {/each}
    {/if}
  </defs>

  {#if def.ribbons}
    {#each def.ribbons as span, i (i)}
      {#if Math.abs(span[5] - span[6]) < 0.02}
        <path d={span[0]} stroke="currentColor" stroke-opacity={span[5]} />
      {:else}
        <path d={span[0]} stroke="url(#{uid}-r{i})" />
      {/if}
    {/each}
  {:else}
    {#if def.strokes}
      {#each def.strokes as stroke, i (i)}
        <path d={stroke[0]} stroke="url(#{uid}-t{stroke[1]})" />
      {/each}
    {/if}
    {#if def.dots}
      {#each def.dots as dot, i (i)}
        <circle cx={dot[0]} cy={dot[1]} r={dot[2]} fill="url(#{uid}-t{dot[3]})" stroke="none" />
      {/each}
    {/if}
  {/if}
</svg>
