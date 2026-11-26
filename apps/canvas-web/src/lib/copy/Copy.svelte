<script lang="ts">
  import { renderTemplateSegments } from "@context/dev-review";
  import { copyStore } from "./store.svelte";

  interface CopyProps {
    id: string;
    variant?: string;
    params?: Record<string, string | number>;
  }

  const { id, variant, params = {} }: CopyProps = $props();

  const entry = $derived(copyStore.entry(id));
  const isDraft = $derived((entry?.status ?? "draft") === "draft");
  const rawTemplate = $derived.by(() => {
    if (!entry) return id;
    if (variant && entry.variants?.[variant] !== undefined) return entry.variants[variant];
    return entry.template ?? id;
  });
  const segments = $derived(renderTemplateSegments(rawTemplate, params));
  const highlightDraft = $derived(copyStore.reviewMode && isDraft);
</script>

<span class="{isDraft ? 'copy-draft' : 'font-sans'} {highlightDraft ? 'copy-review-target' : ''}" data-copy-id={id}>
  {#each segments as seg, idx (idx)}
    {#if seg.isParam}
      <span class="font-sans">{seg.text}</span>
    {:else}
      {seg.text}
    {/if}
  {/each}
</span>
