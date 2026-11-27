<script lang="ts">
  import { copyText, getCopyStore } from "./copy-store.svelte";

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
  class="{resolved.draft ? 'copy-draft' : 'copy-approved'} {highlightDraft ? 'copy-review-target' : ''}"
  data-copy-id={id}
>
  {#each resolved.segments as seg, idx (idx)}
    {#if seg.isParam}
      <span class="copy-param">{seg.text}</span>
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
    font-family: var(--font-draft, "Comic Relief Matched", "Comic Relief", cursive);
  }
  .copy-review-target {
    text-decoration: underline wavy var(--color-draft, #d97706);
    text-underline-offset: 3px;
  }
</style>
