<script lang="ts">
  // Today's summary line: each section there is, with how much is in it, so nothing below the
  // fold goes unseen. A chip opens its section (if folded) and goes to it; } and { move by
  // section too (sectionkeys.ts). Always one line, there even when empty, scrolling sideways when
  // the chips don't fit: a section coming or going never moves the log below it (the user: adding
  // to the plan made it jerk down).
  import { SECTION_NAMES } from "./outline";
  import { claudeFont } from "./claudecopy";
  import { thisPane } from "./panes.svelte";
  import { openSection, sectionCounts } from "./sectionkeys";
  import { folds } from "./sections.svelte";
  import { used } from "./usage";

  const { outline } = thisPane();

  const chips = $derived(sectionCounts(outline.allRows, outline.folding.counts));
</script>

<div class="mt-1 flex h-4 gap-1 overflow-x-auto overflow-y-hidden text-[0.625rem] [scrollbar-width:none]">
  {#each chips as c (c.s)}
    <button
      type="button"
      class="flex shrink-0 items-center gap-1 rounded-sm px-1 whitespace-nowrap hover:bg-muted hover:text-foreground {folds.has(
        c.s,
      )
        ? 'bg-muted/40 text-muted-foreground/70'
        : 'bg-muted text-muted-foreground'}"
      title={folds.has(c.s) ? "Folded: open it and go there" : "Go there (} and { move by section)"}
      onclick={() => {
        used("section.chip", "click");
        void openSection(c.s);
      }}
      ><span class={claudeFont(SECTION_NAMES[c.s])}>{SECTION_NAMES[c.s]}</span><span
        class="tabular-nums text-foreground/60">{c.n}</span
      ></button
    >
  {/each}
</div>
