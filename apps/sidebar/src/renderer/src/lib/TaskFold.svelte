<script lang="ts">
  // Several task lines in Today's log with nothing written between them (tasklog.ts), folded
  // into one: how many tasks, when, and what got the time. Opened like a thread's fold: l, h,
  // za or zR on it, or a click. It's no entry, so keys about entries pass it by.
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import { taskLabels } from "./tasklabels.svelte";
  import { totals, type TaskGroup } from "./tasklog";
  import { clock, duration } from "./time";
  import LineMark from "./LineMark.svelte";

  /** Tasks named on the line. */
  const NAMED = 3;

  const {
    group,
    now,
    open,
    selected,
    focused,
    onselect,
    ontoggle,
  }: {
    group: TaskGroup;
    now: number;
    open: boolean;
    selected: boolean;
    focused: boolean;
    onselect: () => void;
    ontoggle: () => void;
  } = $props();
  const first = $derived(group.marks[0]);
  const last = $derived(group.marks.at(-1));
  const top = $derived(totals(group.marks, now));
  const at = (ms: number): string => clock(new Date(ms).toISOString());
  /** A task with no name nor window is called by when it began. */
  function nameOf(task: string): string {
    const label = taskLabels.of[task] ?? "";
    return label !== "" ? label : at(group.marks.find((m) => m.task === task)?.from ?? 0);
  }
  /** What got the time, the most first: each task, and its time (shown strong, to read at a glance). */
  const named = $derived(
    top.slice(0, NAMED).map((t) => ({ task: t.task, name: nameOf(t.task), took: duration(t.ms) })),
  );
</script>

<LineMark {selected} {focused} entry="tasks" class="my-1">
  <button
    type="button"
    class="flex w-full cursor-default items-center gap-1 py-1 text-left text-[0.625rem] text-muted-foreground/70 hover:text-muted-foreground"
    onclick={() => {
      onselect();
      ontoggle();
    }}
  >
    <span class="flex w-3 shrink-0 justify-center"
      >{#if open}<ChevronDown class="size-3" />{:else}<ChevronRight class="size-3" />{/if}</span
    >
    <span class="shrink-0 font-medium text-muted-foreground">{top.length} tasks</span>
    {#if first && last}
      <span class="shrink-0 tabular-nums">{at(first.from)}–{last.now ? "now" : at(last.to)},</span>
    {/if}
    <span class="min-w-0 truncate"
      >{#each named as t, i (t.task)}{i ? ", " : ""}{t.name}
        <span class="font-semibold tabular-nums text-foreground/90">{t.took}</span>{/each}{top.length > NAMED
        ? `, ${String(top.length - NAMED)} more`
        : ""}</span
    >
  </button>
</LineMark>
