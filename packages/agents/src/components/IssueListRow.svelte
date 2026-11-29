<script lang="ts">
  import { nav } from "../keys/nav.svelte";
  import { issueStatusLabel } from "../lib/issues-helpers";
  import { issuesStore, type Issue } from "../lib/issues.svelte";
  import { cn } from "../lib/utils";
  import { verifyDotTone, verifyStatusTitle } from "../lib/verify-status";

  const {
    item,
    cursor,
    active,
    muted = false,
    showVerifyDot = true,
    onSelect,
    onOpen,
  }: {
    item: Issue;
    cursor: string | null;
    active: boolean;
    muted?: boolean | undefined;
    showVerifyDot?: boolean | undefined;
    onSelect?: (() => void) | undefined;
    onOpen: (issue: Issue) => void;
  } = $props();

  const warned = $derived(issuesStore.upstreamFor(item.id).length > 0);
  const verifyStatus = $derived(
    showVerifyDot && item.status === "verify" ? issuesStore.verifyStatusFor(item.id) : null,
  );
  const hasMeta = $derived(Boolean(item.claimedBy) || item.attachments.length > 0 || (item.threads?.length ?? 0) > 0);
</script>

<button
  type="button"
  data-nav-id={item.id}
  data-cursor={item.id === cursor || undefined}
  tabindex={-1}
  onclick={() => {
    nav.point("issues", item.id);
    onSelect?.();
  }}
  ondblclick={() => onOpen(item)}
  class={cn(
    "flex w-full min-w-0 flex-col items-stretch gap-0.5 border-b border-l-2 border-l-transparent py-2 pr-(--issues-px) pl-[calc(var(--issues-px)-2px)] text-left text-xs hover:bg-accent/50",
    muted && "opacity-75 hover:opacity-100",
    item.id === cursor &&
      (active ? "border-l-primary bg-accent/80 opacity-100" : "border-l-muted-foreground/40 bg-accent/40 opacity-100"),
  )}
>
  <div class="flex w-full min-w-0 items-center gap-1.5">
    <span class="shrink-0 font-mono text-[0.6875rem] text-muted-foreground">{item.id}</span>
    {#if item.app}<span class="truncate text-[0.6875rem] text-muted-foreground">{item.app}</span>{/if}
    {#if warned}
      <span class="shrink-0 text-[0.625rem] font-medium text-amber-600 uppercase dark:text-amber-400">warn</span>
    {/if}
    {#if verifyStatus && verifyStatus.state !== "unknown"}
      <span
        class={cn("ml-auto size-1.5 shrink-0 rounded-full", verifyDotTone(verifyStatus.state))}
        title={verifyStatusTitle(verifyStatus)}
      ></span>
      <span class="shrink-0 text-[0.625rem] text-muted-foreground uppercase">{issueStatusLabel(item.status)}</span>
    {:else}
      <span class="ml-auto shrink-0 text-[0.625rem] text-muted-foreground uppercase">
        {issueStatusLabel(item.status)}
      </span>
    {/if}
  </div>
  <span class="w-full truncate font-medium text-foreground">{item.title}</span>
  {#if hasMeta}
    <div class="flex w-full min-w-0 items-center gap-2 text-[0.6875rem] text-muted-foreground">
      {#if item.claimedBy}<span class="truncate">{item.claimedBy.actor}</span>{/if}
      {#if item.attachments.length > 0}<span>{item.attachments.length} img</span>{/if}
      {#if (item.threads?.length ?? 0) > 0}<span>thread</span>{/if}
    </div>
  {/if}
</button>
