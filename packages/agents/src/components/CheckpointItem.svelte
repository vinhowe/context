<script lang="ts">
  import { Badge, Button, Icon, Tooltip, cn } from "@context/ui";
  import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";

  import {
    checkpointBlockReasonKey,
    evaluateCheckpointRewind,
    summarizeCheckpointItem,
    type CheckpointRewindContext,
    type CheckpointTurnItem,
  } from "../lib/checkpointRewind.svelte";
  import { copy, plain } from "../lib/copy";
  import Text from "./Text.svelte";

  const {
    item,
    visibility = "local",
    expanded,
    onToggle,
    rewind,
  }: {
    item: CheckpointTurnItem;
    visibility?: OrchestrationV2ProjectedTurnItem["visibility"] | undefined;
    expanded: boolean;
    onToggle: (open: boolean) => void;
    rewind?: CheckpointRewindContext | undefined;
  } = $props();

  const summary = $derived(summarizeCheckpointItem(item, rewind?.projection));
  const state = $derived(
    rewind
      ? evaluateCheckpointRewind({
          item,
          visibility,
          projection: rewind.projection,
          worktreePath: rewind.worktreePath,
          runId: rewind.runId,
          supportsConversationRollback: rewind.supportsConversationRollback,
        })
      : { canRewind: false, blockReason: null, canRestoreFiles: false },
  );
  const isConfirming = $derived(rewind?.confirmingId === item.checkpointId);
  const isRewinding = $derived(rewind?.rewindingId === item.checkpointId);
  const anyRewinding = $derived(rewind?.rewindingId !== null && rewind?.rewindingId !== undefined);
  const errorText = $derived(rewind?.errorCheckpointId === item.checkpointId ? rewind.errorMessage : null);
  const blockKey = $derived(checkpointBlockReasonKey(state.blockReason));
  const hasFiles = $derived(summary.files.length > 0);
</script>

<div
  class={cn("overflow-hidden rounded-panel border bg-card text-card-foreground", isConfirming && "border-warning/60")}
  data-checkpoint-id={item.checkpointId}
>
  <div class="flex min-h-7 flex-wrap items-center gap-2 px-2 py-1 text-xs">
    {#if hasFiles}
      <button
        type="button"
        tabindex={-1}
        aria-expanded={expanded}
        class="flex min-w-0 flex-1 items-center gap-1.5 text-left select-none hover:text-foreground"
        onclick={() => onToggle(!expanded)}
      >
        <Icon
          name="chevron-right"
          class={cn("size-3 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-90")}
        />
        <Icon name="git-commit" class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="font-medium text-foreground"><Text text={copy("agents.checkpoint.title")} /></span>
        <span class="text-2xs text-muted-foreground">
          <Text
            text={copy(summary.fileCount === 1 ? "agents.checkpoint.file_one" : "agents.checkpoint.files", {
              count: summary.fileCount,
            })}
          />
        </span>
      </button>
    {:else}
      <div class="flex min-w-0 flex-1 items-center gap-1.5 select-none">
        <Icon name="git-commit" class="size-3.5 shrink-0 text-muted-foreground" />
        <span class="font-medium text-foreground"><Text text={copy("agents.checkpoint.title")} /></span>
        {#if summary.fileCount > 0}
          <span class="text-2xs text-muted-foreground">
            <Text
              text={copy(summary.fileCount === 1 ? "agents.checkpoint.file_one" : "agents.checkpoint.files", {
                count: summary.fileCount,
              })}
            />
          </span>
        {/if}
      </div>
    {/if}

    {#if summary.additions > 0}
      <span class="font-mono text-2xs text-success">+{summary.additions}</span>
    {/if}
    {#if summary.deletions > 0}
      <span class="font-mono text-2xs text-destructive">-{summary.deletions}</span>
    {/if}
    {#if summary.status === "stale"}
      <Badge variant="outline"><Text text={copy("agents.checkpoint.stale")} /></Badge>
    {:else if summary.status === "error"}
      <Badge variant="destructive"><Text text={copy("agents.checkpoint.snapshot_error")} /></Badge>
    {/if}

    {#if rewind}
      {#if isRewinding}
        <span class="inline-flex items-center gap-1 text-2xs text-muted-foreground">
          <Icon name="loader" class="size-3 animate-spin motion-reduce:animate-none" />
          <Text text={copy("agents.checkpoint.rewinding")} />
        </span>
      {:else if state.canRewind}
        <Button
          size="sm"
          variant={isConfirming ? "secondary" : "outline"}
          tabindex={-1}
          disabled={anyRewinding}
          data-action="checkpoint-rewind"
          onclick={() => (isConfirming ? rewind.onCancel() : rewind.onRequest(item))}
        >
          <Icon name="rotate-ccw" class="size-3" />
          <Text text={copy("agents.checkpoint.rewind")} />
        </Button>
      {:else if blockKey !== null}
        <Tooltip label={plain(copy(blockKey))} side="top" align="end">
          <Button size="sm" variant="outline" tabindex={-1} disabled>
            <Icon name="rotate-ccw" class="size-3" />
            <Text text={copy("agents.checkpoint.rewind")} />
          </Button>
        </Tooltip>
      {/if}
    {/if}
  </div>

  {#if isConfirming && rewind}
    <div class="flex flex-col gap-2 border-t border-warning/40 bg-warning/5 px-3 py-2 text-xs" data-checkpoint-confirm>
      <p class="text-foreground">
        <Text
          text={copy(
            state.canRestoreFiles ? "agents.checkpoint.confirm_with_files" : "agents.checkpoint.confirm_chat_only",
          )}
        />
      </p>
      <div class="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="default"
          tabindex={-1}
          disabled={anyRewinding}
          data-action="checkpoint-confirm-chat"
          onclick={() => rewind.onConfirm(item, false)}
        >
          <Text text={copy("agents.checkpoint.revert_chat_only")} />
        </Button>
        {#if state.canRestoreFiles}
          <Button
            size="sm"
            variant="destructive"
            tabindex={-1}
            disabled={anyRewinding}
            data-action="checkpoint-confirm-files"
            onclick={() => rewind.onConfirm(item, true)}
          >
            <Text text={copy("agents.checkpoint.revert_files")} />
          </Button>
        {/if}
        <Button size="sm" variant="ghost" tabindex={-1} disabled={anyRewinding} onclick={() => rewind.onCancel()}>
          <Text text={copy("agents.checkpoint.cancel")} />
        </Button>
      </div>
    </div>
  {/if}

  {#if errorText}
    <div role="alert" class="border-t border-destructive/30 bg-destructive/5 px-3 py-1.5 text-2xs text-destructive">
      {errorText}
    </div>
  {/if}

  {#if expanded && hasFiles}
    <ul class="flex flex-col gap-1 border-t bg-muted/40 px-3 py-2 font-mono text-2xs">
      {#each summary.files as file (file.path)}
        <li class="flex min-w-0 items-center gap-2">
          <span class="min-w-0 flex-1 truncate text-foreground">{file.path}</span>
          {#if file.additions > 0}<span class="shrink-0 text-success">+{file.additions}</span>{/if}
          {#if file.deletions > 0}<span class="shrink-0 text-destructive">-{file.deletions}</span>{/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>
