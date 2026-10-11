<script lang="ts">
  // A section's heading at Today (and in the threads and pins views): a click folds the section
  // or opens it again (sections.svelte.ts); folded, it says how much is in it.
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { SECTION_NAMES, type Section } from "./outline";
  import { toggleSection } from "./sectionkeys";
  import { tally } from "./tally";

  const { heading, folded, class: cls }: { heading: Section; folded?: number; class: string } = $props();
</script>

<button
  type="button"
  class="flex w-full items-center gap-1 text-left hover:text-foreground {cls}"
  title={folded ? "Folded: open it" : "Fold it (zf)"}
  use:tally={"fold.section"}
  onclick={() => {
    toggleSection(heading);
  }}
  >{SECTION_NAMES[heading]}{#if folded}<span class="font-normal tabular-nums text-muted-foreground/70">{folded}</span
    ><ChevronRight class="size-3 text-muted-foreground/70" />{/if}</button
>
