<script lang="ts">
  // By area's quiet areas (nothing in them for a while), or a thread's crossed-off entries ("3
  // closed"), as one line, opened like a fold to list them: l or ↵ on it, or a click. It's no entry,
  // so keys about entries pass it by.
  import { QUIET_DAYS } from "./recency";
  import { tally } from "./tally";
  import Bullet from "./Bullet.svelte";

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
  data-selected={selected || undefined}
  class="relative rounded-sm py-0.5 pr-1.5 pl-0.5 text-muted-foreground {selected
    ? focused
      ? 'bg-muted'
      : 'bg-muted/50'
    : ''}"
>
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
    <Bullet folded={!expanded} mark={selected ? (focused ? "focused" : "selected") : undefined} />
    {count}
    {words ?? (count === 1 ? "quiet thread" : "quiet threads")}
  </button>
</div>
