<script lang="ts">
  import Ban from "@lucide/svelte/icons/ban";
  import Check from "@lucide/svelte/icons/check";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import CircleDot from "@lucide/svelte/icons/circle-dot";
  import CirclePlay from "@lucide/svelte/icons/circle-play";
  import Clock from "@lucide/svelte/icons/clock";
  import ListChecks from "@lucide/svelte/icons/list-checks";
  import ListTree from "@lucide/svelte/icons/list-tree";
  import MessageSquare from "@lucide/svelte/icons/message-square";
  import PenTool from "@lucide/svelte/icons/pen-tool";
  import Plus from "@lucide/svelte/icons/plus";

  import { Kbd } from "../lib/components/ui/kbd";
  import { copy } from "../lib/copy";
  import { issueStatusLabel } from "../lib/issues-helpers";
  import { highlightRuns, issueStatusTone, type QuickAction, type SwitchTarget } from "../lib/switcher";
  import { cn } from "../lib/utils";
  import StatusDot from "./StatusDot.svelte";
  import Text from "./Text.svelte";

  const {
    target,
    positions = [],
    isCurrent = false,
  }: {
    target: SwitchTarget | QuickAction;
    positions?: readonly number[];
    isCurrent?: boolean;
  } = $props();

  const runs = $derived(highlightRuns(target.title, positions));
</script>

{#if target.kind === "action"}
  <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
    {#if target.actionId === "newThread"}
      <Plus class="size-3.5" />
    {:else if target.actionId === "goVerify"}
      <CircleCheck class="size-3.5" />
    {:else if target.actionId === "goOutliner"}
      <ListTree class="size-3.5" />
    {:else if target.actionId === "goCanvas"}
      <PenTool class="size-3.5" />
    {:else}
      <ListChecks class="size-3.5" />
    {/if}
  </span>
  <span class="min-w-0 flex-1 truncate font-medium text-foreground">
    {#each runs as run, runIdx (runIdx)}
      <span class={cn(run.hit && "font-semibold text-foreground underline underline-offset-2")}>{run.text}</span>
    {/each}
  </span>
  <Kbd>{target.shortcut}</Kbd>
{:else if target.kind === "issue"}
  <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
    {#if target.status === "verify"}
      <CircleCheck class="size-3.5 text-amber-600 dark:text-amber-400" />
    {:else if target.status === "in_progress"}
      <CirclePlay class="size-3.5 text-sky-600 dark:text-sky-400" />
    {:else if target.status === "later"}
      <Clock class="size-3.5" />
    {:else if target.status === "closed"}
      <Check class="size-3.5 text-emerald-600 dark:text-emerald-400" />
    {:else if target.status === "dismissed"}
      <Ban class="size-3.5" />
    {:else}
      <CircleDot class="size-3.5" />
    {/if}
  </span>
  <span
    class="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted-foreground tabular-nums"
  >
    {target.issueId}
  </span>
  <span class="min-w-0 flex-1 truncate font-medium text-foreground">
    {#each runs as run, runIdx (runIdx)}
      <span class={cn(run.hit && "font-semibold text-foreground underline underline-offset-2")}>{run.text}</span>
    {/each}
  </span>
  {#if isCurrent}
    <span class="shrink-0 text-[0.625rem] font-medium text-primary">
      <Text text={copy("agents.switcher.current")} />
    </span>
  {/if}
  {#if target.app}
    <span class="shrink-0 rounded-sm bg-muted/70 px-1.5 py-0.5 text-[0.625rem] text-muted-foreground">
      {target.app}
    </span>
  {/if}
  <span
    class={cn(
      "shrink-0 rounded-sm px-1.5 py-0.5 text-[0.625rem] font-medium uppercase",
      issueStatusTone(target.status),
    )}
  >
    {issueStatusLabel(target.status)}
  </span>
{:else}
  <span class="relative flex size-4 shrink-0 items-center justify-center text-muted-foreground">
    <MessageSquare class="size-3.5" />
    <StatusDot status={target.status} class="absolute -right-0.5 -bottom-0.5 ring-1 ring-popover" />
  </span>
  <span class="min-w-0 flex-1 truncate font-medium text-foreground">
    {#each runs as run, runIdx (runIdx)}
      <span class={cn(run.hit && "font-semibold text-foreground underline underline-offset-2")}>{run.text}</span>
    {/each}
  </span>
  {#if isCurrent}
    <span class="shrink-0 text-[0.625rem] font-medium text-primary">
      <Text text={copy("agents.switcher.current")} />
    </span>
  {/if}
  <span class="max-w-36 shrink-0 truncate rounded-sm bg-muted px-1.5 py-0.5 text-[0.625rem] text-muted-foreground">
    {target.projectTitle}
  </span>
  {#if target.machineLabel}
    <span
      class="max-w-28 shrink-0 truncate rounded-sm border border-border px-1.5 py-0.5 text-[0.625rem] text-muted-foreground"
    >
      {target.machineLabel}
    </span>
  {/if}
{/if}
