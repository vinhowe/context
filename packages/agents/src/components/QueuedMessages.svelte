<script lang="ts">
  import { Button, Icon, Tooltip } from "@context/ui";
  import { copy, plain } from "../lib/copy";
  import type { QueuedMessage } from "../lib/t3";
  import type { RunId } from "@t3tools/contracts";
  import Text from "./Text.svelte";

  const {
    queued,
    runId,
    onSteer,
    onCancel,
  }: {
    queued: readonly QueuedMessage[];
    runId: RunId | null;
    onSteer: (queuedRunId: RunId) => void;
    onCancel: (queuedRunId: RunId) => void;
  } = $props();
</script>

{#if queued.length > 0}
  <div class="mx-auto flex w-full max-w-3xl flex-col px-6 pb-2" data-queued-messages>
    <section class="overflow-hidden rounded-panel border bg-muted/30">
      <div
        class="flex h-7 items-center gap-1.5 border-b px-3 text-3xs font-medium tracking-wider text-muted-foreground uppercase"
      >
        <Icon name="list-ordered" class="size-3.5" />
        <Text text={copy("agents.thread.queued_header", { count: queued.length })} />
      </div>
      <div class="divide-y">
        {#each queued as item (item.runId)}
          <div class="flex items-center gap-2 px-3 py-1.5">
            <span class="min-w-0 flex-1 truncate text-xs">{item.text}</span>
            {#if runId !== null}
              <Button
                variant="secondary"
                size="xs"
                tabindex={-1}
                data-action="steer-queued"
                onclick={() => onSteer(item.runId)}
              >
                <Icon name="corner-up-right" /><Text text={copy("agents.thread.steer_now")} />
              </Button>
            {/if}
            <Tooltip label={plain(copy("agents.thread.cancel_queued"))} side="top" align="end">
              <Button
                variant="ghost"
                size="xs"
                tabindex={-1}
                data-action="cancel-queued"
                onclick={() => onCancel(item.runId)}
              >
                <Icon name="x" /><Text text={copy("agents.thread.cancel_queued")} />
              </Button>
            </Tooltip>
          </div>
        {/each}
      </div>
    </section>
  </div>
{/if}
