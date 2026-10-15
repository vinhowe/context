<script lang="ts">
  // A pane whose name several threads go by: which is it? Each told apart as the sidebar does
  // (names.ts nameContext: where it lives, when it was last active), the most lately active first;
  // j, k and return (choose.svelte.ts), or a click. Chosen, it's held on this device from then on.
  import { titleOf } from "$shared/model";
  import { nameContext } from "$shared/names";
  import { store } from "$lib/store.svelte";
  import { choosing } from "./choose.svelte";
  import { holdThread, place } from "./place.svelte";
</script>

<div class="min-h-0 flex-1 border-t border-border px-2 py-2">
  <div class="pb-1.5 text-muted-foreground">Several threads go by this name: which is it?</div>
  {#each place.choices as c, i (c.id)}
    <button
      type="button"
      class="flex w-full items-baseline gap-2 rounded px-1.5 py-1 text-left {i === choosing.at
        ? 'bg-sidebar-accent'
        : ''}"
      onclick={() => {
        holdThread(c.id);
      }}
    >
      <span class="font-medium">{titleOf(c)}</span>
      <span class="min-w-0 flex-1 truncate text-muted-foreground">{nameContext(store.model, c, Date.now())}</span>
    </button>
  {/each}
</div>
