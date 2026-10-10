<script lang="ts">
  // The pinned strip, a band of its own under the header (and the thread's notes): the thread's
  // pins (at Today, the overall ones), due ones first, so they stay in view however far the log
  // scrolls. A line jumps to its entry in the log (so does gp, then the next); with more than
  // three, the rest are a click (or g') away.
  import { stanceOverall } from "$shared/feel";
  import { stanceIn, titleOf } from "$shared/model";
  import { jumpToPin } from "./pinkeys";
  import { termOf } from "./pinview";
  import { stanceRow } from "./stance";
  import { store } from "./store.svelte";
  import { tally } from "./tally";
  import { track } from "./track";
  import { togglePins, view } from "./view.svelte";
  import Keys from "./Keys.svelte";
  import Pin from "@lucide/svelte/icons/pin";

  const SHOWN = 3;

  const lines = $derived.by(() => {
    track(store.rev);
    const m = store.model;
    return view.strip.slice(0, SHOWN).map((p) => {
      const e = m.get(p.entry);
      const stance = e && (p.thread ? stanceIn(e, p.thread) : stanceOverall(e));
      return { id: p.entry, title: titleOf(e), term: termOf(m, p, view.today), stance };
    });
  });
  const more = $derived(view.strip.length - SHOWN);
</script>

{#if lines.length}
  <section class="flex shrink-0 flex-col gap-px border-t border-border px-2 pt-1 pb-1.5 text-xs">
    <div class="flex items-center gap-1 pb-0.5 text-[0.625rem] font-medium text-foreground/70">
      Pinned<span class="flex-1"></span><Keys keys="gp" class="h-3.5 font-normal" />
    </div>
    {#each lines as l (l.id)}
      <button
        class="flex min-w-0 items-center gap-1.5 rounded-sm px-1 py-px text-left hover:opacity-80 {l.stance
          ? stanceRow(l.stance, false)
          : 'bg-muted/50'}"
        title="Pinned: go to it (gp)"
        use:tally={"pin.jump"}
        onclick={() => jumpToPin(l.id)}
      >
        <Pin class="size-3 shrink-0 {l.term.warn ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}" />
        <span class="min-w-0 flex-1 truncate text-foreground/90">{l.title}</span>
        <span
          class="shrink-0 text-[0.625rem] tabular-nums {l.term.warn
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-muted-foreground/70'}">{l.term.text}</span
        >
      </button>
    {/each}
    {#if more > 0}
      <button
        class="self-start rounded-sm px-1 text-[0.625rem] text-muted-foreground hover:bg-muted hover:text-foreground"
        title="Every pin (g')"
        use:tally={"pins.view"}
        onclick={togglePins}>+{more} more pinned</button
      >
    {/if}
  </section>
{/if}
