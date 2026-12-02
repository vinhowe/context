<script lang="ts">
  import { Icon } from "@context/ui";
  // In By area, a thread filed in several threads shows under each: this says where else, so it
  // reads as one thing in several places.
  import { Copy } from "@context/dev-review";
  import { titleOf, type Id } from "$shared/model";
  import { copyPlain } from "./copy";
  import { nameFontOf } from "./namefont";
  import { store } from "./store.svelte";
  import { track } from "./track";

  const { others, rev }: { others: readonly Id[]; rev: number } = $props();

  const list = $derived.by(() => {
    track(rev);
    return others.map((id) => ({ id, title: titleOf(store.model.get(id)) }));
  });
  const names = $derived(list.map((o) => o.title).join(", "));
</script>

{#if others.length}
  <span
    class="flex max-w-[50%] min-w-0 shrink items-center gap-0.5 self-center text-[0.625rem] text-muted-foreground/70"
    title={copyPlain("sidebar.mirror.title", { names })}
  >
    <Icon name="link" class="size-3 shrink-0" /><span class="truncate">
      <Copy id="sidebar.mirror.also_in" />
      {#each list as o, i (o.id)}<span class={nameFontOf(o.id)}>{o.title}</span>{i < list.length - 1 ? ", " : ""}{/each}
    </span>
  </span>
{/if}
