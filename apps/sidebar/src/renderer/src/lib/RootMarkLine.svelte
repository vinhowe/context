<script lang="ts">
  // What sits between Today's lines (rootlayout.ts RootMark): how to fill an empty Plan, where the day
  // moves into another part, too much planned before a time (in amber), where now is, and how many
  // of a section's entries wait for later days.
  import CalendarClock from "@lucide/svelte/icons/calendar-clock";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import type { RootMark } from "./rootlayout";
  import { view } from "./view.svelte";
  import Keys from "./Keys.svelte";

  const { mark: m }: { mark: RootMark } = $props();
</script>

{#if "empty" in m}
  <div class="flex items-center gap-1 px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
    Nothing planned yet: <Keys keys="c" class="h-3.5" /> on a row puts it on {view.kind === "today"
      ? "today's"
      : "this day's"} plan
  </div>
{:else if "part" in m}
  <div class="px-1.5 pt-1 text-[0.625rem] text-muted-foreground/70">{m.part[0]?.toUpperCase()}{m.part.slice(1)}</div>
{:else if "over" in m}
  <div class="flex min-w-0 items-center gap-1 px-1.5 py-px text-[0.625rem] text-amber-600 dark:text-amber-400">
    <TriangleAlert class="size-3 shrink-0" /><span class="truncate">{m.over}</span>
  </div>
{:else if "now" in m}
  <div class="mx-1.5 my-px flex items-center gap-1" title="Now">
    <div class="size-1.5 rounded-full bg-red-500/80"></div>
    <div class="h-px flex-1 bg-red-500/50"></div>
  </div>
{:else}
  <div class="flex items-center gap-1.5 px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
    <CalendarClock class="size-3 shrink-0" />{m.waiting} waiting for later days
  </div>
{/if}
