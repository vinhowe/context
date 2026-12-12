<script lang="ts">
  import type { SVGAttributes } from "svelte/elements";
  import {
    computeIconGain,
    mapRibbonOpacity,
    opticalStrokeWidth,
    resolveIconPx,
    TIER_STOPS,
  } from "./icons/lighting.ts";
  import { ICONS, type IconName } from "./icons/data.ts";
  import type { IconDef, IconTier } from "./icons/types.ts";

  interface Props extends SVGAttributes<SVGSVGElement> {
    name: IconName;
    /** Explicit stroke weight on a 24px grid; defaults to optical compensation by rendered size (2 at 16px+). */
    strokeWidth?: number;
    size?: number | string;
    class?: string;
  }

  const { name, strokeWidth, size, class: className, ...restProps }: Props = $props();

  const uid = $props.id();
  const def: IconDef = $derived(ICONS[name]);
  const iconGain = $derived(computeIconGain(def));
  const effectiveStroke = $derived(strokeWidth ?? opticalStrokeWidth(resolveIconPx(size, className)));
  const scaledStroke = $derived(Math.round(effectiveStroke * (256 / 24) * 10) / 10);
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
  <g data-slot="icon-layer" style:--icon-gain={iconGain}>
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
            <stop offset="0.45" stop-color="currentColor" stop-opacity={TIER_STOPS[tier][1]} />
            <stop offset="1" stop-color="currentColor" stop-opacity={TIER_STOPS[tier][2]} />
          </linearGradient>
          <mask id="{uid}-m{tier}" maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">
            {#each [{ color: "#fff", match: (t: IconTier) => t === tier }, { color: "#000", match: (t: IconTier) => t < tier }] as pass (pass.color)}
              {#each def.strokes ?? [] as stroke, i (i)}
                {#if pass.match(stroke[1])}
                  <path d={stroke[0]} stroke={pass.color} />
                {/if}
              {/each}
              {#each def.dots ?? [] as dot, i (i)}
                {#if pass.match(dot[3])}
                  <circle cx={dot[0]} cy={dot[1]} r={dot[2]} fill={pass.color} stroke="none" />
                {/if}
              {/each}
            {/each}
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
        <rect
          x="0"
          y="0"
          width="256"
          height="256"
          fill="url(#{uid}-t{tier})"
          stroke="none"
          mask="url(#{uid}-m{tier})"
        />
      {/each}
    {/if}
  </g>
</svg>

<style>
  /* Mean-preserving contrast gain: lift alpha first, then OKLCH lightness away from the
   * surface so the average rendered contrast matches the caller's requested currentColor
   * without washing out semantic chroma or inverted primary-foreground buttons. */
  [data-slot="icon-layer"] {
    color: oklch(
      from currentColor
        clamp(
          min(l, c),
          var(--icon-surface-l, 0.5) + (l - var(--icon-surface-l, 0.5)) * max(1, alpha * var(--icon-gain, 1.28)),
          max(l, 1 - 1.15 * c)
        )
        c h / min(1, alpha * var(--icon-gain, 1.28))
    );
  }
</style>
