<script lang="ts">
  // A stretch of a task in Today's log: its color, what it's called, when and how long. A line
  // j/k stop on, though not an entry: hovered, or selected while the sidebar has the keyboard, it
  // replays the task over the screen (once each time; the line refreshing doesn't start it again).
  // The current task never replays: you're in it.
  import { untrack } from "svelte";
  import type { TaskMark } from "./tasklog";
  import { taskLabels } from "./tasklabels.svelte";
  import { clock, duration } from "./time";
  import { used } from "./usage";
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

  function replay(via: string): void {
    if (mark.current) return;
    used("log.task-replay", via);
    window.sidebar.replayTask($state.snapshot(mark.spans), mark.color);
  }
  const stop = (): void => {
    window.sidebar.replayTask(null, "");
  };

  // Only the line chosen, and the sidebar having the keyboard, start it (and stop it).
  const key = $derived(mark.key);
  $effect(() => {
    if (!key || !selected || !focused) return;
    untrack(() => {
      replay("key");
    });
    return stop;
  });
</script>

<LineMark {selected} {focused} entry="task" class={inside ? "pl-5" : ""}>
  <button
    type="button"
    aria-label={label || "A task"}
    class="flex w-full cursor-default items-center gap-1.5 py-0.5 text-left text-[0.625rem] text-muted-foreground/70"
    onclick={onselect}
    onmouseenter={() => {
      replay("hover");
    }}
    onmouseleave={() => {
      if (!selected) stop();
    }}
  >
    <span class="size-2 shrink-0 rounded-[2px]" style:background={mark.color}></span>
    {#if label}<span class="min-w-0 truncate">{label}</span>{/if}
    <span class="shrink-0 tabular-nums"
      >{clock(new Date(mark.from).toISOString())},
      <span class="font-semibold text-foreground/90">{duration(ms)}</span>{mark.now ? " so far" : ""}</span
    >
  </button>
</LineMark>
