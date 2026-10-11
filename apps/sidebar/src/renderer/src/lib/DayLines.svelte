<script lang="ts">
  // Under a row about the day, inside it (j/k move by rows, not lines): what it runs into, in amber
  // (in time), what done means that day (the aim), and the latest thing written in it that day,
  // with how many more there were.
  import type { RowPlan } from "./plantext";
  import PenLine from "@lucide/svelte/icons/pen-line";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import Target from "@lucide/svelte/icons/target";

  const { plan }: { plan: RowPlan } = $props();
</script>

{#each plan.clashes ?? [] as clash (clash)}
  <div class="flex min-w-0 items-center gap-1 text-[0.625rem] text-amber-600 dark:text-amber-400">
    <TriangleAlert class="size-3 shrink-0" /><span class="truncate">{clash}</span>
  </div>
{/each}
{#if plan.aim}
  <div class="flex min-w-0 items-center gap-1 text-[0.625rem] text-muted-foreground/70" title="Aim">
    <Target class="size-3 shrink-0" /><span class="truncate">{plan.aim}</span>
  </div>
{/if}
{#if plan.wrote}
  <div class="flex min-w-0 items-center gap-1 text-[0.625rem] text-muted-foreground/70" title="Written that day">
    <PenLine class="size-3 shrink-0" /><span class="truncate">{plan.wrote.title}</span>
    {#if plan.wrote.more}<span class="shrink-0 text-muted-foreground/50">+{plan.wrote.more}</span>{/if}
  </div>
{/if}
