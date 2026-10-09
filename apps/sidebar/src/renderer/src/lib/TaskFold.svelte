<script lang="ts">
  // Task lines with nothing written between them (tasklog.ts): one is shown as it is; several
  // fold into one line saying how many tasks, when, and what got the time. Click it (or zR) to open it.
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import { setOpen } from "./selection.svelte";
  import { taskLabels } from "./tasklabels.svelte";
  import { totals, type TaskGroup } from "./tasklog";
  import { clock, duration } from "./time";
  import TaskMark from "./TaskMark.svelte";

  /** Tasks named on a fold's line. */
  const NAMED = 3;

  const { group, now, open }: { group: TaskGroup; now: number; open: boolean } = $props();
  const first = $derived(group.marks[0]);
  const last = $derived(group.marks.at(-1));
  const top = $derived(totals(group.marks, now));
  const at = (ms: number): string => clock(new Date(ms).toISOString());
  /** A task with no name nor window is called by when it began. */
  function nameOf(task: string): string {
    const label = taskLabels.of[task] ?? "";
    return label !== "" ? label : at(group.marks.find((m) => m.task === task)?.from ?? 0);
  }
  const said = $derived(
    top
      .slice(0, NAMED)
      .map((t) => `${nameOf(t.task)} ${duration(t.ms)}`)
      .join(", ") + (top.length > NAMED ? `, ${String(top.length - NAMED)} more` : ""),
  );
</script>

{#if group.marks.length === 1 && first}
  <TaskMark mark={first} {now} />
{:else if first && last}
  <button
    type="button"
    class="flex w-full cursor-default items-center gap-1 px-1.5 py-px text-left text-[0.625rem] text-muted-foreground/70 hover:text-muted-foreground"
    onclick={() => {
      setOpen(group.key, !open);
    }}
  >
    {#if open}<ChevronDown class="size-3 shrink-0" />{:else}<ChevronRight class="size-3 shrink-0" />{/if}
    <span class="shrink-0 font-medium text-muted-foreground">{top.length} tasks</span>
    <span class="shrink-0 tabular-nums">{at(first.from)}–{last.now ? "now" : at(last.to)},</span>
    <span class="min-w-0 truncate">{said}</span>
  </button>
  {#if open}
    <div class="pl-3">
      {#each group.marks as m (m.key)}
        <TaskMark mark={m} {now} />
      {/each}
    </div>
  {/if}
{/if}
