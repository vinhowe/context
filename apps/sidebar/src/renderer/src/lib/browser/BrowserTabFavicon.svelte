<script lang="ts">
  import { cn } from "@context/ui";
  import { resolveTabFaviconState } from "./tab-favicon";

  const { src, class: className }: { src: string; class?: string | undefined } = $props();
  let failedSrc = $state<string | null>(null);

  const normalizedSrc = $derived(src.trim());
  const faviconState = $derived(resolveTabFaviconState(normalizedSrc, failedSrc));
</script>

{#if faviconState === "image"}
  {#key normalizedSrc}
    <img
      src={normalizedSrc}
      alt=""
      draggable={false}
      class={cn("size-3.5 shrink-0 rounded-xs object-contain", className)}
      onload={() => {
        if (failedSrc !== null) failedSrc = null;
      }}
      onerror={() => {
        failedSrc = normalizedSrc;
      }}
    />
  {/key}
{:else}
  <span class={cn("size-3.5 shrink-0", className)} aria-hidden="true" data-favicon-blank></span>
{/if}
