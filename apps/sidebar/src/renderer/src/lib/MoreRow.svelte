<script lang="ts">
  // Suggested's line for the rest of the threads active lately (lately.ts): five more each time
  // it's opened, l, ↵ or za on it, or a click.
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { LATELY_STEP } from "./lately";
  import LineMark from "./LineMark.svelte";

  const {
    more,
    selected,
    focused,
    onselect,
    onmore,
  }: { more: number; selected: boolean; focused: boolean; onselect: () => void; onmore: () => void } = $props();
</script>

<LineMark {selected} {focused} entry="more" class="py-0.5">
  <button
    type="button"
    class="flex w-full cursor-default items-center gap-1 text-left text-muted-foreground hover:text-foreground"
    title="Threads active lately: l or ↵ shows {LATELY_STEP} more"
    onclick={() => {
      onselect();
      onmore();
    }}
  >
    <span class="flex w-3 shrink-0 justify-center"><ChevronRight class="size-3" /></span>
    {Math.min(more, LATELY_STEP)} more active lately{more > LATELY_STEP ? `, of ${String(more)}` : ""}
  </button>
</LineMark>
