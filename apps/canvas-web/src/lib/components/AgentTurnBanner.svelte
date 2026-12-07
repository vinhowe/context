<script lang="ts">
  import { Icon } from "@context/ui";
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { onDestroy } from "svelte";
  import {
    type ActiveAgentTurn,
    dismissAgentTurn,
    subscribeAgentTurn,
    undoActiveAgentTurn,
  } from "#lib/agent-turn-state";
  import { CANVAS_Z } from "#lib/canvas-layers";

  interface Props {
    bottomOffsetPx?: number;
  }

  const { bottomOffsetPx = 0 }: Props = $props();
  const copyStore = getCopyStore();
  const dismissLabel = $derived(copyText(copyStore, "agent.turn_dismiss_label").text);

  let active = $state<ActiveAgentTurn | null>(null);
  const unsubscribe = subscribeAgentTurn((next) => (active = next));

  onDestroy(() => {
    unsubscribe();
  });

  const bottomStyle = $derived(
    bottomOffsetPx > 0
      ? `calc(max(1rem, env(safe-area-inset-bottom)) + ${Math.round(bottomOffsetPx) + 46}px)`
      : "calc(max(1rem, env(safe-area-inset-bottom)) + 44px)",
  );
</script>

{#if active}
  <div
    class="pointer-events-none absolute inset-x-0 flex justify-center px-4"
    style:bottom={bottomStyle}
    style:z-index={CANVAS_Z.toast}
    aria-live="polite"
  >
    <div
      role="status"
      data-surface="pod"
      data-agent-turn-banner={active.turnId}
      class="surface-pod pointer-events-auto inline-flex h-8 max-w-full items-center gap-2 rounded-pod border pr-1.5 pl-2.5 text-xs font-medium text-foreground"
    >
      <Icon name="cpu" class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
      <span class="truncate">
        <Copy id="agent.turn_committed" params={{ count: active.opCount }} />
      </span>
      <button
        type="button"
        data-agent-turn-undo
        disabled={active.undoing}
        onclick={() => void undoActiveAgentTurn()}
        class="inline-flex h-6 items-center gap-1 rounded-control border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50"
      >
        <Icon name="rotate-ccw" class="size-3" aria-hidden="true" />
        <Copy id="agent.turn_undo_button" />
      </button>
      <button
        type="button"
        aria-label={dismissLabel}
        onclick={() => dismissAgentTurn()}
        class="inline-flex size-6 items-center justify-center rounded-control text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <Icon name="x" class="size-3" aria-hidden="true" />
      </button>
    </div>
  </div>
{/if}
