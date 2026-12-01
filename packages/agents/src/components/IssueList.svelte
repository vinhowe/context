<script lang="ts">
  import CheckCircle2 from "@lucide/svelte/icons/check-circle-2";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import CircleDashed from "@lucide/svelte/icons/circle-dashed";
  import Clock from "@lucide/svelte/icons/clock";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";

  import { nav } from "../keys/nav.svelte";
  import type { IssueAppId } from "../lib/issueApps";
  import { TAB_LABELS } from "../lib/issues-helpers";
  import { issuesStore, type CopyDecision, type Issue, type IssueTab } from "../lib/issues.svelte";
  import { cn } from "@context/ui";
  import {
    hasNonLiveVerify,
    hasRestartableStaged,
    VERIFY_NOT_DEPLOYED_HEADER_ID,
    VERIFY_STAGED_HEADER_ID,
    type VerifyBucketExpanded,
    type VerifyGroups,
  } from "../lib/verify-groups";
  import IssueListRow from "./IssueListRow.svelte";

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
</script>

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
          key === cursor && (active ? "border-l-primary bg-accent/80" : "border-l-muted-foreground/40 bg-accent/40"),
        )}
      >
        <div class="flex w-full min-w-0 items-center gap-1.5">
          <span class="truncate font-mono text-[0.6875rem] text-muted-foreground">{item.copyId}</span>
          <span
            class={cn(
              "ml-auto shrink-0 text-[0.625rem] uppercase",
              item.status === "approved"
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-amber-600 dark:text-amber-400",
            )}
          >
            {item.status}
          </span>
        </div>
        <span class="w-full truncate text-foreground">{item.template ?? "(variants)"}</span>
      </button>
    {:else}
      <p class="px-(--issues-px) py-4 text-xs text-muted-foreground">No copy decisions yet.</p>
    {/each}
  {:else if grouped && verifyGroups}
    <div data-verify-section="live">
      {#if verifyGroups.live.length > 0}
        <div
          class="flex items-center gap-1.5 border-b bg-muted/25 px-(--issues-px) py-1.5 text-[0.6875rem] font-medium text-emerald-700 dark:text-emerald-400"
        >
          <CheckCircle2 class="size-3 shrink-0" />
          <span>Live in this build</span>
          <span class="ml-auto font-mono text-muted-foreground tabular-nums">{verifyGroups.live.length}</span>
        </div>
        {#each verifyGroups.live as item (item.id)}
          <IssueListRow {item} {cursor} {active} showVerifyDot={false} onSelect={onSelectRow} {onOpen} />
        {/each}
      {:else if verifyGroups.pending.length === 0}
        <p class="border-b px-(--issues-px) py-3 text-xs text-muted-foreground">
          Nothing live to verify in this build.
        </p>
      {/if}
    </div>

    {#if verifyGroups.pending.length > 0}
      <div data-verify-section="pending">
        {#each verifyGroups.pending as item (item.id)}
          <IssueListRow {item} {cursor} {active} showVerifyDot={false} onSelect={onSelectRow} {onOpen} />
        {/each}
      </div>
    {/if}

    {#if verifyGroups.unchecked.length > 0}
      <div data-verify-section="unchecked">
        <div
          class="flex items-center gap-1.5 border-b bg-muted/25 px-(--issues-px) py-1.5 text-[0.6875rem] font-medium text-muted-foreground"
        >
          <CircleDashed class="size-3 shrink-0" />
          <span>Unchecked</span>
          <span class="ml-auto font-mono tabular-nums">{verifyGroups.unchecked.length}</span>
        </div>
        {#each verifyGroups.unchecked as item (item.id)}
          <IssueListRow {item} {cursor} {active} showVerifyDot={false} onSelect={onSelectRow} {onOpen} />
        {/each}
      </div>
    {/if}

    {#if verifyGroups.staged.length > 0}
      <div data-verify-section="staged">
        <div
          data-nav-id={VERIFY_STAGED_HEADER_ID}
          data-cursor={VERIFY_STAGED_HEADER_ID === cursor || undefined}
          class={cn(
            "flex items-center gap-1 border-b border-l-2 border-l-transparent bg-amber-500/10 pr-(--issues-px)",
            VERIFY_STAGED_HEADER_ID === cursor &&
              (active ? "border-l-primary bg-accent/80" : "border-l-muted-foreground/40 bg-accent/40"),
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
              "flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-[calc(var(--issues-px)-2px)] text-left text-[0.6875rem] font-medium text-amber-700 hover:bg-amber-500/10 dark:text-amber-300",
              canRestartStaged ? "pr-1.5" : "pr-0",
            )}
          >
            <ChevronRight class={cn("size-3 shrink-0 transition-transform", verifyExpanded.staged && "rotate-90")} />
            <RefreshCw class="size-3 shrink-0" />
            <span class="truncate">Restart to test</span>
            <span class="ml-auto font-mono tabular-nums">{verifyGroups.staged.length}</span>
          </button>
          {#if canRestartStaged}
            <button
              type="button"
              tabindex={-1}
              disabled={restarting}
              title="Restart to apply staged update (R)"
              onclick={triggerRestart}
              class="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm border border-amber-500/40 bg-amber-500/20 px-1.5 py-0.5 text-[0.6875rem] font-medium text-amber-800 transition hover:bg-amber-500/30 disabled:opacity-60 dark:text-amber-200"
            >
              <RefreshCw class={cn("size-2.5 shrink-0", restarting && "animate-spin motion-reduce:animate-none")} />
              <span>{restarting ? "Restarting" : "Restart"}</span>
            </button>
          {/if}
        </div>
        {#if verifyExpanded.staged}
          {#each verifyGroups.staged as item (item.id)}
            <IssueListRow {item} {cursor} {active} muted showVerifyDot={false} onSelect={onSelectRow} {onOpen} />
          {/each}
        {/if}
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
            "flex w-full items-center gap-1.5 border-b border-l-2 border-l-transparent bg-muted/35 py-1.5 pr-(--issues-px) pl-[calc(var(--issues-px)-2px)] text-left text-[0.6875rem] font-medium text-muted-foreground hover:bg-muted/60",
            VERIFY_NOT_DEPLOYED_HEADER_ID === cursor &&
              (active ? "border-l-primary bg-accent/80 text-foreground" : "border-l-muted-foreground/40 bg-accent/40"),
          )}
        >
          <ChevronRight class={cn("size-3 shrink-0 transition-transform", verifyExpanded.notDeployed && "rotate-90")} />
          <Clock class="size-3 shrink-0" />
          <span class="truncate">Not deployed yet</span>
          <span class="ml-auto font-mono tabular-nums">{verifyGroups.notDeployed.length}</span>
        </button>
        {#if verifyExpanded.notDeployed}
          {#each verifyGroups.notDeployed as item (item.id)}
            <IssueListRow {item} {cursor} {active} muted showVerifyDot={false} onSelect={onSelectRow} {onOpen} />
          {/each}
        {/if}
      </div>
    {/if}
  {:else}
    {#each issueRows as item (item.id)}
      <IssueListRow {item} {cursor} {active} onSelect={onSelectRow} {onOpen} />
    {:else}
      <p class="px-(--issues-px) py-4 text-xs text-muted-foreground">Nothing in {TAB_LABELS[tab].toLowerCase()}.</p>
    {/each}
  {/if}
</div>
