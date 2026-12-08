<script lang="ts">
  import { resolveTabFaviconState } from "./tab-favicon";

  const { src }: { src: string } = $props();
  let failedSrc = $state<string | null>(null);

  const normalizedSrc = $derived(src.trim());
  const faviconState = $derived(resolveTabFaviconState(normalizedSrc, failedSrc));
</script>

{#if faviconState === "image"}
  {#key normalizedSrc}
    <img
      src={normalizedSrc}
      alt=""
      class="size-3.5 shrink-0 rounded-xs object-contain"
      onload={() => {
        if (failedSrc !== null) failedSrc = null;
      }}
      onerror={() => {
        failedSrc = normalizedSrc;
      }}
    />
  {/key}
{:else}
  <span class="size-3.5 shrink-0" aria-hidden="true" data-favicon-blank></span>
{/if}
