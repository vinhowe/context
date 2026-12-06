<script lang="ts">
  import { Badge, Button, Icon, Kbd, cn } from "@context/ui";
  import { copy } from "../lib/copy";
  import { issueStatusTone, shortTime } from "../lib/issues-helpers";
  import type { CopyDecision } from "../lib/issues.svelte";
  import Text from "./Text.svelte";

  const {
    copyItem,
    onApproveCopy,
  }: {
    copyItem: CopyDecision;
    onApproveCopy: (decision: CopyDecision) => void;
  } = $props();

  const metaBadge = "px-1.5 text-2xs leading-none";
</script>

<div class="flex min-w-0 flex-col gap-4 @[47.5rem]:max-w-3xl">
  <div class="flex min-h-5 items-start justify-between gap-x-3 gap-y-1" data-issue-meta>
    <div class="flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <Badge variant="secondary" class={cn(metaBadge, "uppercase", issueStatusTone(copyItem.status))}>
        {copyItem.status}
      </Badge>
      <span class="font-mono leading-5 break-all text-muted-foreground">{copyItem.copyId}</span>
      {#if copyItem.app}
        <Badge variant="muted" class={metaBadge}>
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
      <div class="mb-2 text-2xs font-medium text-muted-foreground uppercase">
        <Text text={copy("agents.issues.copy_variants")} />
      </div>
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
        <Icon name="check" />
        <Text text={copy("agents.issues.copy_approve")} />
        <Kbd>a</Kbd>
      </Button>
    {/if}
    <span class="text-muted-foreground">
      <Text text={copy("agents.issues.copy_apply_prefix")} />
      <code class="font-mono">pnpm issue apply-copy</code>
      <Text text={copy("agents.issues.copy_apply_suffix")} />
    </span>
  </div>
</div>
