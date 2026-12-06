<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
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
  <Tooltip
    label={copyPlain("sidebar.mirror.title", { names })}
    side="top"
    class="max-w-[50%] min-w-0 shrink self-center"
  >
    <span class="flex min-w-0 items-center gap-0.5 text-3xs text-muted-foreground/70">
      <Icon name="link" class="size-3 shrink-0" /><span class="truncate">
        <Copy id="sidebar.mirror.also_in" />
        {#each list as o, i (o.id)}<span class={nameFontOf(o.id)}>{o.title}</span>{i < list.length - 1
            ? ", "
            : ""}{/each}
      </span>
    </span>
  </Tooltip>
{/if}
