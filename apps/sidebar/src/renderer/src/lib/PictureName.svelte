<script lang="ts">
  // An entry with no words in a line of its own (the Plan's row): a small picture of its first
  // attachment, then its name ("Photo", "2 photos and a sketch": titles.ts), as the phone shows
  // it. A sketch is drawn whole on black, a photo cropped to fill.
  import { assetName } from "@note-agent/hub/protocol";
  import type { Attachment } from "$shared/events";

  const { attachments, name }: { attachments: readonly Attachment[]; name: string } = $props();
  const first = $derived(attachments[0]);
  const sketch = $derived(first?.ext.toLowerCase() === "png");
</script>

<span class="flex min-w-0 items-center gap-1.5">
  {#if first}
    <img
      src="asset://{assetName(first)}"
      alt=""
      class="size-[18px] shrink-0 rounded-[4px] {sketch ? 'bg-black object-contain' : 'object-cover'}"
    />
  {/if}
  <span class="truncate">{name}</span>
</span>
