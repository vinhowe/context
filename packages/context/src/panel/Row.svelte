<script lang="ts">
  // An entry as the sidebar's log shows it (Entry.svelte): its markdown, tinted by its stance, or
  // a thread's title in bold behind its chevron, indented by depth.
  import { stanceOf, titleOf, type Entry } from "$shared/model";
  import { renderMarkdown } from "$lib/md";
  import { stanceRow } from "$lib/stance";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";

  const { entry, depth = 0, thread = false }: { entry: Entry; depth?: number; thread?: boolean } = $props();
  const stance = $derived(stanceOf(entry));
  const tint = $derived(stance ? stanceRow(stance, false) : "");
</script>

<div class="group relative flex items-baseline gap-1.5 rounded-sm px-1.5 py-0.5 {tint}">
  <div class="min-w-0 flex-1" style:padding-left="{depth * 12}px">
    {#if thread}
      <div class="relative flex min-w-0 items-baseline gap-1">
        <span class="flex w-3 shrink-0 justify-center self-center text-muted-foreground"
          ><ChevronDown class="size-3" /></span
        >
        <span class="min-w-0 flex-1 truncate font-medium">{titleOf(entry)}</span>
      </div>
    {:else}
      <div class="prose-entry">
        <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized by DOMPurify in md.ts -->
        {@html renderMarkdown(entry.text)}
      </div>
    {/if}
  </div>
</div>
