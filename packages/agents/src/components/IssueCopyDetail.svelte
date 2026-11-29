<script lang="ts">
  import Check from "@lucide/svelte/icons/check";

  import { Badge } from "../lib/components/ui/badge";
  import { Button } from "../lib/components/ui/button";
  import { Kbd } from "../lib/components/ui/kbd";
  import type { CopyDecision } from "../lib/issues.svelte";
  import { cn } from "../lib/utils";

  const {
    copyItem,
    onApproveCopy,
  }: {
    copyItem: CopyDecision;
    onApproveCopy: (decision: CopyDecision) => void;
  } = $props();

  const metaBadge = "px-1.5 text-[0.6875rem] leading-none";
  const shortTime = (iso: string): string => iso.slice(0, 16).replace("T", " ");
  const statusTone = (status: string): string =>
    status === "approved"
      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
      : "bg-muted text-muted-foreground";
</script>

<div class="mx-auto flex min-w-0 max-w-2xl flex-col gap-4">
  <div class="flex min-h-5 items-start justify-between gap-x-3 gap-y-1" data-issue-meta>
    <div class="flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <Badge variant="secondary" class={cn(metaBadge, "uppercase", statusTone(copyItem.status))}>
        {copyItem.status}
      </Badge>
      <span class="font-mono leading-5 break-all text-muted-foreground">{copyItem.copyId}</span>
      {#if copyItem.app}
        <Badge variant="secondary" class={cn(metaBadge, "bg-muted font-normal text-muted-foreground")}>
          {copyItem.app}
        </Badge>
      {/if}
    </div>
    <span class="shrink-0 leading-5 whitespace-nowrap text-muted-foreground tabular-nums">
      {copyItem.actor}
      {shortTime(copyItem.at)}
    </span>
  </div>
  {#if copyItem.template !== undefined}
    <div class="rounded-panel border bg-card p-3 text-sm wrap-break-word text-foreground">
      {copyItem.template}
    </div>
  {/if}
  {#if copyItem.variants}
    <div class="rounded-panel border bg-card p-3">
      <div class="mb-2 text-[0.6875rem] font-medium text-muted-foreground uppercase">Variants</div>
      <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        {#each Object.entries(copyItem.variants) as [k, v] (k)}
          <dt class="font-mono text-muted-foreground">{k}</dt>
          <dd class="wrap-break-word text-foreground">{v}</dd>
        {/each}
      </dl>
    </div>
  {/if}
  <div class="flex flex-wrap items-center gap-2">
    {#if copyItem.status !== "approved"}
      <Button variant="default" size="sm" tabindex={-1} onclick={() => onApproveCopy(copyItem)}>
        <Check /> Approve <Kbd>a</Kbd>
      </Button>
    {/if}
    <span class="text-muted-foreground">
      Run <code class="font-mono">pnpm issue apply-copy</code> to write to catalog.toml
    </span>
  </div>
</div>
