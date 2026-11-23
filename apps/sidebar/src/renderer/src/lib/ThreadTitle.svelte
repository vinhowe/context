<script lang="ts">
  // A thread row's start (Entry.svelte): its fold arrow and its name (wrapped, as any point is),
  // which goes in.
  import type { Entry, Id } from "$shared/model";
  import { tally } from "./tally";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";

  const {
    entry,
    title,
    expanded,
    tone,
    ontoggle,
    onjump,
  }: {
    entry: Entry;
    title: string;
    expanded: boolean;
    tone: string;
    ontoggle: () => void;
    onjump: (id: Id) => void;
  } = $props();
</script>

<button
  class="flex h-lh w-3 shrink-0 items-center justify-center self-start text-muted-foreground hover:text-foreground"
  title="l / h to open and fold"
  use:tally={"fold.toggle"}
  onclick={(e) => {
    e.stopPropagation();
    ontoggle();
  }}
  >{#if expanded}<ChevronDown class="size-3" />{:else}<ChevronRight class="size-3" />{/if}</button
>
<button
  class="min-w-0 flex-1 text-left font-body break-words hover:underline {tone}"
  title="Enter to go in"
  use:tally={["row.enter", "dblclick"]}
  ondblclick={(e) => {
    e.stopPropagation();
    onjump(entry.id);
  }}>{title}</button
>
