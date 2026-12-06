<script lang="ts">
  // Today's summary line: each section there is, with how much is in it, so nothing below the
  // fold goes unseen. A chip opens its section (if folded) and goes to it; } and { move by
  // section too (sectionkeys.ts). Always one line, there even when empty, scrolling sideways when
  // the chips don't fit: a section coming or going never moves the log below it (the user: adding
  // to the plan made it jerk down).
  import { Tooltip } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import { copyPlain } from "./copy";
  import { thisPane } from "./panes.svelte";
  import { openSection, sectionCounts } from "./sectionkeys";
  import { folds } from "./sections.svelte";
  import { used } from "./usage";

  const { outline } = thisPane();

  const chips = $derived(sectionCounts(outline.allRows, outline.folding.counts));
</script>

<div class="mt-1.5 flex h-5 items-center gap-1 overflow-x-auto overflow-y-hidden text-3xs [scrollbar-width:none]">
  {#each chips as c (c.s)}
    {@const chipLabel = copyPlain("sidebar.section_chip.title", undefined, folds.has(c.s) ? "folded" : "open")}
    <Tooltip label={chipLabel} side="bottom">
      <button
        type="button"
        aria-label={chipLabel}
        class="flex h-5 shrink-0 items-center gap-1 rounded-control px-1.5 whitespace-nowrap hover:bg-muted hover:text-foreground {folds.has(
          c.s,
        )
          ? 'bg-muted/40 text-muted-foreground/70'
          : 'bg-muted/80 text-muted-foreground'}"
        onclick={() => {
          used("section.chip", "click");
          void openSection(c.s);
        }}
      >
        <Copy id="sidebar.section.{c.s}" /><span class="font-sans tabular-nums text-foreground/60">{c.n}</span>
      </button>
    </Tooltip>
  {/each}
</div>
