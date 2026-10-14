<script lang="ts">
  // A thread row's start (Entry.svelte): its fold arrow, how the day's going with it, and its
  // title, which goes in. Whether it's for planning (openkeys.ts): a sky dot if it can be suggested
  // (unless it's on the day's plan, which says so already); kept out (+), muted behind a dashed
  // circle.
  import type { Component } from "svelte";
  import type { Entry, Id } from "$shared/model";
  import { tally } from "./tally";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import CircleDashed from "@lucide/svelte/icons/circle-dashed";
  import CircleDot from "@lucide/svelte/icons/circle-dot";
  import { planningOf } from "./openkeys";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { ui } from "./ui.svelte";

  const {
    entry,
    title,
    expanded,
    standIn,
    tone,
    PlanIcon,
    ontoggle,
    onjump,
  }: {
    entry: Entry;
    title: string;
    expanded: boolean;
    standIn: boolean;
    tone: string;
    /** How the day's going with it, if it's on the plan. */
    PlanIcon?: Component<{ class?: string }>;
    ontoggle: () => void;
    onjump: (id: Id) => void;
  } = $props();
  // (The entry is the model's, changed in place: read again at each change to the log.)
  const planning = $derived.by(() => {
    track(store.rev);
    // (Bare, as in Context's panel, nothing is planned from here.)
    return standIn || ui.bare ? undefined : planningOf(entry);
  });
  const shut = $derived(planning === "out");
</script>

<button
  class="flex w-3 shrink-0 justify-center self-center text-muted-foreground hover:text-foreground"
  title="l / h to open and fold"
  use:tally={"fold.toggle"}
  onclick={(e) => {
    e.stopPropagation();
    ontoggle();
  }}
  >{#if expanded}<ChevronDown class="size-3" />{:else}<ChevronRight class="size-3" />{/if}</button
>
{#if PlanIcon}<PlanIcon class="size-3 shrink-0 self-center text-muted-foreground" />{/if}
{#if shut}<span class="flex shrink-0 self-center text-muted-foreground/60" title="Not for planning: + puts it back"
    ><CircleDashed class="size-3" /></span
  >{:else if planning === "for" && !PlanIcon}<span
    class="flex shrink-0 self-center text-sky-600 dark:text-sky-400"
    title="For planning: + keeps it out"><CircleDot class="size-3" /></span
  >{/if}
<button
  class="min-w-0 flex-1 truncate text-left font-medium hover:underline {tone} {shut ? 'text-muted-foreground' : ''}"
  title="Enter to go in"
  use:tally={["row.enter", "dblclick"]}
  ondblclick={(e) => {
    e.stopPropagation();
    if (standIn) ontoggle();
    else onjump(entry.id);
  }}>{title}</button
>
