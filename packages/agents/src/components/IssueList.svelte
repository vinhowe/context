<script lang="ts">
  import { nav } from "../keys/nav.svelte";
  import { TAB_LABELS } from "../lib/issues-helpers";
  import { issuesStore, type CopyDecision, type Issue, type IssueTab } from "../lib/issues.svelte";
  import { verifyDotTone, verifyStatusTitle } from "../lib/verify-status";
  import { cn } from "../lib/utils";

  const {
    tab,
    issueRows,
    copyRows,
    cursor,
    active,
    onListEl,
    onOpen,
  }: {
    tab: IssueTab;
    issueRows: readonly Issue[];
    copyRows: readonly CopyDecision[];
    cursor: string | null;
    active: boolean;
    onListEl: (el: HTMLElement | undefined) => void;
    onOpen: (issue: Issue) => void;
  } = $props();

  let listEl: HTMLElement | undefined = $state();
  $effect(() => onListEl(listEl));
</script>

<div class="min-h-0 overflow-y-auto border-r" bind:this={listEl}>
  {#if tab === "copy"}
    {#each copyRows as item (item.copyId)}
      {@const key = `copy:${item.copyId}`}
      <button
        type="button"
        data-nav-id={key}
        data-cursor={key === cursor || undefined}
        tabindex={-1}
        onclick={() => nav.point("issues", key)}
        class={cn(
          "flex w-full flex-col gap-0.5 border-b border-l-2 border-l-transparent px-3 py-2 text-left text-xs hover:bg-accent/50",
          key === cursor && (active ? "border-l-primary bg-accent/80" : "border-l-muted-foreground/40 bg-accent/40"),
        )}
      >
        <div class="flex items-center gap-1.5">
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
        <span class="truncate text-foreground">{item.template ?? "(variants)"}</span>
      </button>
    {:else}
      <p class="px-3 py-4 text-xs text-muted-foreground">No copy decisions yet.</p>
    {/each}
  {:else}
    {#each issueRows as item (item.id)}
      {@const warned = issuesStore.upstreamFor(item.id).length > 0}
      {@const verifyStatus = item.status === "verify" ? issuesStore.verifyStatusFor(item.id) : null}
      {@const hasMeta = Boolean(item.claimedBy) || item.attachments.length > 0 || (item.threads?.length ?? 0) > 0}
      <button
        type="button"
        data-nav-id={item.id}
        data-cursor={item.id === cursor || undefined}
        tabindex={-1}
        onclick={() => nav.point("issues", item.id)}
        ondblclick={() => onOpen(item)}
        class={cn(
          "flex w-full flex-col gap-0.5 border-b border-l-2 border-l-transparent px-3 py-2 text-left text-xs hover:bg-accent/50",
          item.id === cursor &&
            (active ? "border-l-primary bg-accent/80" : "border-l-muted-foreground/40 bg-accent/40"),
        )}
      >
        <div class="flex items-center gap-1.5">
          <span class="font-mono text-[0.6875rem] text-muted-foreground">{item.id}</span>
          {#if item.app}<span class="text-[0.6875rem] text-muted-foreground">{item.app}</span>{/if}
          {#if warned}
            <span class="text-[0.625rem] font-medium text-amber-600 uppercase dark:text-amber-400">warn</span>
          {/if}
          {#if verifyStatus && verifyStatus.state !== "unknown"}
            <span
              class={cn("ml-auto size-1.5 shrink-0 rounded-full", verifyDotTone(verifyStatus.state))}
              title={verifyStatusTitle(verifyStatus)}
            ></span>
            <span class="text-[0.625rem] text-muted-foreground uppercase">{item.status.replace("_", " ")}</span>
          {:else}
            <span class="ml-auto text-[0.625rem] text-muted-foreground uppercase">{item.status.replace("_", " ")}</span>
          {/if}
        </div>
        <span class="truncate font-medium text-foreground">{item.title}</span>
        {#if hasMeta}
          <div class="flex items-center gap-2 text-[0.6875rem] text-muted-foreground">
            {#if item.claimedBy}<span class="truncate">{item.claimedBy.actor}</span>{/if}
            {#if item.attachments.length > 0}<span>{item.attachments.length} img</span>{/if}
            {#if (item.threads?.length ?? 0) > 0}<span>thread</span>{/if}
          </div>
        {/if}
      </button>
    {:else}
      <p class="px-3 py-4 text-xs text-muted-foreground">Nothing in {TAB_LABELS[tab].toLowerCase()}.</p>
    {/each}
  {/if}
</div>
