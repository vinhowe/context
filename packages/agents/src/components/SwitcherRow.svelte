<script lang="ts">
  import type { IssueStatus } from "@context/issues/core";
  import { Icon, Kbd, cn, type IconName } from "@context/ui";
  import { copy } from "../lib/copy";
  import { issueStatusLabel } from "../lib/issues-helpers";
  import type { SerializedQuickItem } from "../lib/quickSwitcherOverlay";
  import { highlightRuns, issueStatusTone, type QuickActionId, type QuickItem } from "../lib/switcher";
  import StatusDot from "./StatusDot.svelte";
  import Text from "./Text.svelte";

  const {
    target,
    positions = [],
    isCurrent = false,
  }: {
    target: QuickItem | SerializedQuickItem;
    positions?: readonly number[];
    isCurrent?: boolean;
  } = $props();

  const ACTION_ICON: Record<QuickActionId, IconName> = {
    newThread: "plus",
    goVerify: "check-circle",
    goOutliner: "list-tree",
    goCanvas: "pen",
    goIssues: "list-checks",
    goProviders: "settings",
  };

  const ISSUE_ICON: Record<IssueStatus, { readonly name: IconName; readonly cls?: string }> = {
    verify: { name: "check-circle", cls: "text-warning" },
    in_progress: { name: "circle-play", cls: "text-info" },
    later: { name: "clock" },
    closed: { name: "check", cls: "text-success" },
    dismissed: { name: "ban" },
    open: { name: "circle-dot" },
  };

  const runs = $derived(highlightRuns(target.title, positions));
</script>

{#snippet titleRuns()}
  {#each runs as run, runIdx (runIdx)}
    <span class={cn(run.hit && "font-semibold text-foreground underline underline-offset-2")}>{run.text}</span>
  {/each}
{/snippet}

{#snippet currentTag(cls = "text-3xs")}
  <span class={cn("shrink-0 font-medium text-primary", cls)}>
    <Text text={copy("agents.switcher.current")} />
  </span>
{/snippet}

{#if target.kind === "command"}
  {@const check = target.check ?? null}
  <span aria-hidden="true" class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
    {#if check?.kind === "checkbox"}
      <span
        class={cn(
          "flex size-3.5 items-center justify-center rounded-sm border",
          check.checked || check.mixed
            ? "border-foreground bg-foreground text-background"
            : "border-foreground/30 bg-transparent",
        )}
      >
        {#if Boolean(check.mixed) || check.checked}
          <Icon name={check.mixed ? "minus" : "check"} class="size-2.5" strokeWidth={2.75} />
        {/if}
      </span>
    {:else if check?.kind === "radio" && check.checked}
      <Icon name="check" class="size-3.5 text-foreground" strokeWidth={2.25} />
    {/if}
  </span>
  <span class="flex min-w-0 flex-1 flex-col truncate">
    <span class="truncate font-medium text-foreground">
      {@render titleRuns()}
      {#if target.enabled === false && target.disabledReason}
        <span class="ml-1.5 text-2xs font-normal text-muted-foreground">{target.disabledReason}</span>
      {/if}
    </span>
    {#if target.subtitle}
      <span class="truncate text-2xs text-muted-foreground">{target.subtitle}</span>
    {/if}
  </span>
  {#if target.category}
    <span class="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">{target.category}</span>
  {/if}
  {#if target.shortcut}<Kbd>{target.shortcut}</Kbd>{/if}
{:else if target.kind === "surface_item"}
  <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
    {#if target.icon === "task"}
      <span class={cn("size-2 rounded-full", target.dotClass ?? "bg-muted-foreground")}></span>
    {:else if target.icon === "globe"}
      <Icon name="globe" class="size-3.5" />
    {:else if target.icon === "thread"}
      <Icon name="list-tree" class="size-3.5" />
    {:else if target.icon === "plus"}
      <Icon name="plus" class="size-3.5" />
    {:else if target.icon === "search"}
      <Icon name="search" class="size-3.5" />
    {:else if target.icon === "terminal"}
      <Icon name="terminal" class="size-3.5" />
    {:else}
      <Icon name={target.icon === "match" ? "file-search" : "layers"} class="size-3.5" />
    {/if}
  </span>
  <span class="flex min-w-0 flex-1 flex-col truncate">
    <span class="truncate font-medium text-foreground">{@render titleRuns()}</span>
    {#if target.subtitle}
      <span class="truncate text-2xs text-muted-foreground">{target.subtitle}</span>
    {/if}
  </span>
  {#if target.isCurrent}{@render currentTag("text-3xs")}{/if}
  {#if target.badge}
    <span class="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">{target.badge}</span>
  {/if}
  {#if target.shortcut}<Kbd>{target.shortcut}</Kbd>{/if}
{:else if target.kind === "action"}
  <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
    <Icon name={ACTION_ICON[target.actionId]} class="size-3.5" />
  </span>
  <span class="min-w-0 flex-1 truncate font-medium text-foreground">{@render titleRuns()}</span>
  <Kbd>{target.shortcut}</Kbd>
{:else if target.kind === "issue"}
  {@const icon = ISSUE_ICON[target.status]}
  <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
    <Icon name={icon.name} class={cn("size-3.5", icon.cls)} />
  </span>
  <span class="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-2xs font-medium text-muted-foreground tabular-nums">
    {target.issueId}
  </span>
  <span class="min-w-0 flex-1 truncate font-medium text-foreground">{@render titleRuns()}</span>
  {#if isCurrent}{@render currentTag()}{/if}
  {#if target.app}
    <span class="shrink-0 rounded-sm bg-muted/70 px-1.5 py-0.5 text-3xs text-muted-foreground">
      {target.app}
    </span>
  {/if}
  <span class={cn("shrink-0 rounded-sm px-1.5 py-0.5 text-3xs font-medium uppercase", issueStatusTone(target.status))}>
    {issueStatusLabel(target.status)}
  </span>
{:else}
  {@const showStatus =
    target.status !== "idle" &&
    target.status !== "completed" &&
    target.status !== "interrupted" &&
    target.status !== "cancelled" &&
    target.status !== "rolled_back"}
  <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
    {#if showStatus}
      <StatusDot status={target.status} />
    {:else}
      <Icon name="message-square" class="size-3.5" />
    {/if}
  </span>
  <span class="min-w-0 flex-1 truncate font-medium text-foreground">{@render titleRuns()}</span>
  {#if isCurrent}{@render currentTag()}{/if}
  <span class="max-w-36 shrink-0 truncate rounded-sm bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
    {target.projectTitle}
  </span>
  {#if target.machineLabel}
    <span
      class="max-w-28 shrink-0 truncate rounded-sm border border-border px-1.5 py-0.5 text-3xs text-muted-foreground"
    >
      {target.machineLabel}
    </span>
  {/if}
{/if}
