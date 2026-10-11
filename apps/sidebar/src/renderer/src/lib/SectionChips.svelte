<script lang="ts">
  // Today's summary line: each section there is, with how much is in it, so nothing below the
  // fold goes unseen. A chip opens its section (if folded) and goes to it; } and { move by
  // section too (sectionkeys.ts).
  import { SECTION_NAMES } from "./outline";
  import { outline } from "./selection.svelte";
  import { openSection, sectionCounts } from "./sectionkeys";
  import { folds } from "./sections.svelte";
  import { used } from "./usage";

  const chips = $derived(sectionCounts(outline.allRows, outline.folding.counts));
</script>

{#if chips.length > 1}
  <div class="mt-1 flex flex-wrap gap-1 text-[0.625rem]">
    {#each chips as c (c.s)}
      <button
        type="button"
        class="flex items-center gap-1 rounded-sm px-1 whitespace-nowrap hover:bg-muted hover:text-foreground {folds.has(
          c.s,
        )
          ? 'bg-muted/40 text-muted-foreground/70'
          : 'bg-muted text-muted-foreground'}"
        title={folds.has(c.s) ? "Folded: open it and go there" : "Go there (} and { move by section)"}
        onclick={() => {
          used("section.chip", "click");
          void openSection(c.s);
        }}>{SECTION_NAMES[c.s]}<span class="tabular-nums text-foreground/60">{c.n}</span></button
      >
    {/each}
  </div>
{/if}
