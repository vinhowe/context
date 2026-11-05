<script lang="ts">
  // Under a row about the day, inside it (j/k move by rows, not lines): what it runs into, in amber
  // (in time), what done means that day (the aim), and the latest thing written in it that day,
  // with how many more there were. A challenge: what you predicted (a bell once it's asking), how
  // its answers went against it, today's answer, and on the selected row the ones before (X
  // answers: AnswerLine).
  import type { RowPlan } from "./plantext";
  import Bell from "@lucide/svelte/icons/bell";
  import MessageCircle from "@lucide/svelte/icons/message-circle";
  import PenLine from "@lucide/svelte/icons/pen-line";
  import Sparkle from "@lucide/svelte/icons/sparkle";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import Target from "@lucide/svelte/icons/target";
  import type { Id } from "$shared/model";
  import { tally, type Report } from "$shared/report";
  import { dayName } from "$shared/when";
  import AnswerLine from "./AnswerLine.svelte";
  import { ui } from "./ui.svelte";
  import { view } from "./view.svelte";

  const { plan, entry, selected = false }: { plan: RowPlan; entry: Id; selected?: boolean } = $props();

  /** The most of the earlier answers shown, on the selected row. */
  const EARLIER = 3;

  const c = $derived(plan.challenge);
  const today = $derived(c?.answers.find((a) => a.day === view.date));
  const earlier = $derived(selected ? (c?.answers.filter((a) => a !== today).slice(0, EARLIER) ?? []) : []);
  const counts = $derived.by(() => {
    const t = tally(c?.answers ?? []);
    return (["yes", "partly", "no"] as const)
      .filter((k) => t[k])
      .map((k) => `${k} ${String(t[k])}`)
      .join(", ");
  });
  /** An answer, as it reads: its words, and how it matched. */
  const said = (a: Report): string => (a.matched ? `${a.words} (${a.matched})` : a.words);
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
{#if c?.predicted}
  <div
    class="flex min-w-0 items-center gap-1 text-[0.625rem] {c.asking
      ? 'text-amber-600 dark:text-amber-400'
      : 'text-muted-foreground/70'}"
    title="You predicted"
  >
    {#if c.asking}<Bell class="size-3 shrink-0" />{:else}<Sparkle class="size-3 shrink-0" />{/if}<span class="truncate"
      >{c.predicted}</span
    >
    {#if counts}<span class="shrink-0 text-muted-foreground/60">{counts}</span>{/if}
  </div>
{/if}
{#if today}
  <div class="flex min-w-0 items-center gap-1 text-[0.625rem] text-foreground/80" title="Today's answer">
    <MessageCircle class="size-3 shrink-0" /><span class="truncate">{said(today)}</span>
  </div>
{/if}
{#each earlier as a (a.day)}
  <div class="flex min-w-0 items-center gap-1 text-[0.625rem] text-muted-foreground/70">
    <span class="w-14 shrink-0">{dayName(a.day, view.today)}</span><span class="truncate">{said(a)}</span>
    {#if a.predicted && a.predicted !== c?.predicted}<span class="shrink-0 text-muted-foreground/50"
        >to “{a.predicted}”</span
      >{/if}
  </div>
{/each}
<!-- (A challenge from yesterday, offered today, is answered for yesterday: yesterday.ts.) -->
{#if ui.answering === entry}<AnswerLine
    {entry}
    day={view.day.yesterday.find((c) => c.entry === entry)?.day ?? view.date}
  />{/if}
