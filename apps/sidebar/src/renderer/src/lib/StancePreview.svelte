<script lang="ts">
  // The stance preview, in the footer above the entry box while you write at a stance into a
  // thread: what the other self said there (1–2 see 4–5, 4–5 see 1–2, 3 both), what's pinned
  // there first, then newest first. It lasts as long as the stance does, gives way to the #
  // picker, and ⇥ filters the thread to the same entries.
  import { Copy } from "@context/dev-review";
  import { nameFontOf } from "./namefont";
  import { stanceOf, titleOf } from "$shared/model";
  import { pinOf } from "$shared/pins";
  import { compose } from "./compose.svelte";
  import { mention } from "./mention.svelte";
  import { store } from "./store.svelte";
  import { STANCE_TONE } from "./stance";
  import { ago } from "./time";
  import { track } from "./track";
  import { ui } from "./ui.svelte";
  import { Badge } from "$lib/components/ui/badge";
  import Keys from "./Keys.svelte";
  import Pin from "@lucide/svelte/icons/pin";

  const SHOWN = 5;

  /** The other side in words: "4–5", "1–2", or both ends. */
  const ends = $derived.by(() => {
    const s = compose.other?.stances ?? [];
    return s.length > 2 ? ["1–2", "4–5"] : [`${String(s[0])}–${String(s.at(-1))}`];
  });

  const said = $derived.by(() => {
    track(store.rev);
    const o = compose.other;
    if (!o) return [];
    const pinned = (id: string): boolean => !!pinOf(store.model, id, o.thread);
    return store.model
      .members(o.thread)
      .map((e) => ({
        id: e.id,
        title: titleOf(e),
        at: e.createdAt,
        stance: stanceOf(e),
        pinned: pinned(e.id),
      }))
      .filter((x) => x.stance !== undefined && o.stances.includes(x.stance))
      .reverse()
      .sort((a, b) => Number(b.pinned) - Number(a.pinned))
      .slice(0, SHOWN);
  });
  const endsVariant = $derived(ends.length > 1 ? "both" : "one");
  const endsParams = $derived<Record<string, string>>(
    ends.length > 1 ? { first: ends[0] ?? "", second: ends[1] ?? "" } : { range: ends[0] ?? "" },
  );
</script>

{#if compose.other && !mention.shown}
  <!-- Part of the footer, above the entry box and its stance chip: the log gives it room rather
       than being covered (the stance can stay while you're back in the outline). -->
  <div class="mb-1.5 overflow-hidden rounded-md border border-border py-0.5">
    <div class="flex items-center gap-1 px-2 pt-0.5 text-[0.625rem] text-muted-foreground">
      <span class="min-w-0 flex-1 truncate">
        <Copy id="sidebar.stance_preview.heading" variant={endsVariant} params={endsParams} />
      </span>
      {#if ui.composerFocused}<Keys keys="⇥" class="h-3.5" /><Copy id="sidebar.stance_preview.filter" />{/if}
    </div>
    {#each said as x (x.id)}
      <div class="mx-0.5 flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 text-foreground/80">
        {#if x.stance}<Badge class="h-4 rounded-sm px-1 tabular-nums {STANCE_TONE[x.stance]}">{x.stance}</Badge>{/if}
        {#if x.pinned}<Pin class="size-3 shrink-0 text-muted-foreground" />{/if}
        <span class="min-w-0 flex-1 truncate {nameFontOf(x.id)}">{x.title}</span>
        <span class="shrink-0 font-plain text-[0.625rem] tabular-nums text-muted-foreground/70">
          {ago(x.at, ui.now)}
        </span>
      </div>
    {:else}
      <div class="px-2 pb-0.5 text-muted-foreground/70">
        <Copy id="sidebar.stance_preview.empty" variant={endsVariant} params={endsParams} />
      </div>
    {/each}
  </div>
{/if}
