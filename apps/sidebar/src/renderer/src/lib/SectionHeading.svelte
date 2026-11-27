<script lang="ts">
  // A section's heading in the threads and pins views and a thread's Linked from (glance's are
  // GlanceHeading.svelte): a line j/k stop on, though not an entry. za, h and l on it (or a click)
  // fold the section or open it again (sections.svelte.ts); folded, it says how much is in it.
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { SECTION_NAMES, type Section } from "./outline";
  import { toggleSection } from "./sectionkeys";
  import { tally } from "./tally";
  import LineMark from "./LineMark.svelte";

  const {
    heading,
    folded,
    selected,
    focused,
    top,
    onselect,
  }: {
    heading: Section;
    folded?: number;
    selected: boolean;
    focused: boolean;
    /** The first line: less room above. */
    top: boolean;
    onselect: () => void;
  } = $props();
</script>

<LineMark {selected} {focused} entry="heading" class={top ? "mt-0" : "mt-1.5"}>
  <button
    type="button"
    class="flex w-full items-center gap-1 py-0.5 text-left text-[0.625rem] font-medium text-foreground/70 hover:text-foreground"
    title={folded !== undefined ? "Folded: open it (l, za or ↵)" : "Fold it (h, za or ↵)"}
    use:tally={"fold.section"}
    onclick={() => {
      onselect();
      toggleSection(heading);
    }}
  >
    {SECTION_NAMES[heading]}{#if folded}<span class="font-plain font-normal tabular-nums text-muted-foreground/70">
        {folded}
      </span><ChevronRight class="size-3 text-muted-foreground/70" />{/if}
  </button>
</LineMark>
