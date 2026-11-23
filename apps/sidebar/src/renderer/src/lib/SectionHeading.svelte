<script lang="ts">
  // A section's heading at glance (and in the threads and pins views): a line j/k stop on, though
  // not an entry. za, h and l on it (or a click) fold the section or open it again
  // (sections.svelte.ts); folded, it says how much is in it. At glance it's its thread's name and
  // always says how much is in it (glance.ts); ↵ goes into that thread.
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import type { Said } from "./glance";
  import { SECTION_NAMES, type Section } from "./outline";
  import { toggleSection } from "./sectionkeys";
  import { tally } from "./tally";
  import LineMark from "./LineMark.svelte";
  import { claudeFont } from "./claudecopy";

  const {
    heading,
    folded,
    said,
    selected,
    focused,
    top,
    onselect,
  }: {
    heading: Section;
    folded?: number;
    said?: Said;
    selected: boolean;
    focused: boolean;
    /** The first line: less room above. */
    top: boolean;
    onselect: () => void;
  } = $props();
  /** Folded (at glance, even with nothing in it). */
  const shut = $derived(folded !== undefined);
</script>

<LineMark {selected} {focused} entry="heading" class={top ? "mt-0" : "mt-1.5"}>
  <button
    type="button"
    class="flex w-full items-center gap-1 py-0.5 text-left text-[0.625rem] font-medium text-foreground/70 hover:text-foreground"
    title={said
      ? `${shut ? "Folded: open it (l or za)" : "Fold it (h or za)"}, ↵ to go in`
      : shut
        ? "Folded: open it (l, za or ↵)"
        : "Fold it (h, za or ↵)"}
    use:tally={"fold.section"}
    onclick={() => {
      onselect();
      toggleSection(heading);
    }}
  >
    {#if said}
      {#if shut}<ChevronRight class="size-3 shrink-0 text-muted-foreground/70" />{:else}<ChevronDown
          class="size-3 shrink-0 text-muted-foreground/70"
        />{/if}
      <span class="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">{said.name}</span>
      <span class="shrink-0 rounded-sm bg-muted px-1 font-normal tabular-nums text-muted-foreground">{said.count}</span>
    {:else}
      <span class={claudeFont(SECTION_NAMES[heading])}>{SECTION_NAMES[heading]}</span>{#if folded}<span
          class="font-normal tabular-nums text-muted-foreground/70">{folded}</span
        ><ChevronRight class="size-3 text-muted-foreground/70" />{/if}
    {/if}
  </button>
</LineMark>
