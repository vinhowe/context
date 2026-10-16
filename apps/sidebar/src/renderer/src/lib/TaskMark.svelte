<script lang="ts">
  // A stretch of a task in Today's log: its color, what it's called, when and how long. A line
  // j/k stop on, though not an entry.
  import type { TaskMark } from "./tasklog";
  import { taskLabels } from "./tasklabels.svelte";
  import { clock, duration } from "./time";
  import LineMark from "./LineMark.svelte";

  const {
    mark,
    now,
    inside,
    selected,
    focused,
    onselect,
  }: {
    mark: TaskMark;
    now: number;
    /** In an open fold. */
    inside: boolean;
    selected: boolean;
    focused: boolean;
    onselect: () => void;
  } = $props();
  const ms = $derived(mark.ms + (mark.now ? now - mark.to : 0));
  const label = $derived(taskLabels.of[mark.task] ?? "");
</script>

<LineMark {selected} {focused} entry="task" class={inside ? "pl-5" : ""}>
  <button
    type="button"
    aria-label={label || "A task"}
    class="flex w-full cursor-default items-center gap-1.5 py-0.5 text-left text-[0.625rem] text-muted-foreground/70"
    onclick={onselect}
  >
    <span class="size-2 shrink-0 rounded-[2px]" style:background={mark.color}></span>
    {#if label}<span class="min-w-0 truncate">{label}</span>{/if}
    <span class="shrink-0 tabular-nums"
      >{clock(new Date(mark.from).toISOString())},
      <span class="font-semibold text-foreground/90">{duration(ms)}</span>{mark.now ? " so far" : ""}</span
    >
  </button>
</LineMark>
