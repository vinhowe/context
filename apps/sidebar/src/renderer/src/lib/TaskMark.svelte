<script lang="ts">
  // A stretch of a task in Today's log: its color, what it's called, when and how long. Not a
  // row: j/k pass over it. Hovering it replays the task over the screen.
  import type { TaskMark } from "./tasklog";
  import { taskLabels } from "./tasklabels.svelte";
  import { clock, duration } from "./time";
  import { used } from "./usage";

  const { mark, now }: { mark: TaskMark; now: number } = $props();
  const ms = $derived(mark.ms + (mark.now ? now - mark.to : 0));
  const label = $derived(taskLabels.of[mark.task] ?? "");
</script>

<div
  role="img"
  aria-label={label || "A task"}
  class="flex items-center gap-1.5 px-1.5 py-px text-[0.625rem] text-muted-foreground/70"
  onmouseenter={() => {
    used("log.task-replay", "hover");
    window.sidebar.replayTask(mark.spans, mark.color);
  }}
  onmouseleave={() => {
    window.sidebar.replayTask(null, "");
  }}
>
  <span class="size-2 shrink-0 rounded-[2px]" style:background={mark.color}></span>
  {#if label}<span class="min-w-0 truncate">{label}</span>{/if}
  <span class="shrink-0 tabular-nums"
    >{clock(new Date(mark.from).toISOString())}, {duration(ms)}{mark.now ? " so far" : ""}</span
  >
</div>
