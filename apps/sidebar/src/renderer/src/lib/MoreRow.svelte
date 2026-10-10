<script lang="ts">
  // A list's line for the rest (lately.ts: Suggested's threads active lately, or Unsorted): five
  // more each time it's opened (l, ↵ or za on it, or a click), and back to five with h, zM or
  // its "fewer" (with all shown, the line is "fewer").
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { MORE_STEP, type MoreSection } from "./lately";
  import LineMark from "./LineMark.svelte";

  /** What the rest is called, per list. */
  const REST: Record<MoreSection, string> = { suggested: "active lately", unsorted: "unsorted" };

  const {
    list,
    more,
    expanded,
    selected,
    focused,
    onselect,
    onmore,
    onfewer,
  }: {
    list: MoreSection;
    more: number;
    expanded: boolean;
    selected: boolean;
    focused: boolean;
    onselect: () => void;
    onmore: () => void;
    onfewer: () => void;
  } = $props();
</script>

<LineMark {selected} {focused} entry="more" class="flex items-center gap-2 py-0.5">
  <button
    type="button"
    class="flex min-w-0 cursor-default items-center gap-1 text-left text-muted-foreground hover:text-foreground"
    title={more ? `l or ↵ shows ${String(MORE_STEP)} more` : "h or ↵ goes back to five"}
    onclick={() => {
      onselect();
      if (more) onmore();
      else onfewer();
    }}
  >
    <span class="flex w-3 shrink-0 justify-center"
      >{#if more}<ChevronRight class="size-3" />{:else}<ChevronDown class="size-3" />{/if}</span
    >
    {#if more}
      {Math.min(more, MORE_STEP)} more {REST[list]}{more > MORE_STEP ? `, of ${String(more)}` : ""}
    {:else}
      fewer
    {/if}
  </button>
  {#if more && expanded}
    <button
      type="button"
      class="shrink-0 cursor-default text-[0.625rem] text-muted-foreground/70 hover:text-foreground"
      title="h goes back to five"
      onclick={() => {
        onselect();
        onfewer();
      }}>fewer</button
    >
  {/if}
</LineMark>
