<script lang="ts">
  // A run of time in the thread, folded (focusruns.svelte.ts): "Focused 5 times, 52m in all". A
  // click opens it: each stretch as its own line, as before. Not a row: j/k pass over it.
  import type { Mark } from "./outline";
  import { openRuns, type MarkRun } from "./focusruns.svelte";
  import { duration } from "./time";
  import Divider from "./Divider.svelte";
  import FocusMark from "./FocusMark.svelte";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";

  const { run, now }: { run: MarkRun; now: number } = $props();
  const first = $derived(run.marks[0]);
  const open = $derived(openRuns.has(run.key));
  /** Inside the open run, the first stretch's divider is the run's own. */
  const inside = (m: Mark, i: number): Mark => (i === 0 ? { ...m, time: false } : m);
</script>

{#if first?.time}<Divider day={first.day} time={first.span.start} />{/if}
<button
  type="button"
  class="flex w-full cursor-default items-center gap-1 px-1.5 py-px text-left text-[0.625rem] text-muted-foreground/70 hover:text-muted-foreground"
  onclick={() => (open ? openRuns.delete(run.key) : openRuns.add(run.key))}
>
  <span class="flex w-3 shrink-0 justify-center"
    >{#if open}<ChevronDown class="size-3" />{:else}<ChevronRight class="size-3" />{/if}</span
  >
  <span class="shrink-0">Focused {run.marks.length} times, {duration(run.ms)} in all</span>
</button>
{#if open}
  <div class="pl-3">
    {#each run.marks as m, i (m.key)}
      <FocusMark mark={inside(m, i)} {now} />
    {/each}
  </div>
{/if}
