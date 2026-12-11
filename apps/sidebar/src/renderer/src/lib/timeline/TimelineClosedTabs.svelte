<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon } from "@context/ui";
  import { copyPlain } from "../copy";
  import type { TaskTabSnapshot } from "./types";

  const {
    closedTabs,
    onReopenSnapshot,
    onDismissSnapshot,
  }: {
    closedTabs: readonly TaskTabSnapshot[];
    onReopenSnapshot: (snap: TaskTabSnapshot, split: boolean) => void;
    onDismissSnapshot: (url: string) => void;
  } = $props();

  let showClosed = $state(false);
</script>

{#if closedTabs.length > 0}
  <button
    type="button"
    tabindex={-1}
    class="flex items-center gap-1 rounded-control px-1.5 py-0.5 text-2xs leading-4 text-muted-foreground transition-colors hover:text-foreground"
    onclick={() => (showClosed = !showClosed)}
  >
    <span class="flex items-center gap-1 pl-4">
      <Icon name={showClosed ? "chevron-down" : "chevron-right"} class="size-2.5" />
      <span class="tabular-nums">
        <Copy id="browser.timeline.closed_count" params={{ count: closedTabs.length }} />
      </span>
    </span>
  </button>
  {#if showClosed}
    {#each closedTabs as snap (snap.url)}
      <div
        class="group/row flex items-center gap-1 rounded-control px-1.5 py-0.5 text-xs leading-4 text-muted-foreground hover:text-foreground"
      >
        <button
          type="button"
          tabindex={-1}
          class="flex min-w-0 flex-1 items-center gap-1.5 pl-4 text-left outline-none"
          onclick={(e: MouseEvent) => onReopenSnapshot(snap, e.shiftKey)}
        >
          <Icon name="rotate-ccw" class="size-2.5 shrink-0" />
          <span class="min-w-0 flex-1 truncate">{snap.title}</span>
        </button>
        <Button
          variant="ghost"
          size="icon-xs"
          tabindex={-1}
          aria-label={copyPlain("browser.timeline.dismiss_closed")}
          class="hidden size-4 shrink-0 text-muted-foreground hover:text-foreground group-hover/row:inline-flex"
          onclick={(e: MouseEvent) => {
            e.stopPropagation();
            onDismissSnapshot(snap.url);
          }}
        >
          <Icon name="x" class="size-2.5" />
        </Button>
      </div>
    {/each}
  {/if}
{/if}
