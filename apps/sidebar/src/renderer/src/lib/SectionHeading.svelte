<script lang="ts">
  // A section's heading at Today (and in the threads and pins views): a line j/k stop on, though
  // not an entry. za, ↵, h and l on it (or a click) fold the section or open it again
  // (sections.svelte.ts); folded, it says how much is in it. The Plan's says the day's budget
  // (dayplan.ts), in amber when there's more planned than day left.
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { SECTION_NAMES, type Section } from "./outline";
  import { toggleSection } from "./sectionkeys";
  import { tally } from "./tally";
  import LineMark from "./LineMark.svelte";
  import type { Detail } from "./plantext";

  const {
    heading,
    folded,
    note,
    selected,
    focused,
    top,
    onselect,
  }: {
    heading: Section;
    folded?: number;
    note?: Detail;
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
    title={folded ? "Folded: open it (l, za or ↵)" : "Fold it (h, za or ↵)"}
    use:tally={"fold.section"}
    onclick={() => {
      onselect();
      toggleSection(heading);
    }}
    >{SECTION_NAMES[heading]}{#if folded}<span class="font-normal tabular-nums text-muted-foreground/70">{folded}</span
      ><ChevronRight class="size-3 text-muted-foreground/70" />{/if}{#if note && !folded}<span
        class="ml-auto font-medium tabular-nums {note.warn
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-foreground/70'}">{note.text}</span
      >{/if}</button
  >
</LineMark>
