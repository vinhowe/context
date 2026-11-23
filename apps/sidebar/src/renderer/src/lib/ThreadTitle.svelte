<script lang="ts">
  // A thread row's start (Entry.svelte): its fold arrow, how the day's going with it, and its
  // title, which goes in. (Whether it's for planning is the header's to say, in it.)
  import type { Component } from "svelte";
  import type { Entry, Id } from "$shared/model";
  import { tally } from "./tally";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";

  const {
    entry,
    title,
    expanded,
    tone,
    PlanIcon,
    ontoggle,
    onjump,
  }: {
    entry: Entry;
    title: string;
    expanded: boolean;
    tone: string;
    /** How the day's going with it, if it's on the plan. */
    PlanIcon?: Component<{ class?: string }>;
    ontoggle: () => void;
    onjump: (id: Id) => void;
  } = $props();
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
<button
  class="min-w-0 flex-1 truncate text-left font-medium hover:underline {tone}"
  title="Enter to go in"
  use:tally={["row.enter", "dblclick"]}
  ondblclick={(e) => {
    e.stopPropagation();
    onjump(entry.id);
  }}>{title}</button
>
