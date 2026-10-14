<script lang="ts">
  // By area's quiet areas (nothing in them for a while), or a thread's crossed-off entries ("3
  // closed"), as one line, opened like a fold to list them: l or ↵ on it, or a click. It's no entry,
  // so keys about entries pass it by.
  import { QUIET_DAYS } from "./recency";
  import { tally } from "./tally";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";

  const {
    count,
    words,
    expanded,
    selected,
    focused,
    onselect,
    ontoggle,
  }: {
    count: number;
    /** What they are (none: quiet threads). */
    words?: string;
    expanded: boolean;
    selected: boolean;
    focused: boolean;
    onselect: () => void;
    ontoggle: () => void;
  } = $props();
</script>

<!-- (data-entry: so the behavior record sees it selected, like any row.) -->
<div
  data-entry="quiet"
  class="relative rounded-sm px-1.5 py-0.5 text-muted-foreground {selected
    ? focused
      ? 'bg-muted'
      : 'bg-muted/50'
    : ''}"
>
  {#if selected}
    <div
      class="absolute top-1 bottom-1 left-0 w-0.5 rounded-full {focused ? 'bg-primary' : 'bg-muted-foreground/40'}"
    ></div>
  {/if}
  <button
    class="flex w-full items-center gap-1 text-left hover:text-foreground"
    title={words
      ? "Crossed off (x in the thread): l or ↵ opens and folds"
      : `Areas with nothing in them for ${String(QUIET_DAYS)} days: l or ↵ opens and folds`}
    use:tally={"click.quiet"}
    onclick={() => {
      onselect();
      ontoggle();
    }}
  >
    <span class="flex w-3 shrink-0 justify-center"
      >{#if expanded}<ChevronDown class="size-3" />{:else}<ChevronRight class="size-3" />{/if}</span
    >
    {count}
    {words ?? (count === 1 ? "quiet thread" : "quiet threads")}
  </button>
</div>
