<script lang="ts">
  import { Icon, Kbd, cn } from "@context/ui";
  import { copy } from "../lib/copy";
  import { issueStatusLabel } from "../lib/issues-helpers";
  import { highlightRuns, issueStatusTone, type QuickItem } from "../lib/switcher";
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
          <Icon name="minus" class="size-2.5" strokeWidth={2.75} />
        {:else if check.checked}
          <Icon name="check" class="size-2.5" strokeWidth={2.75} />
        {/if}
      </span>
    {:else if check?.kind === "radio" && check.checked}
      <Icon name="check" class="size-3.5 text-foreground" strokeWidth={2.25} />
    {:else}
      <Icon name="terminal" class="size-3.5" />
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
      <Icon name="file-search" class="size-3.5" />
    {:else}
      <Icon name="layers" class="size-3.5" />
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
      <Icon name="plus" class="size-3.5" />
    {:else if target.actionId === "goVerify"}
      <Icon name="check-circle" class="size-3.5" />
    {:else if target.actionId === "goOutliner"}
      <Icon name="list-tree" class="size-3.5" />
    {:else if target.actionId === "goCanvas"}
      <Icon name="pen" class="size-3.5" />
    {:else}
      <Icon name="list-checks" class="size-3.5" />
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
      <Icon name="check-circle" class="size-3.5 text-warning" />
    {:else if target.status === "in_progress"}
      <Icon name="circle-play" class="size-3.5 text-info" />
    {:else if target.status === "later"}
      <Icon name="clock" class="size-3.5" />
    {:else if target.status === "closed"}
      <Icon name="check" class="size-3.5 text-success" />
    {:else if target.status === "dismissed"}
      <Icon name="ban" class="size-3.5" />
    {:else}
      <Icon name="circle-dot" class="size-3.5" />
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
    <Icon name="message-square" class="size-3.5" />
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
