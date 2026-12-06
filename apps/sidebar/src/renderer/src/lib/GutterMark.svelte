<script lang="ts">
  // Leading gutter slot for any outline row (bullets, cross-post icons, ...).
  // Matches the first line's font so the CSS strut shares line 1's exact alphabetic baseline,
  // then centers its marker inside a zero-in-flow `cap-box` (`height: 1cap; vertical-align: baseline`)
  // so icons and dots sit dead-center on [baseline .. cap-height] with zero pixel/em nudges.
  import { Tooltip } from "@context/ui";
  import type { Snippet } from "svelte";
  import type { Feature } from "$shared/features";
  import { tally } from "./tally";

  const {
    font = "font-prose",
    ariaHidden = false,
    tooltip,
    tallyKey,
    onclick,
    children,
  }: {
    /** Font class matching the row's first line (`font-sans` or `font-prose`). */
    font?: string;
    ariaHidden?: boolean;
    tooltip?: string;
    tallyKey?: Feature | undefined;
    onclick?: ((e: MouseEvent) => void) | undefined;
    children: Snippet;
  } = $props();
</script>

{#snippet box()}
  <span class="cap-box">
    <span class="absolute inset-0 flex items-center justify-center">
      {@render children()}
    </span>
  </span>
{/snippet}

{#if onclick && tallyKey}
  <Tooltip label={tooltip} disabled={!tooltip} side="top" class="block w-3 shrink-0 self-start">
    <button type="button" class="block w-full text-center {font}" aria-label={tooltip} use:tally={tallyKey} {onclick}>
      {@render box()}
    </button>
  </Tooltip>
{:else if onclick}
  <Tooltip label={tooltip} disabled={!tooltip} side="top" class="block w-3 shrink-0 self-start">
    <button type="button" class="block w-full text-center {font}" aria-label={tooltip} {onclick}>
      {@render box()}
    </button>
  </Tooltip>
{:else}
  <span class="block w-3 shrink-0 self-start text-center {font}" aria-hidden={ariaHidden || undefined}>
    {@render box()}
  </span>
{/if}
