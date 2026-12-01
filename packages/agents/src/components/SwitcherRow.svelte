<script lang="ts">
  import Ban from "@lucide/svelte/icons/ban";
  import Check from "@lucide/svelte/icons/check";
  import CircleCheck from "@lucide/svelte/icons/circle-check";
  import CircleDot from "@lucide/svelte/icons/circle-dot";
  import CirclePlay from "@lucide/svelte/icons/circle-play";
  import Clock from "@lucide/svelte/icons/clock";
  import FileSearch from "@lucide/svelte/icons/file-search";
  import Layers from "@lucide/svelte/icons/layers";
  import ListChecks from "@lucide/svelte/icons/list-checks";
  import ListTree from "@lucide/svelte/icons/list-tree";
  import MessageSquare from "@lucide/svelte/icons/message-square";
  import Minus from "@lucide/svelte/icons/minus";
  import PenTool from "@lucide/svelte/icons/pen-tool";
  import Plus from "@lucide/svelte/icons/plus";
  import Sparkles from "@lucide/svelte/icons/sparkles";

  import { Kbd } from "../lib/components/ui/kbd";
  import { copy } from "../lib/copy";
  import { issueStatusLabel } from "../lib/issues-helpers";
  import { highlightRuns, issueStatusTone, type QuickItem } from "../lib/switcher";
  import { cn } from "../lib/utils";
  import StatusDot from "./StatusDot.svelte";
  import Text from "./Text.svelte";

  const {
    target,
    positions = [],
    isCurrent = false,
  }: {
    target: QuickItem;
    positions?: readonly number[];
    isCurrent?: boolean;
  } = $props();

  const runs = $derived(highlightRuns(target.title, positions));
</script>

{#if target.kind === "command"}
  {@const check = target.check ?? null}
  <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
    {#if check?.kind === "checkbox"}
      <span
        aria-hidden="true"
        class={cn(
          "flex size-3.5 items-center justify-center rounded-sm border",
          check.checked || check.mixed
            ? "border-foreground bg-foreground text-background"
            : "border-foreground/30 bg-transparent",
        )}
      >
        {#if check.mixed}
          <Minus class="size-2.5" strokeWidth={2.75} />
        {:else if check.checked}
          <Check class="size-2.5" strokeWidth={2.75} />
        {/if}
      </span>
    {:else if check?.kind === "radio" && check.checked}
      <Check class="size-3.5 text-foreground" strokeWidth={2.25} />
    {:else}
      <Sparkles class="size-3.5" />
    {/if}
  </span>
  <span class="min-w-0 flex-1 truncate font-medium text-foreground">
    {#each runs as run, runIdx (runIdx)}
      <span class={cn(run.hit && "font-semibold text-foreground underline underline-offset-2")}>{run.text}</span>
    {/each}
    {#if target.enabled === false && target.disabledReason}
      <span class="ml-1.5 text-2xs font-normal text-muted-foreground">{target.disabledReason}</span>
    {/if}
  </span>
  {#if target.category}
    <span class="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">{target.category}</span>
  {/if}
  {#if target.shortcut}
    <Kbd>{target.shortcut}</Kbd>
  {/if}
{:else if target.kind === "surface_item"}
  <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
    {#if target.icon === "match"}
      <FileSearch class="size-3.5" />
    {:else}
      <Layers class="size-3.5" />
    {/if}
  </span>
  <span class="flex min-w-0 flex-1 flex-col truncate">
    <span class="truncate font-medium text-foreground">
      {#each runs as run, runIdx (runIdx)}
        <span class={cn(run.hit && "font-semibold text-foreground underline underline-offset-2")}>{run.text}</span>
      {/each}
    </span>
    {#if target.subtitle}
      <span class="truncate text-2xs text-muted-foreground">{target.subtitle}</span>
    {/if}
  </span>
  {#if target.isCurrent}
    <span class="shrink-0 text-3xs font-medium text-primary">
      <Text text={copy("agents.switcher.current")} />
    </span>
  {/if}
  {#if target.badge}
    <span class="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">{target.badge}</span>
  {/if}
{:else if target.kind === "action"}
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
