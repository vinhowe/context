<script lang="ts">
  // In By area, a thread filed in several threads shows under each: this says where else, so it
  // reads as one thing in several places.
  import { titleOf, type Id } from "$shared/model";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import Link2 from "@lucide/svelte/icons/link-2";

  const { others, rev }: { others: readonly Id[]; rev: number } = $props();

  const names = $derived.by(() => {
    track(rev);
    return others.map((id) => titleOf(store.model.get(id))).join(", ");
  });
</script>

{#if others.length}
  <span
    class="flex max-w-[50%] min-w-0 shrink items-center gap-0.5 self-center text-[0.625rem] text-muted-foreground/70"
    title="Also in {names}: it shows under each"
    ><Link2 class="size-3 shrink-0" /><span class="truncate">also in {names}</span></span
  >
{/if}
