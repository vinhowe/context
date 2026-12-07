<script lang="ts">
  // The areas a thread in Today's Recent sits inside, named after its title, the biggest first
  // (areas.ts): a click on one goes into it. Kept quiet however many there are: two names at
  // most, each cut short, and "+N" for the rest (hovering names them all).
  import { Tooltip } from "@context/ui";
  import { copyPlain } from "./copy";
  import { nameFontOf } from "./namefont";
  import { titleOf, type Id } from "$shared/model";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { track } from "./track";

  const SHOWN = 2;

  const { areas, rev, onjump }: { areas: readonly Id[]; rev: number; onjump: (thread: Id) => void } = $props();

  const named = $derived.by(() => {
    track(rev);
    return areas.map((id) => ({ id, title: titleOf(store.model.get(id)) }));
  });
  const all = $derived(named.map((a) => a.title).join(", "));
  const more = $derived(named.length - SHOWN);
</script>

<Tooltip label={copyPlain("sidebar.areas.in_title", { areas: all })} side="top" class="max-w-[45%] min-w-0 shrink">
  <span class="flex min-w-0 items-baseline gap-0.5 text-3xs text-muted-foreground/70">
    {#each named.slice(0, SHOWN) as a, i (a.id)}
      <button
        type="button"
        class="min-w-0 max-w-24 truncate {nameFontOf(a.id)} hover:text-foreground hover:underline"
        aria-label={copyPlain("sidebar.areas.into_label", { title: a.title })}
        use:tally={"click.area-dot"}
        onclick={(e) => {
          e.stopPropagation();
          onjump(a.id);
        }}
      >
        {a.title}{i < Math.min(SHOWN, named.length) - 1 ? "," : ""}
      </button>
    {/each}
    {#if more > 0}<span class="shrink-0 font-sans tabular-nums">+{more}</span>{/if}
  </span>
</Tooltip>
