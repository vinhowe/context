<script lang="ts">
  // Time spent in the thread, as a line in its log: "Focused for 38m, then Exercise". Not a row:
  // j/k pass over it. One that starts a sitting (or a day) has a divider above it saying when.
  import { titleOf } from "$shared/model";
  import { Badge } from "$lib/components/ui/badge";
  import type { Mark } from "./outline";
  import { store } from "./store.svelte";
  import { duration } from "./time";
  import { used } from "./usage";
  import { switchTo } from "./view.svelte";
  import Divider from "./Divider.svelte";
  import Timer from "@lucide/svelte/icons/timer";

  const { mark, now }: { mark: Mark; now: number } = $props();
  const span = $derived(mark.span);
</script>

{#if mark.time}<Divider day={mark.day} time={span.start} />{/if}
<div class="flex items-center gap-1.5 px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
  <div class="flex min-w-0 flex-1 items-center gap-1">
    <Timer class="size-3 shrink-0" />
    {#if span.end}
      <span class="shrink-0">Focused for {duration(Date.parse(span.end) - Date.parse(span.start))}, then</span>
      {#if span.how === "switch" && span.to}
        {@const to = span.to}
        <Badge
          variant="outline"
          class="h-4 max-w-40 min-w-0 shrink cursor-default rounded-sm px-1 font-normal hover:bg-muted"
          onclick={() => {
            used("click.visit", "click");
            switchTo(to);
          }}><span class="truncate font-body">{titleOf(store.model.get(to))}</span></Badge
        >
      {:else}
        <span class="shrink-0">{span.how === "idle" ? "away" : "no thread"}</span>
      {/if}
    {:else}
      <span
        >{now - Date.parse(span.start) < 60_000
          ? "Focused now"
          : `Focused, ${duration(now - Date.parse(span.start))} so far`}</span
      >
    {/if}
  </div>
</div>
