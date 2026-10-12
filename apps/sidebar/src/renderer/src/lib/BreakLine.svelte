<script lang="ts">
  // Time for an app (a break, the phone's) in the Plan: a pause, not a piece of work, so one slim
  // line rather than an entry's row: the app, its why if it has one, and, placed inside a task,
  // indented under it with how far in; how long, at the right, as the Plan says it. No circle, no stance, no chip for its thread (the
  // thread is the app). Still a row j/k stop on: dd takes it off.
  import Coffee from "@lucide/svelte/icons/coffee";
  import type { Detail, RowPlan } from "./plantext";
  import { duration } from "./time";
  import Details from "./Details.svelte";
  import LineMark from "./LineMark.svelte";

  const {
    pause,
    details,
    selected,
    focused,
    onselect,
  }: {
    pause: NonNullable<RowPlan["pause"]>;
    details: Detail[];
    selected: boolean;
    focused: boolean;
    onselect: () => void;
  } = $props();
</script>

<LineMark {selected} {focused} entry="break" class={pause.into !== undefined ? "ml-4" : ""}>
  <button
    type="button"
    class="flex w-full min-w-0 cursor-default items-center gap-1.5 py-0.5 text-left text-[0.6875rem] whitespace-nowrap text-muted-foreground"
    onclick={onselect}
  >
    <Coffee class="size-3 shrink-0" />
    <span class="shrink-0 text-foreground/80">{pause.name}</span>
    {#if pause.into !== undefined}<span class="shrink-0 tabular-nums">{duration(pause.into * 60_000)} in</span>{/if}
    {#if pause.why}<span class="min-w-0 truncate text-muted-foreground/70">{pause.why}</span>{/if}
    <span class="flex-1"></span>
    <span class="flex shrink-0 items-center gap-1 tabular-nums"><Details list={details} strong={false} /></span>
  </button>
</LineMark>
