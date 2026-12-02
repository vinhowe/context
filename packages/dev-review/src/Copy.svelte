<script lang="ts">
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";

  interface CopyProps {
    id: string;
    variant?: string | undefined;
    params?: Record<string, string | number> | undefined;
  }

  const { id, variant, params }: CopyProps = $props();

  const store = getCopyStore();
  const resolved = $derived(copyText(store, id, { variant, params }));
  const highlightDraft = $derived((store?.reviewMode ?? false) && resolved.draft);
</script>

<span
  class={resolved.draft ? "copy-draft-host" : "copy-approved"}
  data-copy-id={id}
  data-copy-draft={resolved.draft ? "" : undefined}
>
  {#each resolved.segments as seg, idx (idx)}
    {#if seg.isParam}
      <span class="copy-param">{seg.text}</span>
    {:else if resolved.draft}
      <span class="copy-draft {highlightDraft ? 'copy-review-target' : ''}">{seg.text}</span>
    {:else}
      {seg.text}
    {/if}
  {/each}
</span>

<style>
  .copy-approved,
  .copy-param {
    font-family: var(--font-sans, inherit);
  }
  .copy-draft {
    text-decoration: underline dotted var(--color-draft, #d97706);
    text-decoration-thickness: 1.5px;
    text-underline-offset: 3px;
  }
  .copy-review-target {
    text-decoration: underline wavy var(--color-draft, #d97706);
    text-decoration-thickness: 1.5px;
    text-underline-offset: 3px;
  }
</style>
