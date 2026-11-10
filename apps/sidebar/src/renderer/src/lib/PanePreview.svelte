<script lang="ts">
  // A pane without the keyboard (panes.svelte.ts): its name, its notes and its rows, as words. A
  // click moves into it.
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import type { Target } from "./panes.svelte";
  import { previewOf } from "./panepreview";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { view } from "./view.svelte";

  const { target, width, onenter }: { target: Target; width: number; onenter: () => void } = $props();

  const p = $derived.by(() => {
    track(store.rev);
    return previewOf(store.model, target, view.today, view.hidden);
  });
</script>

<button
  type="button"
  style:width="{width}px"
  class="flex h-screen shrink-0 flex-col overflow-hidden border-r border-sidebar-border bg-sidebar px-2 pt-1.5 text-left text-xs/relaxed text-sidebar-foreground/80 hover:bg-muted/30"
  title="Into this pane (⌃w h, ⌃w l)"
  onclick={onenter}
>
  <div class="line-clamp-2 text-sm font-semibold break-words text-foreground">{p.title}</div>
  {#if p.under}<div class="text-[0.625rem] text-muted-foreground">{p.under}</div>{/if}
  {#if p.notes}<div class="mt-1 line-clamp-4 whitespace-pre-wrap text-muted-foreground">{p.notes}</div>{/if}
  <div class="mt-1.5 flex min-h-0 flex-col gap-0.5 overflow-hidden">
    {#each p.rows as r (r.id)}
      <div class="flex min-w-0 items-center gap-1 {r.done ? 'text-muted-foreground line-through' : ''}">
        {#if r.done}<CircleCheck class="size-3 shrink-0" />{/if}
        <span class="truncate">{r.text}</span>
      </div>
    {:else}
      <div class="text-muted-foreground/60">Nothing yet</div>
    {/each}
  </div>
</button>
