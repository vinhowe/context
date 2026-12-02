<script lang="ts">
  import type { SVGAttributes } from "svelte/elements";
  import { ICONS, type IconName } from "./icons/registry.ts";
  import type { IconDef, IconTier } from "./icons/types.ts";

  interface Props extends SVGAttributes<SVGSVGElement> {
    name: IconName;
    /** Canonical optical stroke weight on a 24px grid (default 2 -> 21.3px in 256 viewBox). */
    strokeWidth?: number;
    size?: number | string;
    class?: string;
  }

  // Approved 2.5D studio gradient settings: Opacity Floor = 0.38, T1 Gradient = 100%
  const TIER_STOPS: Readonly<Record<IconTier, readonly [number, number]>> = {
    1: [1, 0.38],
    2: [0.71, 0.38],
    3: [0.51, 0.28],
  };

  const RIBBON_FLOOR = 0.38;
  const mapRibbonOpacity = (orig: number): number => {
    const u = Math.max(0, Math.min(1, (orig - 0.22) / 0.78));
    return Math.round((RIBBON_FLOOR + (1 - RIBBON_FLOOR) * u) * 100) / 100;
  };

  const { name, strokeWidth = 2, size, class: className, ...restProps }: Props = $props();

  const uid = $props.id();
  const def: IconDef = $derived(ICONS[name]);
  const scaledStroke = $derived(Math.round(strokeWidth * (256 / 24) * 10) / 10);
  const ariaHidden = $derived(restProps["aria-label"] ? undefined : (restProps["aria-hidden"] ?? true));

  // Paint back-to-front: Tier 3 -> Tier 2 -> Tier 1
  const ALL_TIERS: readonly IconTier[] = [3, 2, 1];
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
        {@const o0 = mapRibbonOpacity(span[5])}
        {@const o1 = mapRibbonOpacity(span[6])}
        <mask id="{uid}-rm{i}" maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">
          <path d={span[0]} stroke="#fff" />
          {#each def.ribbons as higher, j (j)}
            {#if j > i}
              <path d={higher[0]} stroke="#000" />
            {/if}
          {/each}
        </mask>
        {#if Math.abs(o0 - o1) >= 0.02}
          <linearGradient
            id="{uid}-r{i}"
            gradientUnits="userSpaceOnUse"
            x1={span[1]}
            y1={span[2]}
            x2={span[3]}
            y2={span[4]}
          >
            <stop offset="0" stop-color="currentColor" stop-opacity={o0} />
            <stop offset="1" stop-color="currentColor" stop-opacity={o1} />
          </linearGradient>
        {/if}
      {/each}
    {:else}
      {#each usedTiers as tier (tier)}
        <linearGradient id="{uid}-t{tier}" gradientUnits="userSpaceOnUse" x1="36" y1="28" x2="220" y2="228">
          <stop offset="0" stop-color="currentColor" stop-opacity={TIER_STOPS[tier][0]} />
          <stop offset="1" stop-color="currentColor" stop-opacity={TIER_STOPS[tier][1]} />
        </linearGradient>
        <mask id="{uid}-m{tier}" maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">
          {#if def.strokes}
            {#each def.strokes as stroke, i (i)}
              {#if stroke[1] === tier}
                <path d={stroke[0]} stroke="#fff" />
              {/if}
            {/each}
          {/if}
          {#if def.dots}
            {#each def.dots as dot, i (i)}
              {#if dot[3] === tier}
                <circle cx={dot[0]} cy={dot[1]} r={dot[2]} fill="#fff" stroke="none" />
              {/if}
            {/each}
          {/if}
          {#if def.strokes}
            {#each def.strokes as stroke, i (i)}
              {#if stroke[1] < tier}
                <path d={stroke[0]} stroke="#000" />
              {/if}
            {/each}
          {/if}
          {#if def.dots}
            {#each def.dots as dot, i (i)}
              {#if dot[3] < tier}
                <circle cx={dot[0]} cy={dot[1]} r={dot[2]} fill="#000" stroke="none" />
              {/if}
            {/each}
          {/if}
        </mask>
      {/each}
    {/if}
  </defs>

  {#if def.ribbons}
    {#each def.ribbons as span, i (i)}
      {@const o0 = mapRibbonOpacity(span[5])}
      {@const o1 = mapRibbonOpacity(span[6])}
      {#if Math.abs(o0 - o1) < 0.02}
        <rect
          x="0"
          y="0"
          width="256"
          height="256"
          fill="currentColor"
          fill-opacity={o0}
          stroke="none"
          mask="url(#{uid}-rm{i})"
        />
      {:else}
        <rect x="0" y="0" width="256" height="256" fill="url(#{uid}-r{i})" stroke="none" mask="url(#{uid}-rm{i})" />
      {/if}
    {/each}
  {:else}
    {#each usedTiers as tier (tier)}
      <rect x="0" y="0" width="256" height="256" fill="url(#{uid}-t{tier})" stroke="none" mask="url(#{uid}-m{tier})" />
    {/each}
  {/if}
</svg>
