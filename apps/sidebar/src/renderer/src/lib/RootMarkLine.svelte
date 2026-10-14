<script lang="ts">
  // What sits between Today's lines (rootlayout.ts RootMark): how to fill an empty Plan (or that it's
  // all done), too much planned before a time (in amber), and how many of a section's entries wait
  // for later days.
  import CalendarClock from "@lucide/svelte/icons/calendar-clock";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import type { RootMark } from "./rootlayout";
  import { view } from "./view.svelte";
  import Keys from "./Keys.svelte";

  const { mark: m }: { mark: RootMark } = $props();
</script>

{#if "empty" in m}
  <div class="flex items-center gap-1 px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
    {view.day.done.length ? "All done" : "Nothing planned yet"}: <Keys keys="C" class="h-3.5" /> plans {view.day.done
      .length
      ? "more"
      : "something"}
  </div>
{:else if "over" in m}
  <div class="flex min-w-0 items-center gap-1 px-1.5 py-px text-[0.625rem] text-amber-600 dark:text-amber-400">
    <TriangleAlert class="size-3 shrink-0" /><span class="truncate">{m.over}</span>
  </div>
{:else}
  <div class="flex items-center gap-1.5 px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
    <CalendarClock class="size-3 shrink-0" />{m.waiting} waiting for later days
  </div>
{/if}
