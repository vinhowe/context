<script lang="ts">
  // What sits between Today's lines (rootlayout.ts RootMark): a buffer's notes, that the Plan is
  // empty (or all done), a new line being written (o, O, p), the week asking on Sunday evening, what's happened in the log (happened.ts), too much planned before a
  // time (in amber), and how many of a section's entries wait for later days.
  import CalendarClock from "@lucide/svelte/icons/calendar-clock";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import Bell from "@lucide/svelte/icons/bell";
  import { clock } from "$shared/daytime";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import type { RootMark } from "./rootlayout";
  import { ui } from "./ui.svelte";
  import { view } from "./view.svelte";
  import NewLine from "./NewLine.svelte";
  import BufferNotes from "./BufferNotes.svelte";

  const { mark: m }: { mark: RootMark } = $props();
</script>

{#if "empty" in m}
  <div class="px-1.5 py-px text-[0.625rem] text-muted-foreground/70">
    {view.day.done.length ? "All done" : "Nothing planned yet"}
  </div>
{:else if "add" in m}
  <NewLine span={m.add} />
{:else if "ask" in m}
  <button
    class="flex w-full items-center gap-1.5 px-1.5 py-px text-left text-[0.625rem] text-amber-600 dark:text-amber-400"
    onclick={() => (ui.adding = { span: "week" })}><Bell class="size-3 shrink-0" />What matters this week?</button
  >
{:else if "notes" in m}
  <BufferNotes span={m.notes} />
{:else if "happened" in m}
  {@const h = m.happened}
  <div class="flex min-w-0 items-center gap-1 px-1.5 py-px text-[0.625rem] text-muted-foreground/80">
    <CircleCheck class="size-3 shrink-0" /><span class="min-w-0 truncate">{h.title}</span><span class="shrink-0"
      >done {clock(h.minute)}</span
    >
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
