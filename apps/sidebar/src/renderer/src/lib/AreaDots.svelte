<script lang="ts">
  // The areas a thread sits inside, as dots (areas.ts; their colors, dot.ts): hovering one names
  // the area, a click goes into it. A thread in two areas has two: the bridge shows at a glance.
  import { titleOf, type Id } from "$shared/model";
  import { toneOf } from "./dot";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { track } from "./track";
  import { view } from "./view.svelte";

  const { areas, rev, onjump }: { areas: readonly Id[]; rev: number; onjump: (thread: Id) => void } = $props();

  const dots = $derived.by(() => {
    track(rev);
    return areas.map((id) => ({ id, title: titleOf(store.model.get(id)), tone: toneOf(view.tones, id) }));
  });
</script>

{#if dots.length}
  <span class="flex shrink-0 items-center self-center">
    {#each dots as d (d.id)}
      <button
        class="rounded-full p-0.5 hover:bg-muted"
        title={d.title}
        aria-label="Into {d.title}"
        use:tally={"click.area-dot"}
        onclick={(e) => {
          e.stopPropagation();
          onjump(d.id);
        }}><span class="block size-1.5 rounded-full {d.tone}"></span></button
      >
    {/each}
  </span>
{/if}
