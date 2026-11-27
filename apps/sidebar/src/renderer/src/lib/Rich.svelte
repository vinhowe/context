<script lang="ts">
  // Text with inline key chips: "[[⇧Esc]] to go back" renders ⇧Esc as <Keys>. Laid out as one
  // centered row so chips and words share a vertical center.
  import Keys from "./Keys.svelte";

  const { text }: { text: string } = $props();
  const parts = $derived(text.split(/\[\[(.+?)\]\]/));
</script>

<span class="inline-flex max-w-full items-center gap-1 align-middle">
  {#each parts as part, i (i)}{#if i % 2}<Keys keys={part} class="h-3.5 shrink-0" />{:else if part}<span
        class="truncate whitespace-pre"
      >
        {part.trim()}
      </span>{/if}{/each}
</span>
