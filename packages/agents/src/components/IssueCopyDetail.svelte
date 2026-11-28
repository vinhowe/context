<script lang="ts">
  import Check from "@lucide/svelte/icons/check";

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

  const shortTime = (iso: string): string => iso.slice(0, 16).replace("T", " ");
  const statusTone = (status: string): string =>
    status === "approved"
      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
      : "bg-muted text-muted-foreground";
</script>

<div class="mx-auto flex min-w-0 max-w-2xl flex-col gap-4">
  <div class="flex flex-wrap items-center gap-2">
    <span class={cn("rounded px-1.5 py-0.5 text-[0.6875rem] font-medium uppercase", statusTone(copyItem.status))}>
      {copyItem.status}
    </span>
    <span class="font-mono break-all text-muted-foreground">{copyItem.copyId}</span>
    {#if copyItem.app}<span class="text-muted-foreground">{copyItem.app}</span>{/if}
    <span class="ml-auto text-muted-foreground">{copyItem.actor} {shortTime(copyItem.at)}</span>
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
