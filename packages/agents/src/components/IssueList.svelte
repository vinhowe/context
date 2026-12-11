<script lang="ts">
  import { Icon, Tooltip, cn, type IconName } from "@context/ui";

  import { nav } from "../keys/nav.svelte";
  import { copy } from "../lib/copy";
  import type { IssueAppId } from "../lib/issueApps";
  import { TAB_LABELS, issueStatusLabel } from "../lib/issues-helpers";
  import { issuesStore, type CopyDecision, type Issue, type IssueTab } from "../lib/issues.svelte";
  import {
    hasNonLiveVerify,
    hasRestartableStaged,
    VERIFY_NOT_DEPLOYED_HEADER_ID,
    VERIFY_STAGED_HEADER_ID,
    type VerifyBucketExpanded,
    type VerifyGroups,
  } from "../lib/verify-groups";
  import { verifyDotTone, verifyStatusTitle } from "../lib/verify-status";
  import Text from "./Text.svelte";

  const {
    tab,
    issueRows,
    copyRows,
    cursor,
    active,
    showBorder = true,
    appFilter = null,
    verifyGroups = null,
    verifyExpanded = { staged: false, notDeployed: false },
    onToggleVerifyBucket,
    onRestartToUpdate,
    onListEl,
    onSelectRow,
    onOpen,
  }: {
    tab: IssueTab;
    issueRows: readonly Issue[];
    copyRows: readonly CopyDecision[];
    cursor: string | null;
    active: boolean;
    showBorder?: boolean | undefined;
    appFilter?: IssueAppId | null | undefined;
    verifyGroups?: VerifyGroups | null | undefined;
    verifyExpanded?: VerifyBucketExpanded | undefined;
    onToggleVerifyBucket?: ((bucket: "staged" | "notDeployed") => void) | undefined;
    onRestartToUpdate?: (() => void) | undefined;
    onListEl: (el: HTMLElement | undefined) => void;
    onSelectRow?: (() => void) | undefined;
    onOpen: (issue: Issue) => void;
  } = $props();

  let listEl: HTMLElement | undefined = $state();
  let restarting = $state(false);
  $effect(() => onListEl(listEl));

  const grouped = $derived(tab === "verify" && verifyGroups !== null && hasNonLiveVerify(verifyGroups));
  const canRestartStaged = $derived(
    Boolean(onRestartToUpdate) &&
      verifyGroups !== null &&
      hasRestartableStaged(verifyGroups.staged, issuesStore.verifyStatuses, appFilter),
  );

  function triggerRestart(event: MouseEvent): void {
    event.stopPropagation();
    if (!onRestartToUpdate || restarting) return;
    restarting = true;
    onRestartToUpdate();
  }

  const cursorTone = (id: string, extra = ""): string =>
    id === cursor
      ? active
        ? cn("border-l-primary bg-accent/80", extra)
        : "border-l-muted-foreground/40 bg-accent/40"
      : "";
</script>

