<script lang="ts">
  // By area's quiet areas (nothing in them for a while), or a thread's crossed-off entries ("3
  // closed"), as one line, opened like a fold to list them: l or ↵ on it, or a click. It's no entry,
  // so keys about entries pass it by.
  import { Tooltip } from "@context/ui";
  import { Copy } from "@context/dev-review";
  import { copyPlain } from "./copy";
  import { QUIET_DAYS } from "./recency";
  import { bulletMark } from "./rowmark";
  import { rowTint } from "./stance";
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
  class="relative rounded-control px-1.5 py-0.5 text-muted-foreground {rowTint(undefined, selected, focused)}"
>
  <Tooltip
    label={words
      ? copyPlain("sidebar.quiet.closed_title")
      : copyPlain("sidebar.quiet.threads_title", { days: QUIET_DAYS })}
    side="top"
    class="flex w-full"
  >
    <button
      type="button"
      class="flex w-full items-start gap-1 text-left hover:text-foreground"
      use:tally={"click.quiet"}
      onclick={() => {
        onselect();
        ontoggle();
      }}
    >
      <Bullet folded={!expanded} mark={bulletMark(selected, focused)} />
      {#if words === "closed"}
        <Copy id="sidebar.quiet.closed" params={{ count }} />
      {:else if words}
        <span class="font-sans tabular-nums">{count}</span> {words}
      {:else}
        <Copy id="sidebar.quiet.threads" variant={count === 1 ? "one" : "many"} params={{ count }} />
      {/if}
    </button>
  </Tooltip>
</div>
