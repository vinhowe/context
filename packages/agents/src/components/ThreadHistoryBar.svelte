<script lang="ts">
  import { Button, Icon } from "@context/ui";

  import { copy } from "../lib/copy";
  import Text from "./Text.svelte";

  const {
    hasMoreHistory,
    loading,
    error,
    onLoadEarlier,
  }: {
    hasMoreHistory: boolean;
    loading: boolean;
    error: string | null;
    onLoadEarlier: () => void;
  } = $props();
</script>

<div class="flex flex-col items-center gap-1.5 pb-1" data-history-pagination>
  {#if hasMoreHistory || loading}
    <Button
      size="sm"
      variant="outline"
      tabindex={-1}
      disabled={loading}
      data-action="load-earlier"
      onclick={onLoadEarlier}
    >
      {#if loading}
        <Icon name="loader" class="size-3 animate-spin motion-reduce:animate-none" />
        <Text text={copy("agents.thread.loading_earlier")} />
      {:else}
        <Icon name="chevron-up" class="size-3" />
        <Text text={copy("agents.thread.load_earlier")} />
      {/if}
    </Button>
  {/if}
  {#if error}
    <div class="flex items-center gap-2 text-2xs text-destructive" role="alert">
      <span>{error}</span>
      {#if !loading}
        <Button size="sm" variant="ghost" tabindex={-1} onclick={onLoadEarlier}>
          <Text text={copy("agents.thread.retry_earlier")} />
        </Button>
      {/if}
    </div>
  {/if}
</div>