{#snippet issueRow(item: Issue, muted = false, showVerifyDot = true)}
  {@const warned = issuesStore.upstreamFor(item.id).length > 0}
  {@const verifyStatus = showVerifyDot && item.status === "verify" ? issuesStore.verifyStatusFor(item.id) : null}
  {@const hasMeta = Boolean(item.claimedBy) || item.attachments.length > 0 || (item.threads?.length ?? 0) > 0}
  <button
    type="button"
    data-nav-id={item.id}
    data-cursor={item.id === cursor || undefined}
    tabindex={-1}
    onclick={() => {
      nav.point("issues", item.id);
      onSelectRow?.();
    }}
    ondblclick={() => onOpen(item)}
    class={cn(
      "flex w-full min-w-0 flex-col items-stretch gap-0.5 border-b border-l-2 border-l-transparent py-2 pr-(--issues-px) pl-[calc(var(--issues-px)-2px)] text-left text-xs hover:bg-accent/50",
      muted && "opacity-75 hover:opacity-100",
      item.id === cursor &&
        (active
          ? "border-l-primary bg-accent/80 opacity-100"
          : "border-l-muted-foreground/40 bg-accent/40 opacity-100"),
    )}
  >
    <div class="flex w-full min-w-0 items-center gap-1.5">
      <span class="shrink-0 font-mono text-2xs text-muted-foreground">{item.id}</span>
      {#if item.app}<span class="truncate text-2xs text-muted-foreground">{item.app}</span>{/if}
      {#if warned}
        <span class="shrink-0 text-3xs font-medium text-warning uppercase">
          <Text text={copy("agents.issues.badge_warn")} />
        </span>
      {/if}
      {#if verifyStatus && verifyStatus.state !== "unknown"}
        <Tooltip label={verifyStatusTitle(verifyStatus)} side="top" class="ml-auto">
          <span class={cn("size-1.5 shrink-0 rounded-full", verifyDotTone(verifyStatus.state))}></span>
        </Tooltip>
        <span class="shrink-0 text-3xs text-muted-foreground uppercase">{issueStatusLabel(item.status)}</span>
      {:else}
        <span class="ml-auto shrink-0 text-3xs text-muted-foreground uppercase">{issueStatusLabel(item.status)}</span>
      {/if}
    </div>
    <span class="w-full truncate font-medium text-foreground">{item.title}</span>
    {#if hasMeta}
      <div class="flex w-full min-w-0 items-center gap-2 text-2xs text-muted-foreground">
        {#if item.claimedBy}<span class="truncate">{item.claimedBy.actor}</span>{/if}
        {#if item.attachments.length > 0}
          <span><Text text={copy("agents.issues.meta_img", { count: item.attachments.length })} /></span>
        {/if}
        {#if (item.threads?.length ?? 0) > 0}
          <span><Text text={copy("agents.issues.meta_thread")} /></span>
        {/if}
      </div>
    {/if}
  </button>
{/snippet}

{#snippet verifyRows(items: readonly Issue[], muted = false)}
  {#each items as item (item.id)}
    {@render issueRow(item, muted, false)}
  {/each}
{/snippet}

{#snippet sectionBanner(icon: IconName, label: string, count: number, cls: string)}
  <div class={cn("flex items-center gap-1.5 border-b bg-muted/25 px-(--issues-px) py-1.5 text-2xs font-medium", cls)}>
    <Icon name={icon} class="size-3 shrink-0" />
    <span>{label}</span>
    <span class="ml-auto font-mono text-muted-foreground tabular-nums">{count}</span>
  </div>
{/snippet}

{#snippet chevronLabel(expanded: boolean, icon: IconName, label: string, count: number)}
  <Icon name="chevron-right" class={cn("size-3 shrink-0 transition-transform", expanded && "rotate-90")} />
  <Icon name={icon} class="size-3 shrink-0" />
  <span class="truncate">{label}</span>
  <span class="ml-auto font-mono tabular-nums">{count}</span>
{/snippet}

<div class={cn("min-h-0 min-w-0 overflow-y-auto", showBorder && "border-r")} bind:this={listEl}>
  {#if tab === "copy"}
    {#each copyRows as item (item.copyId)}
      {@const key = `copy:${item.copyId}`}
      <button
        type="button"
        data-nav-id={key}
        data-cursor={key === cursor || undefined}
        tabindex={-1}
        onclick={() => {
          nav.point("issues", key);
          onSelectRow?.();
        }}
        class={cn(
          "flex w-full min-w-0 flex-col items-stretch gap-0.5 border-b border-l-2 border-l-transparent py-2 pr-(--issues-px) pl-[calc(var(--issues-px)-2px)] text-left text-xs hover:bg-accent/50",
          cursorTone(key),
        )}
      >
        <div class="flex w-full min-w-0 items-center gap-1.5">
          <span class="truncate font-mono text-2xs text-muted-foreground">{item.copyId}</span>
          <span
            class={cn(
              "ml-auto shrink-0 text-3xs uppercase",
              item.status === "approved" ? "text-success" : "text-warning",
            )}
          >
            {item.status}
          </span>
        </div>
        <span class="w-full truncate text-foreground">{item.template ?? "(variants)"}</span>
      </button>
    {:else}
      <p class="px-(--issues-px) py-4 text-xs text-muted-foreground">
        <Text text={copy("agents.issues.no_copy_decisions")} />
      </p>
    {/each}
  {:else if grouped && verifyGroups}
    <div data-verify-section="live">
      {#if verifyGroups.live.length > 0}
        {@render sectionBanner("check-circle", "Live in this build", verifyGroups.live.length, "text-success")}
        {@render verifyRows(verifyGroups.live)}
      {:else if verifyGroups.pending.length === 0}
        <p class="border-b px-(--issues-px) py-3 text-xs text-muted-foreground">
          <Text text={copy("agents.issues.nothing_live_verify")} />
        </p>
      {/if}
    </div>

    {#if verifyGroups.pending.length > 0}
      <div data-verify-section="pending">{@render verifyRows(verifyGroups.pending)}</div>
    {/if}

    {#if verifyGroups.unchecked.length > 0}
      <div data-verify-section="unchecked">
        {@render sectionBanner("circle-dashed", "Unchecked", verifyGroups.unchecked.length, "text-muted-foreground")}
        {@render verifyRows(verifyGroups.unchecked)}
      </div>
    {/if}

    {#if verifyGroups.staged.length > 0}
      <div data-verify-section="staged">
        <div
          data-nav-id={VERIFY_STAGED_HEADER_ID}
          data-cursor={VERIFY_STAGED_HEADER_ID === cursor || undefined}
          class={cn(
            "flex items-center gap-1 border-b border-l-2 border-l-transparent bg-warning/10 pr-(--issues-px)",
            cursorTone(VERIFY_STAGED_HEADER_ID),
          )}
        >
          <button
            type="button"
            tabindex={-1}
            aria-expanded={verifyExpanded.staged}
            onclick={() => {
              nav.point("issues", VERIFY_STAGED_HEADER_ID);
              onToggleVerifyBucket?.("staged");
            }}
            class={cn(
              "flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-[calc(var(--issues-px)-2px)] text-left text-2xs font-medium text-warning hover:bg-warning/10",
              canRestartStaged ? "pr-1.5" : "pr-0",
            )}
          >
            {@render chevronLabel(verifyExpanded.staged, "refresh", "Restart to test", verifyGroups.staged.length)}
          </button>
          {#if canRestartStaged}
            <Tooltip label="Restart to apply staged update" shortcut="R" side="top" align="end">
              <button
                type="button"
                tabindex={-1}
                disabled={restarting}
                onclick={triggerRestart}
                class="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-warning/40 bg-warning/20 px-1.5 py-0.5 text-2xs font-medium text-warning transition hover:bg-warning/30 disabled:opacity-60"
              >
                <Icon
                  name="refresh"
                  class={cn("size-2.5 shrink-0", restarting && "animate-spin motion-reduce:animate-none")}
                />
                <span>{restarting ? "Restarting" : "Restart"}</span>
              </button>
            </Tooltip>
          {/if}
        </div>
        {#if verifyExpanded.staged}{@render verifyRows(verifyGroups.staged, true)}{/if}
      </div>
    {/if}

    {#if verifyGroups.notDeployed.length > 0}
      <div data-verify-section="not-deployed">
        <button
          type="button"
          tabindex={-1}
          data-nav-id={VERIFY_NOT_DEPLOYED_HEADER_ID}
          data-cursor={VERIFY_NOT_DEPLOYED_HEADER_ID === cursor || undefined}
          aria-expanded={verifyExpanded.notDeployed}
          onclick={() => {
            nav.point("issues", VERIFY_NOT_DEPLOYED_HEADER_ID);
            onToggleVerifyBucket?.("notDeployed");
          }}
          class={cn(
            "flex w-full items-center gap-1.5 border-b border-l-2 border-l-transparent bg-muted/35 py-1.5 pr-(--issues-px) pl-[calc(var(--issues-px)-2px)] text-left text-2xs font-medium text-muted-foreground hover:bg-muted/60",
            cursorTone(VERIFY_NOT_DEPLOYED_HEADER_ID, "text-foreground"),
          )}
        >
          {@render chevronLabel(
            verifyExpanded.notDeployed,
            "clock",
            "Not deployed yet",
            verifyGroups.notDeployed.length,
          )}
        </button>
        {#if verifyExpanded.notDeployed}{@render verifyRows(verifyGroups.notDeployed, true)}{/if}
      </div>
    {/if}
  {:else}
    {#each issueRows as item (item.id)}
      {@render issueRow(item)}
    {:else}
      <p class="px-(--issues-px) py-4 text-xs text-muted-foreground">
        <Text text={copy("agents.issues.empty_tab", { tab: TAB_LABELS[tab].toLowerCase() })} />
      </p>
    {/each}
  {/if}
</div>
