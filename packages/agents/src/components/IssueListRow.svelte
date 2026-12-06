<script lang="ts">
  import { nav } from "../keys/nav.svelte";
  import { copy } from "../lib/copy";
  import { issueStatusLabel } from "../lib/issues-helpers";
  import { issuesStore, type Issue } from "../lib/issues.svelte";
  import { Tooltip, cn } from "@context/ui";
  import { verifyDotTone, verifyStatusTitle } from "../lib/verify-status";
  import Text from "./Text.svelte";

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
      <span class="ml-auto shrink-0 text-3xs text-muted-foreground uppercase">
        {issueStatusLabel(item.status)}
      </span>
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
